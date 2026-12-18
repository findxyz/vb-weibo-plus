import { memo, useCallback, useState } from 'react';

type Props = {
  name?: string | null;
  avatar?: string | null;
  className: string;
  senderId?: number;
  profileUrl?: string;
};

type LoadState = { src: string; status: 'loaded' | 'error' };

function Avatar({ name, avatar, className, senderId, profileUrl }: Props) {
  const [loadState, setLoadState] = useState<LoadState>();
  const trimmed = avatar?.trim() ?? '';
  const validUrl = Boolean(trimmed) && URL.canParse(trimmed) && /^https?:\/\//i.test(trimmed);
  const failed = validUrl && loadState?.src === trimmed && loadState.status === 'error';
  const loaded = validUrl && loadState?.src === trimmed && loadState.status === 'loaded';
  const showImage = validUrl && !failed;
  const loadingStatus = !validUrl ? 'idle' : failed ? 'error' : loaded ? 'loaded' : 'loading';
  const fallbackText = Array.from(name?.trim() ?? '')[0] || '群';

  const imgRef = useCallback(
    (node: HTMLImageElement | null) => {
      if (!node || !trimmed) return;
      if (node.complete && node.naturalWidth > 0) {
        setLoadState((prev) =>
          prev?.src === trimmed && prev.status === 'loaded'
            ? prev
            : { src: trimmed, status: 'loaded' },
        );
      }
    },
    [trimmed],
  );

  const children = showImage ? (
    <img
      ref={imgRef}
      src={`/chat/image?${new URLSearchParams({ url: trimmed })}`}
      alt=""
      loading="lazy"
      decoding="async"
      onLoad={() => setLoadState({ src: trimmed, status: 'loaded' })}
      onError={() => setLoadState({ src: trimmed, status: 'error' })}
    />
  ) : (
    <span>{fallbackText}</span>
  );

  if (profileUrl) {
    return (
      <a
        className={className}
        href={profileUrl}
        target="_blank"
        rel="noopener noreferrer"
        data-sender-id={senderId}
        data-loading-status={loadingStatus}
        aria-label={`查看${name?.trim() || '群友'}的微博主页`}
      >
        {children}
      </a>
    );
  }
  return (
    <span
      className={className}
      aria-hidden="true"
      data-sender-id={senderId}
      data-loading-status={loadingStatus}
    >
      {children}
    </span>
  );
}

export default memo(Avatar);
