import {
  useIsMutating,
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { ThumbsUpIcon } from 'lucide-react';
import { memo, type RefObject, useMemo, useRef } from 'react';
import { useOnceInView } from '../shared/runtime';
import { getJson, isUnauthorized } from './queries';

type LikeState = { liked: boolean; count: number; commentsCount?: number | null };

function ActivePostLikeButton({
  buttonRef,
  mblogId,
  enabled,
  session,
  onUnauthorized,
  onCommentsCount,
}: {
  buttonRef: RefObject<HTMLButtonElement | null>;
  mblogId: string;
  enabled: boolean;
  session: number;
  onUnauthorized: () => void;
  onCommentsCount?: (count: number) => void;
}) {
  const client = useQueryClient();
  const queryKey = useMemo(() => ['post', 'like', session, mblogId], [session, mblogId]);
  const processing = useIsMutating({ mutationKey: queryKey, exact: true }) > 0;
  const latest = useMutationState({
    filters: { mutationKey: queryKey, exact: true },
    select: (mutation) => ({
      status: mutation.state.status,
      error: mutation.state.error,
      target: mutation.state.variables as LikeState | undefined,
    }),
  }).at(-1);
  const state = useQuery({
    queryKey,
    enabled,
    staleTime: 0,
    gcTime: 0,
    initialData: processing ? latest?.target : undefined,
    queryFn: async ({ signal }) => {
      try {
        const result = await getJson<LikeState>(
          `/post/like?${new URLSearchParams({ mblogId })}`,
          signal,
          15000,
          { cache: 'no-store' },
        );
        if (typeof result?.commentsCount === 'number') {
          onCommentsCount?.(result.commentsCount);
        }
        return result;
      } catch (error) {
        if (isUnauthorized(error)) onUnauthorized();
        throw error;
      }
    },
  });
  const confirmed = state.isError || state.isFetching ? undefined : state.data;
  const message = !processing && latest?.status === 'error' ? latest.error?.message : '';
  const operation = useMutation({
    mutationKey: queryKey,
    retry: false,
    onMutate: (target) => {
      client.setQueryData(queryKey, target);
    },
    onError: (error) => {
      if (isUnauthorized(error)) onUnauthorized();
    },
    mutationFn: (target: LikeState) =>
      getJson<void>('/post/like', new AbortController().signal, 15000, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ mblogId, liked: String(target.liked) }),
      }),
  });

  function click() {
    if (
      !enabled ||
      processing ||
      !confirmed ||
      client.isMutating({ mutationKey: queryKey, exact: true })
    )
      return;
    operation.mutate({
      liked: !confirmed.liked,
      count: Math.max(0, confirmed.count + (confirmed.liked ? -1 : 1)),
    });
  }

  const label = state.isFetching
    ? '查询中…'
    : !confirmed
      ? '状态未知'
      : confirmed.liked
        ? '已赞'
        : '点赞';
  const name = state.isFetching
    ? '正在查询点赞状态'
    : !confirmed
      ? '点赞状态未知'
      : confirmed.liked
        ? '取消点赞'
        : '点赞';
  return (
    <div className="post-like">
      {confirmed ? (
        <button
          ref={buttonRef}
          type="button"
          className="post-like-button"
          aria-pressed={confirmed.liked}
          data-pressed={confirmed.liked ? '' : undefined}
          onClick={click}
          aria-label={name}
          disabled={!enabled}
          aria-disabled={enabled && processing ? 'true' : undefined}
          title={confirmed.liked ? '取消点赞' : undefined}
        >
          <ThumbsUpIcon aria-hidden="true" />
          {label}
        </button>
      ) : (
        <button
          ref={buttonRef}
          type="button"
          className="post-like-button"
          aria-label={name}
          disabled
        >
          <ThumbsUpIcon aria-hidden="true" />
          {label}
        </button>
      )}
      {confirmed && (
        <span className="post-like-count" aria-label={`当前点赞数：${confirmed.count}`}>
          {confirmed.count}
        </span>
      )}
      {(message || state.isError) && (
        <span
          className="post-like-error"
          role="status"
          title={!message && state.error?.message ? state.error.message : undefined}
        >
          {message || '点赞查询失败'}
        </span>
      )}
    </div>
  );
}

function PostLikeButton({
  mblogId,
  enabled,
  session,
  onUnauthorized,
  onCommentsCount,
}: {
  mblogId: string;
  enabled: boolean;
  session: number;
  onUnauthorized: () => void;
  onCommentsCount?: (count: number) => void;
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const client = useQueryClient();
  const queryKey = useMemo(() => ['post', 'like', session, mblogId], [session, mblogId]);
  const hasMutationHistory =
    client.isMutating({ mutationKey: queryKey, exact: true }) > 0 ||
    client.getMutationCache().findAll({ mutationKey: queryKey, exact: true }).length > 0;
  const hasBeenVisible = useOnceInView(buttonRef, {
    rootMargin: '0px',
    ancestorSelector: '.post-card',
    rootSelector: '.posts',
    canTrigger: () => client.isMutating({ mutationKey: queryKey, exact: true }) === 0,
  });

  if (!hasBeenVisible && !hasMutationHistory) {
    return (
      <div className="post-like">
        <button
          ref={buttonRef}
          type="button"
          className="post-like-button"
          aria-label="点赞状态未知"
          disabled
        >
          <ThumbsUpIcon aria-hidden="true" />
          状态未知
        </button>
      </div>
    );
  }

  return (
    <ActivePostLikeButton
      buttonRef={buttonRef}
      mblogId={mblogId}
      enabled={enabled}
      session={session}
      onUnauthorized={onUnauthorized}
      onCommentsCount={onCommentsCount}
    />
  );
}

export default memo(PostLikeButton);
