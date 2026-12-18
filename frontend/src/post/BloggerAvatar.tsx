import { BadgeCheckIcon } from 'lucide-react';
import { memo, useCallback, useState } from 'react';
import type { Blogger } from './queries';

type LoadState = { src: string; status: 'loaded' | 'error' };

const BloggerAvatar = memo(function BloggerAvatar({
  blogger,
  className,
  linkToHomepage = false,
}: {
  blogger: Blogger | null;
  className: string;
  linkToHomepage?: boolean;
}) {
  const [loadState, setLoadState] = useState<LoadState>();
  const src = blogger?.avatar ?? '';
  const validUrl = Boolean(src) && URL.canParse(src) && /^https?:\/\//i.test(src);
  const failed = validUrl && loadState?.src === src && loadState.status === 'error';
  const loaded = validUrl && loadState?.src === src && loadState.status === 'loaded';
  const showImage = validUrl && !failed;
  const loadingStatus = !validUrl ? 'idle' : failed ? 'error' : loaded ? 'loaded' : 'loading';
  const fallbackText = (blogger?.screenName || '?').charAt(0);

  const imgRef = useCallback(
    (node: HTMLImageElement | null) => {
      if (!node || !src) return;
      if (node.complete && node.naturalWidth > 0) {
        setLoadState((prev) =>
          prev?.src === src && prev.status === 'loaded' ? prev : { src, status: 'loaded' },
        );
      }
    },
    [src],
  );

  const children = showImage ? (
    <img
      ref={imgRef}
      src={`/chat/image?${new URLSearchParams({ url: src })}`}
      alt=""
      loading="lazy"
      decoding="async"
      onLoad={() => setLoadState({ src, status: 'loaded' })}
      onError={() => setLoadState({ src, status: 'error' })}
    />
  ) : (
    <span>{fallbackText}</span>
  );

  const uid = blogger?.uid;
  if (linkToHomepage && uid !== undefined && Number.isSafeInteger(uid) && uid > 0) {
    const label = `前往 ${blogger?.screenName || '博主'} 的微博首页`;
    return (
      <a
        className={className}
        href={`https://weibo.com/u/${uid}`}
        target="_blank"
        rel="noopener"
        aria-label={label}
        title={label}
        data-loading-status={loadingStatus}
      >
        {children}
      </a>
    );
  }
  return (
    <span className={className} aria-hidden="true" data-loading-status={loadingStatus}>
      {children}
    </span>
  );
});

export default BloggerAvatar;

export const VerifiedBadge = memo(function VerifiedBadge() {
  return <BadgeCheckIcon className="verified-badge" role="img" aria-label="已认证" />;
});
