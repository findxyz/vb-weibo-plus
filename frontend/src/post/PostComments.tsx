import { Button } from '@ui-sdk/react/button';
import { Toggle, ToggleIcon } from '@ui-sdk/react/toggle';
import {
  ChevronDownIcon,
  ChevronUpIcon,
  MessageCircleIcon,
  RefreshCwIcon,
  ThumbsUpIcon,
} from 'lucide-react';
import { memo, useMemo, useState } from 'react';
import { useInfiniteQuery, useMutation } from '@tanstack/react-query';
import { formatDate } from '../shared/date';
import BloggerAvatar, { VerifiedBadge } from './BloggerAvatar';
import { sanitizedContent } from './content';
import type { GalleryImage } from './ImageViewer';
import {
  getJson,
  isUnauthorized,
  type PostComment,
  type PostCommentPage,
  type PostImage,
} from './queries';

type CommentLikeOverride = { liked: boolean; count: number };

function commentImageUrl(value?: string | null) {
  if (!value) return;
  if (/^\/chat\/image(?:\?|$)/.test(value)) return value;
  if (/^https?:\/\//i.test(value) && URL.canParse(value)) return value;
}

function dedupeComments(pages: PostCommentPage[] | undefined) {
  const seen = new Set<string>();
  const items: PostComment[] = [];
  for (const page of pages ?? []) {
    for (const item of page.items) {
      if (!item.id || seen.has(item.id)) continue;
      seen.add(item.id);
      items.push(item);
    }
  }
  return items;
}

function countAccountedComments(items: PostComment[], includeReplies: boolean) {
  let total = 0;
  for (const item of items) {
    total += 1;
    if (includeReplies) {
      total += Math.max(item.replyCount, item.replies?.length ?? 0);
    }
  }
  return total;
}

function resolveNextPageParam(
  lastPage: PostCommentPage,
  allPages: PostCommentPage[],
  includeReplies: boolean,
) {
  if (!lastPage.hasMore || !lastPage.nextMaxId || lastPage.items.length === 0) return undefined;
  if (allPages.length > 1) {
    const priorIds = new Set(dedupeComments(allPages.slice(0, -1)).map((item) => item.id));
    if (!lastPage.items.some((item) => item.id && !priorIds.has(item.id))) return undefined;
  }
  const total = lastPage.total || allPages[0]?.total || 0;
  if (total > 0) {
    const unique = dedupeComments(allPages);
    if (countAccountedComments(unique, includeReplies) >= total) return undefined;
  }
  return lastPage.nextMaxId;
}

function endedWithNoNewItems(pages: PostCommentPage[] | undefined) {
  if (!pages || pages.length < 2) return false;
  const lastPage = pages[pages.length - 1];
  if (lastPage.items.length === 0) return true;
  const priorIds = new Set(dedupeComments(pages.slice(0, -1)).map((item) => item.id));
  return !lastPage.items.some((item) => item.id && !priorIds.has(item.id));
}

function CommentText({
  comment,
  isReply,
  onOpenImage,
}: {
  comment: PostComment;
  isReply: boolean;
  onOpenImage: (src: string) => void;
}) {
  const raw = comment.content || comment.contentRaw || '';
  const replyScreenName = comment.replyTo?.screenName;
  const showPrefix =
    isReply &&
    Boolean(replyScreenName) &&
    comment.replyTo?.commentId !== comment.rootId &&
    !raw.trimStart().startsWith('回复');
  const clean = useMemo(() => {
    try {
      return sanitizedContent(raw);
    } catch {
      return null;
    }
  }, [raw]);

  return (
    <div className="comment-text">
      {showPrefix && <span className="comment-reply-prefix">回复 @{replyScreenName}：</span>}
      {clean !== null ? (
        <span
          // biome-ignore lint/security/noDangerouslySetInnerHtml: sanitized by DOMPurify
          dangerouslySetInnerHTML={{ __html: clean }}
          onClick={(event) => {
            if (!(event.target instanceof Element)) return;
            const src = event.target.closest('a[href^="/chat/image?"]')?.getAttribute('href');
            if (!src) return;
            event.preventDefault();
            onOpenImage(src);
          }}
        />
      ) : (
        <span>{raw}</span>
      )}
    </div>
  );
}

function CommentImages({
  pics,
  onOpen,
}: {
  pics: PostImage[];
  onOpen: (images: GalleryImage[], index: number) => void;
}) {
  const [failed, setFailed] = useState<Record<string, true>>({});
  const seen = new Map<string, number>();
  const images = pics.flatMap((pic) => {
    const thumb = commentImageUrl(pic.thumbnailUrl) || commentImageUrl(pic.originalUrl);
    if (!thumb) return [];
    const orig = commentImageUrl(pic.originalUrl) || thumb;
    const baseKey = `${pic.pid || thumb}-${thumb}`;
    const count = seen.get(baseKey) ?? 0;
    seen.set(baseKey, count + 1);
    return [{ key: `${baseKey}-${count}`, thumb, orig }];
  });
  if (!images.length) return null;
  return (
    <div className="comment-pics">
      {images.map((image, index) => (
        <button
          key={image.key}
          type="button"
          className="comment-pic"
          hidden={Boolean(failed[image.thumb])}
          aria-label={`查看评论图片 ${index + 1}`}
          aria-haspopup="dialog"
          onClick={() =>
            onOpen(
              images.map((entry) => ({ src: entry.orig, previewSrc: entry.thumb })),
              index,
            )
          }
        >
          <img
            src={image.thumb}
            alt="评论配图"
            loading="lazy"
            decoding="async"
            onError={() => setFailed((current) => ({ ...current, [image.thumb]: true }))}
          />
        </button>
      ))}
    </div>
  );
}

function CommentLikeButton({
  comment,
  override,
  enabled,
  onOverride,
  onUnauthorized,
}: {
  comment: PostComment;
  override?: CommentLikeOverride;
  enabled: boolean;
  onOverride: (commentId: string, next: CommentLikeOverride) => void;
  onUnauthorized: () => void;
}) {
  const liked = override ? override.liked : comment.liked;
  const count = override ? override.count : comment.likeCount;
  const [errorMessage, setErrorMessage] = useState('');
  const operation = useMutation({
    retry: false,
    onMutate: (target: CommentLikeOverride) => {
      setErrorMessage('');
      onOverride(comment.id, target);
    },
    mutationFn: (target: CommentLikeOverride) =>
      getJson<void>('/post/commentLike', new AbortController().signal, 15000, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ commentId: comment.id, liked: String(target.liked) }),
      }),
    onError: (error) => {
      if (isUnauthorized(error)) {
        onUnauthorized();
        return;
      }
      setErrorMessage(error instanceof Error ? error.message : '评论点赞失败');
    },
  });

  function toggle() {
    if (!enabled || operation.isPending) return;
    operation.mutate({
      liked: !liked,
      count: Math.max(0, count + (liked ? -1 : 1)),
    });
  }

  return (
    <span className="comment-like">
      <Toggle
        className="comment-like-button"
        pressed={liked}
        onPressedChange={toggle}
        aria-label={liked ? '取消点赞评论' : '点赞评论'}
        disabled={!enabled || operation.isPending}
        focusableWhenDisabled={enabled && operation.isPending}
        title={liked ? '取消点赞' : '点赞'}
      >
        <ToggleIcon>
          <ThumbsUpIcon aria-hidden="true" />
        </ToggleIcon>
        <span className="comment-like-count" aria-label={`评论点赞数：${count}`}>
          {count > 0 ? count : '赞'}
        </span>
      </Toggle>
      {errorMessage && (
        <span className="comment-like-error" role="status" title={errorMessage}>
          {errorMessage}
        </span>
      )}
    </span>
  );
}

function CommentItem({
  comment,
  isReply,
  enabled,
  likeOverrides,
  onLikeOverride,
  onOpenImages,
  onOpenInlineImage,
  onUnauthorized,
  children,
}: {
  comment: PostComment;
  isReply: boolean;
  enabled: boolean;
  likeOverrides: Record<string, CommentLikeOverride>;
  onLikeOverride: (commentId: string, next: CommentLikeOverride) => void;
  onOpenImages: (images: GalleryImage[], index: number) => void;
  onOpenInlineImage: (src: string) => void;
  onUnauthorized: () => void;
  children?: React.ReactNode;
}) {
  const blogger = {
    uid: comment.user.uid,
    screenName: comment.user.screenName || '未知用户',
    avatar: comment.user.avatar,
    verified: comment.user.verified,
  };
  return (
    <li className={isReply ? 'comment-item comment-reply-item' : 'comment-item'}>
      <BloggerAvatar
        blogger={blogger}
        className={isReply ? 'comment-avatar reply-avatar' : 'comment-avatar'}
        linkToHomepage
      />
      <div className="comment-body">
        <div className="comment-header">
          <span className="comment-author">
            {blogger.screenName}
            {blogger.verified && <VerifiedBadge />}
          </span>
          {comment.author && <span className="comment-badge author-badge">作者</span>}
          {comment.likedByAuthor && <span className="comment-badge liked-badge">博主赞过</span>}
        </div>
        <CommentText comment={comment} isReply={isReply} onOpenImage={onOpenInlineImage} />
        {comment.pics && comment.pics.length > 0 && (
          <CommentImages pics={comment.pics} onOpen={onOpenImages} />
        )}
        <div className="comment-footer">
          <div className="comment-meta">
            {comment.createdAt > 0 && (
              <time className="comment-time" dateTime={new Date(comment.createdAt).toISOString()}>
                {formatDate(comment.createdAt)}
              </time>
            )}
            {comment.region && <span className="comment-region">{comment.region}</span>}
          </div>
          <CommentLikeButton
            comment={comment}
            override={likeOverrides[comment.id]}
            enabled={enabled}
            onOverride={onLikeOverride}
            onUnauthorized={onUnauthorized}
          />
        </div>
        {children}
      </div>
    </li>
  );
}

function CommentReplies({
  mblogId,
  comment,
  enabled,
  session,
  likeOverrides,
  onLikeOverride,
  onOpenImages,
  onOpenInlineImage,
  onUnauthorized,
}: {
  mblogId: string;
  comment: PostComment;
  enabled: boolean;
  session: number;
  likeOverrides: Record<string, CommentLikeOverride>;
  onLikeOverride: (commentId: string, next: CommentLikeOverride) => void;
  onOpenImages: (images: GalleryImage[], index: number) => void;
  onOpenInlineImage: (src: string) => void;
  onUnauthorized: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const preview = comment.replies ?? [];
  const totalReplies = Math.max(comment.replyCount, preview.length);
  const query = useInfiniteQuery<PostCommentPage>({
    queryKey: ['post', 'commentReplies', session, mblogId, comment.id],
    enabled: enabled && expanded,
    staleTime: 0,
    gcTime: 0,
    initialPageParam: '',
    getNextPageParam: (lastPage, allPages) => resolveNextPageParam(lastPage, allPages, false),
    queryFn: async ({ signal, pageParam }) => {
      const params = new URLSearchParams({
        mblogId,
        rootCommentId: comment.id,
        count: '20',
      });
      if (typeof pageParam === 'string' && pageParam) params.set('maxId', pageParam);
      try {
        return await getJson<PostCommentPage>(`/post/commentReplies?${params}`, signal, 15000, {
          cache: 'no-store',
        });
      } catch (error) {
        if (isUnauthorized(error)) onUnauthorized();
        throw error;
      }
    },
  });

  const loadedReplies = useMemo(() => dedupeComments(query.data?.pages), [query.data?.pages]);

  if (totalReplies === 0 && preview.length === 0) return null;
  const displayed = expanded && loadedReplies.length > 0 ? loadedReplies : preview;
  const needsExpand = totalReplies > preview.length || (totalReplies > 0 && preview.length === 0);

  return (
    <div className="comment-replies">
      {displayed.length > 0 && (
        <ul className="comment-reply-list" aria-label="评论回复">
          {displayed.map((reply) => (
            <CommentItem
              key={reply.id}
              comment={reply}
              isReply
              enabled={enabled}
              likeOverrides={likeOverrides}
              onLikeOverride={onLikeOverride}
              onOpenImages={onOpenImages}
              onOpenInlineImage={onOpenInlineImage}
              onUnauthorized={onUnauthorized}
            />
          ))}
        </ul>
      )}
      {expanded && query.isPending && (
        <p className="comment-status" role="status">
          正在加载回复……
        </p>
      )}
      {expanded && query.isError && !isUnauthorized(query.error) && (
        <div className="comment-error-row" role="alert">
          <span>{query.error instanceof Error ? query.error.message : '回复加载失败'}</span>
          <Button
            type="button"
            className="comment-text-action"
            onClick={() => void query.refetch()}
          >
            重试
          </Button>
        </div>
      )}
      {((!expanded && needsExpand) || expanded) && (
        <div className="comment-reply-actions">
          {!expanded && needsExpand && (
            <Button
              type="button"
              className="comment-text-action"
              disabled={!enabled}
              onClick={() => setExpanded(true)}
            >
              共 {totalReplies} 条回复
              <ChevronDownIcon aria-hidden="true" />
            </Button>
          )}
          {expanded && query.hasNextPage && (
            <Button
              type="button"
              className="comment-text-action"
              disabled={!enabled || query.isFetchingNextPage}
              onClick={() => void query.fetchNextPage()}
            >
              {query.isFetchingNextPage ? '加载更多回复中……' : '加载更多回复'}
              <ChevronDownIcon aria-hidden="true" />
            </Button>
          )}
          {expanded &&
            query.isSuccess &&
            displayed.length > 0 &&
            !query.hasNextPage &&
            endedWithNoNewItems(query.data?.pages) && (
              <span className="comment-status" role="status">
                没有更多可展示回复
              </span>
            )}
          {expanded && (
            <Button
              type="button"
              className="comment-subtle-action"
              onClick={() => setExpanded(false)}
            >
              收起回复
              <ChevronUpIcon aria-hidden="true" />
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

export const PostCommentsToggleButton = memo(function PostCommentsToggleButton({
  open,
  count,
  enabled,
  onToggle,
}: {
  open: boolean;
  count?: number;
  enabled: boolean;
  onToggle: () => void;
}) {
  const hasCount = typeof count === 'number' && count >= 0;
  return (
    <button
      type="button"
      className="post-comment-button"
      data-open={open ? '' : undefined}
      aria-expanded={open}
      aria-label={open ? '收起评论' : '查看评论'}
      disabled={!enabled && !open}
      onClick={onToggle}
    >
      <MessageCircleIcon aria-hidden="true" />
      <span>评论</span>
      {hasCount && (
        <span className="post-comment-count" aria-label={`当前评论数：${count}`}>
          {count}
        </span>
      )}
    </button>
  );
});

export default function PostComments({
  mblogId,
  enabled,
  session,
  onUnauthorized,
  onTotalChange,
  onOpenImages,
  onOpenInlineImage,
  onClose,
}: {
  mblogId: string;
  enabled: boolean;
  session: number;
  onUnauthorized: () => void;
  onTotalChange?: (total: number) => void;
  onOpenImages: (images: GalleryImage[], index: number) => void;
  onOpenInlineImage: (src: string) => void;
  onClose: () => void;
}) {
  const [likeOverrides, setLikeOverrides] = useState<Record<string, CommentLikeOverride>>({});

  const query = useInfiniteQuery<PostCommentPage>({
    queryKey: ['post', 'comments', session, mblogId],
    enabled,
    staleTime: 0,
    gcTime: 0,
    initialPageParam: '',
    getNextPageParam: (lastPage, allPages) => resolveNextPageParam(lastPage, allPages, true),
    queryFn: async ({ signal, pageParam }) => {
      const params = new URLSearchParams({ mblogId, count: '20' });
      if (typeof pageParam === 'string' && pageParam) params.set('maxId', pageParam);
      try {
        const result = await getJson<PostCommentPage>(`/post/comments?${params}`, signal, 15000, {
          cache: 'no-store',
        });
        if (!pageParam && typeof result.total === 'number') {
          onTotalChange?.(result.total);
        }
        return result;
      } catch (error) {
        if (isUnauthorized(error)) onUnauthorized();
        throw error;
      }
    },
  });

  const latestTotal = query.data?.pages[0]?.total;

  const items = useMemo(() => dedupeComments(query.data?.pages), [query.data?.pages]);

  function handleLikeOverride(commentId: string, next: CommentLikeOverride) {
    setLikeOverrides((current) => ({ ...current, [commentId]: next }));
  }

  return (
    <section className="post-comments" aria-label="微博评论区">
      <header className="post-comments-header">
        <div className="post-comments-title">
          <strong>热门评论</strong>
          {typeof latestTotal === 'number' && (
            <span className="post-comments-total">共 {latestTotal} 条</span>
          )}
        </div>
        <div className="post-comments-controls">
          <Button
            type="button"
            className="comment-subtle-action"
            disabled={!enabled || query.isFetching}
            onClick={() => void query.refetch()}
          >
            <RefreshCwIcon aria-hidden="true" />
            刷新
          </Button>
          <Button type="button" className="comment-subtle-action" onClick={onClose}>
            收起
          </Button>
        </div>
      </header>
      {!enabled && (
        <p className="comment-status" role="status">
          登录已失效，请重新扫码登录后查看评论。
        </p>
      )}
      {enabled && query.isPending && (
        <p className="comment-status" role="status">
          正在加载评论……
        </p>
      )}
      {enabled && query.isError && !isUnauthorized(query.error) && (
        <div className="comment-error-row" role="alert">
          <span>{query.error instanceof Error ? query.error.message : '评论加载失败'}</span>
          <Button
            type="button"
            className="comment-text-action"
            onClick={() => void query.refetch()}
          >
            重试
          </Button>
        </div>
      )}
      {enabled && query.isSuccess && items.length === 0 && (
        <p className="comment-status" role="status">
          暂无评论。
        </p>
      )}
      {items.length > 0 && (
        <ul className="comment-list" aria-label="评论列表">
          {items.map((comment) => (
            <CommentItem
              key={comment.id}
              comment={comment}
              isReply={false}
              enabled={enabled}
              likeOverrides={likeOverrides}
              onLikeOverride={handleLikeOverride}
              onOpenImages={onOpenImages}
              onOpenInlineImage={onOpenInlineImage}
              onUnauthorized={onUnauthorized}
            >
              <CommentReplies
                mblogId={mblogId}
                comment={comment}
                enabled={enabled}
                session={session}
                likeOverrides={likeOverrides}
                onLikeOverride={handleLikeOverride}
                onOpenImages={onOpenImages}
                onOpenInlineImage={onOpenInlineImage}
                onUnauthorized={onUnauthorized}
              />
            </CommentItem>
          ))}
        </ul>
      )}
      {enabled && query.hasNextPage && (
        <div className="post-comments-more">
          <Button
            type="button"
            className="comment-load-more"
            disabled={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
          >
            {query.isFetchingNextPage ? '加载更多评论中……' : '加载更多评论'}
          </Button>
        </div>
      )}
      {enabled &&
        query.isSuccess &&
        items.length > 0 &&
        !query.hasNextPage &&
        endedWithNoNewItems(query.data?.pages) && (
          <p className="comment-status comment-end-status" role="status">
            没有更多可展示评论
          </p>
        )}
    </section>
  );
}
