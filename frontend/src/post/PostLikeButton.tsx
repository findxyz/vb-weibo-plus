import { Button } from '@ui-sdk/react/button';
import { Toggle, ToggleIcon } from '@ui-sdk/react/toggle';
import { ThumbsUpIcon } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  useIsMutating,
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { getJson, isUnauthorized } from './queries';

type LikeState = { liked: boolean; count: number; commentsCount?: number | null };

export default function PostLikeButton({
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
  const [hasBeenVisible, setHasBeenVisible] = useState(false);
  const client = useQueryClient();
  const queryKey = useMemo(() => ['post', 'like', session, mblogId], [session, mblogId]);
  const params = new URLSearchParams({ mblogId });
  const processing = useIsMutating({ mutationKey: queryKey, exact: true }) > 0;
  const load = ({ signal }: { signal: AbortSignal }) =>
    getJson<LikeState>(`/post/like?${params}`, signal, 15000, { cache: 'no-store' });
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
    enabled: enabled && hasBeenVisible,
    staleTime: 0,
    gcTime: 0,
    initialData: processing ? latest?.target : undefined,
    queryFn: load,
  });
  const confirmed = state.isError || state.isFetching ? undefined : state.data;
  const message = !processing && latest?.status === 'error' ? latest.error?.message : '';
  const operation = useMutation({
    mutationKey: queryKey,
    retry: false,
    onMutate: (target) => {
      client.setQueryData(queryKey, target);
    },
    mutationFn: (target: LikeState) =>
      getJson<void>('/post/like', new AbortController().signal, 15000, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ mblogId, liked: String(target.liked) }),
      }),
  });

  useEffect(() => {
    const button = buttonRef.current!;
    const observer = new IntersectionObserver(
      (entries) => {
        if (
          !entries.some((entry) => entry.isIntersecting) ||
          client.isMutating({ mutationKey: queryKey, exact: true })
        )
          return;
        setHasBeenVisible(true);
        observer.disconnect();
      },
      { root: button.closest('.posts') },
    );
    observer.observe(button.closest('.post-card')!);
    return () => observer.disconnect();
  }, [client, queryKey]);
  useEffect(() => {
    if ([state.error, latest?.error].some(isUnauthorized)) onUnauthorized();
  }, [state.error, latest?.error, onUnauthorized]);
  useEffect(() => {
    if (typeof state.data?.commentsCount === 'number') {
      onCommentsCount?.(state.data.commentsCount);
    }
  }, [state.data?.commentsCount, onCommentsCount]);

  function click() {
    if (!enabled || !confirmed || client.isMutating({ mutationKey: queryKey, exact: true })) return;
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
        <Toggle
          ref={buttonRef}
          className="post-like-button"
          pressed={confirmed.liked}
          onPressedChange={click}
          aria-label={name}
          disabled={!enabled || processing}
          focusableWhenDisabled={enabled && processing}
          title={confirmed.liked ? '取消点赞' : undefined}
        >
          <ToggleIcon>
            <ThumbsUpIcon aria-hidden="true" />
          </ToggleIcon>
          {label}
        </Toggle>
      ) : (
        <Button
          ref={buttonRef}
          type="button"
          className="post-like-button"
          aria-label={name}
          disabled
        >
          <ThumbsUpIcon aria-hidden="true" />
          {label}
        </Button>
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
