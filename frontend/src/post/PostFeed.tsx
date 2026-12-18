import { ExternalLinkIcon } from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { sanitizedContent } from './content';
import { formatDate } from '../shared/date';
import type { Post, PostList } from './queries';
import BloggerAvatar, { VerifiedBadge } from './BloggerAvatar';
import PostImages from './PostImages';
import ImageViewer, { type GalleryImage } from './ImageViewer';
import PostVideo, { PostMixedMedia } from './PostVideo';
import { playableVideo } from './video';
import PostLikeButton from './PostLikeButton';
import PostComments, { PostCommentsToggleButton } from './PostComments';

const PostContent = memo(function PostContent({
  content,
  className = 'post-content',
  onOpenImage,
}: {
  content: string;
  className?: string;
  onOpenImage: (src: string) => void;
}) {
  const sanitized = useMemo(() => {
    try {
      return { ok: true as const, html: sanitizedContent(content) };
    } catch {
      return { ok: false as const, html: content };
    }
  }, [content]);

  if (!sanitized.ok) {
    return <div className={className}>{sanitized.html}</div>;
  }

  return (
    <div
      className={className}
      // biome-ignore lint/security/noDangerouslySetInnerHtml: sanitized by DOMPurify
      dangerouslySetInnerHTML={{ __html: sanitized.html }}
      onClick={(event) => {
        if (!(event.target instanceof Element)) return;
        const src = event.target.closest('a[href^="/chat/image?"]')?.getAttribute('href');
        if (!src) return;
        event.preventDefault();
        onOpenImage(src);
      }}
    />
  );
});

const PostCard = memo(function PostCard({
  post,
  isTarget,
  highlighted,
  targetRef,
  likeEnabled,
  likeSession,
  onUnauthorized,
  onOpenImages,
  onOpenInlineImage,
}: {
  post: Post;
  isTarget: boolean;
  highlighted: boolean;
  targetRef: React.RefObject<HTMLElement | null>;
  likeEnabled: boolean;
  likeSession: number;
  onUnauthorized: () => void;
  onOpenImages: (images: GalleryImage[], index: number) => void;
  onOpenInlineImage: (src: string) => void;
}) {
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [latestCommentsCount, setLatestCommentsCount] = useState<number>();
  useEffect(() => {
    setLatestCommentsCount(undefined);
  }, [likeSession, post.mblogId]);
  const handleCommentsCount = useCallback((count: number) => {
    setLatestCommentsCount(count);
  }, []);
  const handleCloseComments = useCallback(() => {
    setCommentsOpen(false);
  }, []);
  const video = playableVideo(post.video);
  const retweetVideo = playableVideo(post.retweeted?.video);
  const ownVideo = video && video.pageUrl !== retweetVideo?.pageUrl ? video : null;
  const hasMixedOwn = Boolean(ownVideo && post.pics?.length);
  const hasMixedRetweet = Boolean(retweetVideo && post.retweeted?.pics?.length);
  const postUrl =
    post.postUrl && /^https?:\/\//i.test(post.postUrl) && URL.canParse(post.postUrl)
      ? post.postUrl
      : null;
  const pureRetweet =
    !post.content &&
    !post.pics?.length &&
    !(post.video?.pageUrl && post.video.coverUrl) &&
    post.retweeted;
  const displayCommentsCount =
    latestCommentsCount !== undefined ? latestCommentsCount : post.commentsCount;

  return (
    <article
      ref={isTarget ? targetRef : null}
      className={`post-card${pureRetweet ? ' pure-retweet' : ''}${highlighted ? ' flash-highlight' : ''}`}
    >
      {!pureRetweet && (
        <BloggerAvatar blogger={post.blogger} className="post-avatar" linkToHomepage />
      )}
      <div className="post-body">
        <header className="post-header">
          <strong className="post-author">
            {post.blogger?.screenName || '未知博主'}
            {post.blogger?.verified && <VerifiedBadge />}
          </strong>
        </header>
        {post.content && <PostContent content={post.content} onOpenImage={onOpenInlineImage} />}
        {hasMixedOwn && ownVideo && post.pics ? (
          <PostMixedMedia
            video={ownVideo}
            pics={post.pics}
            mblogId={post.mblogId}
            onOpen={onOpenImages}
          />
        ) : (
          <>
            {post.pics && <PostImages pics={post.pics} onOpen={onOpenImages} />}
            {ownVideo && <PostVideo video={ownVideo} mblogId={post.mblogId} />}
          </>
        )}
        {post.retweeted && (
          <aside className="post-retweet" aria-label="转发正文">
            <strong className="post-retweet-author">
              @{post.retweeted.screenName || '未知用户'}
            </strong>
            <PostContent
              content={post.retweeted.content ?? ''}
              className="post-retweet-content"
              onOpenImage={onOpenInlineImage}
            />
            {hasMixedRetweet && retweetVideo && post.retweeted.pics ? (
              <PostMixedMedia
                video={retweetVideo}
                pics={post.retweeted.pics}
                mblogId={post.mblogId}
                retweeted
                onOpen={onOpenImages}
              />
            ) : (
              <>
                {post.retweeted.pics && (
                  <PostImages pics={post.retweeted.pics} retweeted onOpen={onOpenImages} />
                )}
                {retweetVideo && (
                  <PostVideo video={retweetVideo} mblogId={post.mblogId} retweeted />
                )}
              </>
            )}
          </aside>
        )}
        <div className="post-actions">
          <div className="post-meta">
            <time className="post-time" dateTime={new Date(post.createdAt).toISOString()}>
              {formatDate(post.createdAt)}
            </time>
            {post.region && <span className="post-region">{post.region}</span>}
            {post.source && <span className="post-source">{post.source}</span>}
          </div>
          <div className="post-action-links">
            <PostLikeButton
              key={`${post.mblogId}:${likeSession}`}
              mblogId={post.mblogId}
              enabled={likeEnabled}
              session={likeSession}
              onUnauthorized={onUnauthorized}
              onCommentsCount={handleCommentsCount}
            />
            <PostCommentsToggleButton
              open={commentsOpen}
              count={displayCommentsCount}
              enabled={likeEnabled}
              onToggle={() => setCommentsOpen((current) => !current)}
            />
            {postUrl && (
              <a className="post-link" href={postUrl} target="_blank" rel="noopener">
                <ExternalLinkIcon aria-hidden="true" />
                查看原文
              </a>
            )}
          </div>
        </div>
        {commentsOpen && (
          <PostComments
            mblogId={post.mblogId}
            enabled={likeEnabled}
            session={likeSession}
            onUnauthorized={onUnauthorized}
            onTotalChange={handleCommentsCount}
            onOpenImages={onOpenImages}
            onOpenInlineImage={onOpenInlineImage}
            onClose={handleCloseComments}
          />
        )}
      </div>
    </article>
  );
});

function PostFeed({
  result,
  targetPostId,
  likeEnabled,
  likeSession,
  onUnauthorized,
}: {
  result: PostList;
  targetPostId?: string;
  likeEnabled: boolean;
  likeSession: number;
  onUnauthorized: () => void;
}) {
  const [viewer, setViewer] = useState<{ images: GalleryImage[]; index: number } | null>(null);
  const [highlighted, setHighlighted] = useState(targetPostId);
  const targetRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const target = targetRef.current;
    const day = target?.parentElement;
    const pane = target?.closest('.posts');
    if (!target || !day || !pane) return;
    const pendingImages = new Set(
      Array.from(day.querySelectorAll('img')).filter(
        (image) =>
          !image.complete &&
          (target.contains(image) ||
            image.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING),
      ),
    );
    let frame = requestAnimationFrame(() => {
      target.scrollIntoView({
        behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
        block: 'center',
      });
    });
    const timer = setTimeout(() => setHighlighted(undefined), 1600);
    function mediaSettled(event: Event) {
      if (!pendingImages.delete(event.target as HTMLImageElement)) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() =>
        target!.scrollIntoView({ behavior: 'instant', block: 'center' }),
      );
      if (!pendingImages.size) {
        day!.removeEventListener('load', mediaSettled, true);
        day!.removeEventListener('error', mediaSettled, true);
      }
    }
    function stopCentering() {
      cancelAnimationFrame(frame);
      day!.removeEventListener('load', mediaSettled, true);
      day!.removeEventListener('error', mediaSettled, true);
      pane!.removeEventListener('wheel', stopCentering);
      pane!.removeEventListener('pointerdown', stopCentering);
      pane!.removeEventListener('keydown', stopCentering);
    }
    day.addEventListener('load', mediaSettled, true);
    day.addEventListener('error', mediaSettled, true);
    pane.addEventListener('wheel', stopCentering, { passive: true });
    pane.addEventListener('pointerdown', stopCentering);
    pane.addEventListener('keydown', stopCentering);
    return () => {
      stopCentering();
      clearTimeout(timer);
    };
  }, [targetPostId]);
  const openImages = useCallback((images: GalleryImage[], index: number) => {
    setViewer({ images, index });
  }, []);
  const openInlineImage = useCallback((src: string) => {
    setViewer({ images: [{ src, previewSrc: src }], index: 0 });
  }, []);
  const handleCloseViewer = useCallback(() => {
    setViewer(null);
  }, []);
  return (
    <>
      {result.items.length === 0 && <p role="status">该日无微博。</p>}
      {result.items.map((post) => (
        <PostCard
          key={post.mblogId}
          post={post}
          isTarget={post.mblogId === targetPostId}
          highlighted={post.mblogId === highlighted}
          targetRef={targetRef}
          likeEnabled={likeEnabled}
          likeSession={likeSession}
          onUnauthorized={onUnauthorized}
          onOpenImages={openImages}
          onOpenInlineImage={openInlineImage}
        />
      ))}
      {viewer && (
        <ImageViewer
          images={viewer.images}
          initialIndex={viewer.index}
          onClose={handleCloseViewer}
        />
      )}
    </>
  );
}

export default memo(PostFeed);
