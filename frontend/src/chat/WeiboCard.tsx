import { useQuery } from '@tanstack/react-query';
import { XIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import Avatar from './Avatar';
import { fetchMessageWeiboCover, fetchMessageWeiboText, messageWeiboVideoUrl } from './api';
import type { ImageSelection } from './ImageViewer';
import MessageText from './MessageText';
import { fitVideoFrame, VIDEO_PLAYER_WIDTH, type VideoFrameFit } from '../shared/video';

export type WeiboStatus = {
  idstr?: string | null;
  isLongText?: boolean;
  user?: {
    screen_name?: string | null;
    avatar_hd?: string | null;
    avatar_large?: string | null;
    profile_image_url?: string | null;
  } | null;
  text?: string | null;
  pic_ids?: string[] | null;
  original_pic?: string | null;
  bmiddle_pic?: string | null;
  thumbnail_pic?: string | null;
  page_info?: {
    object_type?: string | null;
    type?: number | string | null;
    media_info?: unknown;
  } | null;
  extend_info?: { video_summary?: { video_oid?: string | null } | null } | null;
  biz_ids?: (number | string)[] | null;
  retweeted_status?: WeiboStatus | null;
};

export type WeiboUrlObject = {
  status?: WeiboStatus | null;
  url_ori?: string | null;
  info?: { url_long?: string | null } | null;
};

type WeiboReference = { gid: number; mid: number; retweeted: boolean };

function formatVideoDuration(seconds: number) {
  if (!seconds || seconds <= 0) return '';
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function resolveVideoHref(id: string, pageUrl?: string | null) {
  return pageUrl && /^https?:\/\//i.test(pageUrl) && URL.canParse(pageUrl)
    ? pageUrl
    : `https://weibo.com/detail/${encodeURIComponent(id)}`;
}

function WeiboVideoCover({
  id,
  gid,
  mid,
  retweeted,
  authRecoveryToken = 0,
}: WeiboReference & { id: string; authRecoveryToken?: number }) {
  const frame = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [src, setSrc] = useState('');
  const [loadedSrc, setLoadedSrc] = useState('');
  const [frameFit, setFrameFit] = useState<VideoFrameFit>();
  const [playing, setPlaying] = useState(false);
  const [playFailed, setPlayFailed] = useState(false);
  const handledRecoveryTokenRef = useRef(authRecoveryToken);
  useEffect(() => {
    if (authRecoveryToken === handledRecoveryTokenRef.current) return;
    handledRecoveryTokenRef.current = authRecoveryToken;
    if (playFailed) setPlayFailed(false);
  }, [authRecoveryToken, playFailed]);
  useEffect(() => {
    const target = frame.current;
    if (!target) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setVisible(true);
        observer.disconnect();
      }
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, []);

  const { data: cover } = useQuery({
    queryKey: ['chat', 'weibo-cover', id, retweeted, 0],
    queryFn: ({ signal }) => fetchMessageWeiboCover(gid, mid, retweeted, signal, 0),
    enabled: visible,
    retry: false,
    staleTime: Infinity,
  });
  useEffect(() => {
    if (!cover) return;
    const url = URL.createObjectURL(cover.image);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [cover]);

  const href = resolveVideoHref(id, cover?.pageUrl);
  const displayWidth = playing ? VIDEO_PLAYER_WIDTH : frameFit?.width;
  const durationLabel = formatVideoDuration(cover?.duration ?? 0);

  return (
    <>
      <div
        ref={frame}
        className="weibo-card-video-cover"
        data-fit={!playing && frameFit?.contained ? 'contain' : undefined}
        style={displayWidth ? { width: `${displayWidth}px` } : undefined}
      >
        {playing ? (
          <video
            src={messageWeiboVideoUrl(gid, mid, retweeted, 0)}
            controls
            autoPlay
            playsInline
            onError={() => {
              setPlaying(false);
              setPlayFailed(true);
            }}
          />
        ) : (
          <button
            type="button"
            className="video-preview"
            aria-label={retweeted ? '播放原微博视频' : '播放微博视频'}
            onClick={() => {
              setPlayFailed(false);
              setPlaying(true);
            }}
          >
            {src && (
              <img
                src={src}
                alt="视频封面"
                data-loaded={loadedSrc === src}
                onLoad={(event) => {
                  const next = fitVideoFrame(
                    event.currentTarget.naturalWidth,
                    event.currentTarget.naturalHeight,
                  );
                  if (next) setFrameFit(next);
                  setLoadedSrc(src);
                }}
                onError={() => setSrc('')}
              />
            )}
            <span aria-hidden="true">▶</span>
            {durationLabel && <em className="video-duration-badge">{durationLabel}</em>}
          </button>
        )}
      </div>
      {playFailed && (
        <div role="status">
          视频播放失败。
          <a href={href} target="_blank" rel="noopener noreferrer">
            在浏览器打开
          </a>
        </div>
      )}
    </>
  );
}

function WeiboMixedVideoTile({
  id,
  gid,
  mid,
  retweeted,
  videoIndex,
  active,
  visible,
  onSelect,
  onResolvePageUrl,
}: WeiboReference & {
  id: string;
  videoIndex: number;
  active: boolean;
  visible: boolean;
  onSelect: () => void;
  onResolvePageUrl: (videoIndex: number, pageUrl: string | null) => void;
}) {
  const [src, setSrc] = useState('');
  const [loadedSrc, setLoadedSrc] = useState('');
  const { data: cover } = useQuery({
    queryKey: ['chat', 'weibo-cover', id, retweeted, videoIndex],
    queryFn: ({ signal }) => fetchMessageWeiboCover(gid, mid, retweeted, signal, videoIndex),
    enabled: visible,
    retry: false,
    staleTime: Infinity,
  });
  useEffect(() => {
    if (!cover) return;
    onResolvePageUrl(videoIndex, cover.pageUrl ?? null);
    const url = URL.createObjectURL(cover.image);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [cover, onResolvePageUrl, videoIndex]);

  const durationLabel = formatVideoDuration(cover?.duration ?? 0);
  const label = `${retweeted ? '播放原微博视频' : '播放微博视频'} ${videoIndex + 1}`;

  return (
    <button
      type="button"
      className={`weibo-card-media-tile weibo-card-video-tile${active ? ' active' : ''}`}
      aria-label={label}
      aria-pressed={active}
      onClick={onSelect}
    >
      {src && (
        <img
          src={src}
          alt="视频封面"
          data-loaded={loadedSrc === src}
          onLoad={() => setLoadedSrc(src)}
          onError={() => setSrc('')}
        />
      )}
      <span className="video-tile-play" aria-hidden="true">
        ▶
      </span>
      {durationLabel && <em className="video-duration-badge">{durationLabel}</em>}
    </button>
  );
}

function WeiboPictureButton({
  src,
  className,
  index,
  onOpen,
  authRecoveryToken = 0,
}: {
  src: string;
  className: string;
  index: number;
  onOpen: () => void;
  authRecoveryToken?: number;
}) {
  const [failedSrc, setFailedSrc] = useState<string>();
  const [retryKey, setRetryKey] = useState(0);
  const handledRecoveryTokenRef = useRef(authRecoveryToken);
  useEffect(() => {
    if (authRecoveryToken === handledRecoveryTokenRef.current) return;
    handledRecoveryTokenRef.current = authRecoveryToken;
    if (failedSrc) {
      setFailedSrc(undefined);
      setRetryKey((key) => key + 1);
    }
  }, [authRecoveryToken, failedSrc]);
  return (
    <button
      type="button"
      className={className}
      hidden={failedSrc === src}
      aria-label={`查看微博图片 ${index + 1}`}
      onClick={onOpen}
    >
      <img
        key={retryKey}
        src={src}
        alt=""
        loading="lazy"
        decoding="async"
        onError={() => setFailedSrc(src)}
      />
    </button>
  );
}

function WeiboMixedMedia({
  id,
  gid,
  mid,
  retweeted,
  videoCount,
  images,
  onOpenImage,
  authRecoveryToken = 0,
}: WeiboReference & {
  id: string;
  videoCount: number;
  images: { url: string; previewUrl: string }[];
  onOpenImage: (selection: ImageSelection) => void;
  authRecoveryToken?: number;
}) {
  const gridRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [activeVideo, setActiveVideo] = useState<number | null>(null);
  const [playFailed, setPlayFailed] = useState(false);
  const [pageUrls, setPageUrls] = useState<Record<number, string | null>>({});
  const handledRecoveryTokenRef = useRef(authRecoveryToken);
  useEffect(() => {
    if (authRecoveryToken === handledRecoveryTokenRef.current) return;
    handledRecoveryTokenRef.current = authRecoveryToken;
    if (playFailed) setPlayFailed(false);
  }, [authRecoveryToken, playFailed]);

  useEffect(() => {
    const target = gridRef.current;
    if (!target) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setVisible(true);
        observer.disconnect();
      }
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, []);

  const handleResolvePageUrl = useRef((videoIndex: number, pageUrl: string | null) => {
    setPageUrls((previous) =>
      previous[videoIndex] === pageUrl ? previous : { ...previous, [videoIndex]: pageUrl },
    );
  }).current;

  const totalCount = videoCount + images.length;
  const videoIndices = Array.from({ length: videoCount }, (_, index) => index);
  const activeHref = resolveVideoHref(
    id,
    activeVideo !== null ? pageUrls[activeVideo] : pageUrls[0],
  );

  return (
    <div ref={gridRef} className="weibo-card-mixed">
      {activeVideo !== null && (
        <div className="weibo-card-mixed-player" style={{ width: `${VIDEO_PLAYER_WIDTH}px` }}>
          <video
            key={activeVideo}
            src={messageWeiboVideoUrl(gid, mid, retweeted, activeVideo)}
            controls
            autoPlay
            playsInline
            onError={() => {
              setActiveVideo(null);
              setPlayFailed(true);
            }}
          />
          <button
            type="button"
            className="weibo-card-mixed-close"
            aria-label="收起视频"
            title="收起视频"
            onClick={() => setActiveVideo(null)}
          >
            <XIcon aria-hidden="true" />
          </button>
        </div>
      )}
      {playFailed && (
        <div role="status">
          视频播放失败。
          <a href={activeHref} target="_blank" rel="noopener noreferrer">
            在浏览器打开
          </a>
        </div>
      )}
      <div
        className={`weibo-card-media-grid${activeVideo !== null ? ' compact' : ''}`}
        data-columns={totalCount === 4 ? 4 : 3}
      >
        {videoIndices.map((videoIndex) => (
          <WeiboMixedVideoTile
            key={videoIndex}
            id={id}
            gid={gid}
            mid={mid}
            retweeted={retweeted}
            videoIndex={videoIndex}
            active={activeVideo === videoIndex}
            visible={visible}
            onResolvePageUrl={handleResolvePageUrl}
            onSelect={() => {
              setPlayFailed(false);
              setActiveVideo((current) => (current === videoIndex ? null : videoIndex));
            }}
          />
        ))}
        {images.map((image, index) => (
          <WeiboPictureButton
            key={image.url}
            src={image.previewUrl}
            className="weibo-card-media-tile weibo-card-picture"
            index={index}
            onOpen={() => onOpenImage({ images, index })}
            authRecoveryToken={authRecoveryToken}
          />
        ))}
      </div>
    </div>
  );
}

function WeiboContent({
  status,
  gid,
  mid,
  retweeted,
  href,
  onOpenImage,
  authRecoveryToken = 0,
}: WeiboReference & {
  status: WeiboStatus;
  href?: string;
  onOpenImage: (selection: ImageSelection) => void;
  authRecoveryToken?: number;
}) {
  const id = status.idstr || '';
  const needsLongText = Boolean(status.isLongText);
  const longText = useQuery({
    queryKey: ['chat', 'weibo-text', id || `${gid}:${mid}:${retweeted}`],
    queryFn: ({ signal }) => fetchMessageWeiboText(gid, mid, signal, retweeted),
    enabled: needsLongText,
    staleTime: Infinity,
  });
  const preview = (status.text ?? '').replace(/<[^>]+>/g, '').trim();
  const rawText = needsLongText ? (longText.data ?? preview) : preview;
  const text = rawText.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n');
  const bizVideoCount = status.biz_ids?.filter((bid) => String(bid) === '230444').length ?? 0;
  const hasSingleVideoSignal =
    status.page_info?.object_type === 'video' ||
    Boolean(status.page_info?.media_info) ||
    String(status.page_info?.type) === '5' ||
    Boolean(status.extend_info?.video_summary?.video_oid);
  const videoCount = id ? (bizVideoCount > 0 ? bizVideoCount : hasSingleVideoSignal ? 1 : 0) : 0;
  const author = status.user?.screen_name?.trim() ?? '';
  const avatar =
    status.user?.avatar_hd || status.user?.avatar_large || status.user?.profile_image_url;
  const firstPicture = status.original_pic || status.bmiddle_pic || status.thumbnail_pic || '';
  const base = firstPicture
    ? firstPicture.slice(0, firstPicture.lastIndexOf('/'))
    : 'https://wx1.sinaimg.cn/large';
  const pictures = status.pic_ids?.length
    ? status.pic_ids.map((pid) => `${base}/${encodeURIComponent(pid)}.jpg`)
    : firstPicture
      ? [firstPicture]
      : [];
  const proxyUrl = (url: string) => `/chat/image?${new URLSearchParams({ url })}`;
  const images = pictures.map((url) => ({
    url: proxyUrl(url.replace(/\/(thumbnail|bmiddle)\//, '/large/')),
    previewUrl: proxyUrl(url.replace(/\/(thumbnail|large)\//, '/bmiddle/')),
  }));
  const isMixedMedia = videoCount >= 2 || (videoCount >= 1 && images.length > 0);

  const showHeader = Boolean(author) || (!retweeted && Boolean(href));

  return (
    <>
      {showHeader && (
        <div className="weibo-card-header">
          <div className="weibo-card-header-main">
            {author && (
              <>
                <Avatar className="weibo-card-avatar" name={author} avatar={avatar} />
                <div className="weibo-card-author">{author}</div>
              </>
            )}
            {!retweeted && <span className="weibo-card-badge">微博</span>}
          </div>
          {!retweeted && href && (
            <a className="weibo-card-link" href={href} target="_blank" rel="noopener noreferrer">
              查看微博
            </a>
          )}
        </div>
      )}
      {text && (
        <div className="weibo-card-summary">
          <MessageText text={text} />
        </div>
      )}
      {needsLongText && longText.isFetching && <div role="status">正在加载微博全文……</div>}
      {needsLongText && longText.isError && (
        <div role="alert">
          微博全文加载失败，当前仅显示预览。
          <button
            type="button"
            className="weibo-card-retry"
            onClick={() => {
              void longText.refetch();
            }}
          >
            重试加载全文
          </button>
        </div>
      )}
      {isMixedMedia && (
        <WeiboMixedMedia
          key={id}
          id={id}
          gid={gid}
          mid={mid}
          retweeted={retweeted}
          videoCount={videoCount}
          images={images}
          onOpenImage={onOpenImage}
          authRecoveryToken={authRecoveryToken}
        />
      )}
      {!isMixedMedia && videoCount === 1 && (
        <WeiboVideoCover
          key={id}
          id={id}
          gid={gid}
          mid={mid}
          retweeted={retweeted}
          authRecoveryToken={authRecoveryToken}
        />
      )}
      {!isMixedMedia && images.length > 0 && (
        <div className="weibo-card-pictures">
          {images.map((image, index) => (
            <WeiboPictureButton
              key={image.url}
              src={image.previewUrl}
              className="weibo-card-picture"
              index={index}
              onOpen={() => onOpenImage({ images, index })}
              authRecoveryToken={authRecoveryToken}
            />
          ))}
        </div>
      )}
    </>
  );
}

export default function WeiboCard({
  urlObject,
  gid,
  mid,
  onOpenImage,
  authRecoveryToken = 0,
}: {
  urlObject: WeiboUrlObject;
  gid: number;
  mid: number;
  onOpenImage: (selection: ImageSelection) => void;
  authRecoveryToken?: number;
}) {
  const status = urlObject.status ?? {};
  const link = urlObject.url_ori || urlObject.info?.url_long || '';
  const href = /^https?:\/\//i.test(link) ? link : '';

  return (
    <div className="bubble weibo-card">
      <WeiboContent
        status={status}
        gid={gid}
        mid={mid}
        retweeted={false}
        href={href}
        onOpenImage={onOpenImage}
        authRecoveryToken={authRecoveryToken}
      />
      {status.retweeted_status && (
        <div className="weibo-card-retweet">
          <WeiboContent
            status={status.retweeted_status}
            gid={gid}
            mid={mid}
            retweeted
            onOpenImage={onOpenImage}
            authRecoveryToken={authRecoveryToken}
          />
        </div>
      )}
    </div>
  );
}
