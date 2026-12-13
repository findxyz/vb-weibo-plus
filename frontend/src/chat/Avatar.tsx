import { Avatar as UiAvatar, AvatarFallback, AvatarImage } from '@ui-sdk/react/avatar';
import { useState } from 'react';

type Props = {
  name?: string | null;
  avatar?: string | null;
  className: string;
  senderId?: number;
  profileUrl?: string;
};

export default function Avatar({ name, avatar, className, senderId, profileUrl }: Props) {
  const [failedSrc, setFailedSrc] = useState<string>();
  const trimmed = avatar?.trim() ?? '';
  const showImage =
    Boolean(trimmed) &&
    URL.canParse(trimmed) &&
    /^https?:\/\//i.test(trimmed) &&
    trimmed !== failedSrc;
  const fallbackText = Array.from(name?.trim() ?? '')[0] || '群';

  function handleLoadingStatusChange(status: 'idle' | 'loading' | 'loaded' | 'error') {
    if (status === 'error' && showImage) setFailedSrc(trimmed);
  }

  const children = (
    <>
      {showImage && (
        <AvatarImage
          src={`/chat/image?${new URLSearchParams({ url: trimmed })}`}
          alt=""
          loading="lazy"
          decoding="async"
        />
      )}
      <AvatarFallback>{fallbackText}</AvatarFallback>
    </>
  );

  if (profileUrl) {
    return (
      <UiAvatar
        className={className}
        onLoadingStatusChange={handleLoadingStatusChange}
        render={
          <a
            href={profileUrl}
            target="_blank"
            rel="noopener noreferrer"
            data-sender-id={senderId}
            aria-label={`查看${name?.trim() || '群友'}的微博主页`}
          />
        }
      >
        {children}
      </UiAvatar>
    );
  }
  return (
    <UiAvatar
      className={className}
      aria-hidden="true"
      data-sender-id={senderId}
      onLoadingStatusChange={handleLoadingStatusChange}
    >
      {children}
    </UiAvatar>
  );
}
