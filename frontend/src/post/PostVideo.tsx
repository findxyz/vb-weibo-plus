import { PlayIcon, XIcon } from 'lucide-react';
import { useState } from 'react';
import type { GalleryImage } from './ImageViewer';
import type { PostImage } from './queries';
import type { VideoSource } from './video';

const VIDEO_PLAYER_WIDTH = 356;
const PLAY_POST_VIDEO_LABEL = '播放微博视频';
const PLAY_RETWEET_VIDEO_LABEL = '播放转发视频';

function validImageUrl(value?: string | null) {
  if (!value) return;
  if (/^\/post\/image(?:\?|$)/.test(value)) return value;
  if (/^https?:\/\//i.test(value) && URL.canParse(value)) return value;
}

export default function PostVideo({
  video,
  mblogId,
  retweeted = false,
}: {
  video: VideoSource;
  mblogId: string;
  retweeted?: boolean;
}) {
  const [failedSrc, setFailedSrc] = useState<string>();
  const [playing, setPlaying] = useState(false);
  const [playFailed, setPlayFailed] = useState(false);
  const failed = failedSrc === video.coverUrl;
  if (playing) {
    const query = new URLSearchParams({ mblogId });
    if (retweeted) query.set('retweeted', 'true');
    return (
      <video
        className="post-video-player"
        style={{ width: `${VIDEO_PLAYER_WIDTH}px` }}
        src={`/post/video?${query}`}
        controls
        autoPlay
        playsInline
        onError={() => {
          setPlaying(false);
          setPlayFailed(true);
        }}
      />
    );
  }
  return (
    <>
      <button
        type="button"
        className={`post-video${failed ? ' cover-failed' : ''}`}
        aria-label={retweeted ? PLAY_RETWEET_VIDEO_LABEL : PLAY_POST_VIDEO_LABEL}
        onClick={() => {
          setPlayFailed(false);
          setPlaying(true);
        }}
      >
        <img
          src={video.coverUrl}
          alt="视频封面"
          loading="lazy"
          decoding="async"
          hidden={failed}
          onError={() => setFailedSrc(video.coverUrl)}
        />
        <span className="post-video-play" aria-hidden="true">
          <span>
            <PlayIcon aria-hidden="true" />
          </span>
        </span>
      </button>
      {playFailed && (
        <div role="status">
          视频播放失败。
          <a href={video.pageUrl} target="_blank" rel="noopener">
            在浏览器打开
          </a>
        </div>
      )}
    </>
  );
}

export function PostMixedMedia({
  video,
  pics,
  mblogId,
  retweeted = false,
  onOpen,
}: {
  video: VideoSource;
  pics: PostImage[];
  mblogId: string;
  retweeted?: boolean;
  onOpen: (images: GalleryImage[], index: number) => void;
}) {
  const [failedSrc, setFailedSrc] = useState<string>();
  const [playing, setPlaying] = useState(false);
  const [playFailed, setPlayFailed] = useState(false);
  const failed = failedSrc === video.coverUrl;
  const seen = new Map<string, number>();
  const images = pics.flatMap((pic) => {
    const src = validImageUrl(pic.thumbnailUrl) || validImageUrl(pic.originalUrl);
    if (!src) return [];
    const baseKey = `${pic.pid}-${src}`;
    const count = seen.get(baseKey) ?? 0;
    seen.set(baseKey, count + 1);
    return [{ key: `${baseKey}-${count}`, src, original: validImageUrl(pic.originalUrl) || src }];
  });
  const totalCount = 1 + images.length;
  const query = new URLSearchParams({ mblogId });
  if (retweeted) query.set('retweeted', 'true');

  return (
    <div className="post-mixed-media">
      {playing && (
        <div className="post-mixed-player" style={{ width: `${VIDEO_PLAYER_WIDTH}px` }}>
          <video
            className="post-video-player"
            src={`/post/video?${query}`}
            controls
            autoPlay
            playsInline
            onError={() => {
              setPlaying(false);
              setPlayFailed(true);
            }}
          />
          <button
            type="button"
            className="post-mixed-close"
            aria-label="收起视频"
            title="收起视频"
            onClick={() => setPlaying(false)}
          >
            <XIcon aria-hidden="true" />
          </button>
        </div>
      )}
      {playFailed && (
        <div role="status">
          视频播放失败。
          <a href={video.pageUrl} target="_blank" rel="noopener">
            在浏览器打开
          </a>
        </div>
      )}
      <div
        className={`post-media-grid${playing ? ' compact' : ''}`}
        data-columns={totalCount === 4 ? 4 : 3}
      >
        <button
          type="button"
          className={`post-video post-media-tile post-video-tile${playing ? ' active' : ''}${failed ? ' cover-failed' : ''}`}
          aria-label={retweeted ? PLAY_RETWEET_VIDEO_LABEL : PLAY_POST_VIDEO_LABEL}
          aria-pressed={playing}
          onClick={() => {
            setPlayFailed(false);
            setPlaying((current) => !current);
          }}
        >
          <img
            src={video.coverUrl}
            alt="视频封面"
            loading="lazy"
            decoding="async"
            hidden={failed}
            onError={() => setFailedSrc(video.coverUrl)}
          />
          <span className="post-video-play" aria-hidden="true">
            <span>
              <PlayIcon aria-hidden="true" />
            </span>
          </span>
        </button>
        {images.map((image, index) => (
          <button
            key={image.key}
            type="button"
            className={`post-media-tile ${retweeted ? 'post-retweet-pic' : 'post-pic'}`}
            aria-label={`查看${retweeted ? '转发' : ''}微博图片 ${index + 1}`}
            aria-haspopup="dialog"
            onClick={() =>
              onOpen(
                images.map((item) => ({ src: item.original, previewSrc: item.src })),
                index,
              )
            }
          >
            <img
              src={image.src}
              alt={retweeted ? '转发微博图片' : '微博图片'}
              loading="lazy"
              decoding="async"
            />
          </button>
        ))}
      </div>
    </div>
  );
}
