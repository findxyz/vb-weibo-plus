import {
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from '@ui-sdk/react/popover';
import { XIcon } from 'lucide-react';
import { memo, useEffect, useRef, useState } from 'react';
import Avatar from './Avatar';
import MessageText from './MessageText';
import QuoteBlock from './QuoteBlock';
import WeiboCard, { type WeiboUrlObject } from './WeiboCard';
import { ATTITUDE_ICONS, OFFICIAL_ATTITUDES } from './attitudes';
import { emojiSource } from './emoji';
import type { Attitude, ChatMessage } from './api';
import type { ImageSelection } from './ImageViewer';
import { canAskMessage } from './message-ask';
import { resolveMessageQuote, type ResolvedMessageQuote } from './message-quote';
import { canReplyMessage } from './message-reply';
import MessageAskPopover from './MessageAskPopover';
import { useLoopingGif } from './useLoopingGif';
import { fitVideoFrame, VIDEO_PLAYER_WIDTH, type VideoFrameFit } from '../shared/video';

const timeFormatter = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

const HIDDEN_CAPTIONS = new Set(['分享图片', '分享视频', '[动画表情]']);
const SYSTEM_SENDER = '粉丝群';
const WEIBO_CARD_TYPE = 14;
const STICKER_FRAME_HEIGHT = 120;
const STICKER_MIN_WIDTH = 72;
const STICKER_MAX_WIDTH = 240;

function fitStickerFrame(
  width: number,
  height: number,
): { width: number; contained: boolean } | undefined {
  if (!width || !height) return undefined;
  const natural = Math.round((STICKER_FRAME_HEIGHT * width) / height);
  return {
    width: Math.min(STICKER_MAX_WIDTH, Math.max(STICKER_MIN_WIDTH, natural)),
    contained: natural > STICKER_MAX_WIDTH || natural < STICKER_MIN_WIDTH,
  };
}

function messageBody(
  message: ChatMessage,
  text: string,
  hideText: boolean,
  onOpenImage: (selection: ImageSelection) => void,
  authRecoveryToken: number,
  resolvedQuote: ResolvedMessageQuote | null,
) {
  if (message.fileUrl) {
    return (
      <div className="bubble">
        <a
          className="file-download"
          href={message.fileUrl}
          download={message.text || ''}
          target="_blank"
          rel="noopener noreferrer"
        >
          {message.text || '下载文件'}
        </a>
      </div>
    );
  }
  const card =
    message.mediaType === WEIBO_CARD_TYPE
      ? (message.urlObjects?.[0] as WeiboUrlObject | undefined)
      : undefined;
  if (card?.status)
    return (
      <WeiboCard
        urlObject={card}
        gid={message.gid}
        mid={message.mid}
        onOpenImage={onOpenImage}
        authRecoveryToken={authRecoveryToken}
      />
    );
  if (hideText) return null;
  if (resolvedQuote) {
    return (
      <div className="quote-timeline">
        <QuoteBlock quote={resolvedQuote.quote} />
        {resolvedQuote.body && (
          <div className="quote-reply-step">
            <span className="quote-reply-dot" aria-hidden="true" />
            <div className="bubble quote-reply-body">
              <MessageText text={resolvedQuote.body} />
            </div>
          </div>
        )}
      </div>
    );
  }
  return (
    <div className="bubble">
      <MessageText text={text} />
    </div>
  );
}

type Props = {
  message: ChatMessage;
  isAdmin: boolean;
  onOpenImage: (selection: ImageSelection) => void;
  highlighted?: boolean;
  attitudesEnabled?: boolean;
  pendingAttitudes?: ReadonlySet<string>;
  onToggleAttitude?: (mid: number, name: string, nextSelected: boolean) => void;
  askEnabled?: boolean;
  askDisabled?: boolean;
  askDisabledReason?: string;
  onPrepareAsk?: () => void;
  onSubmitAsk?: (question: string) => void;
  replyEnabled?: boolean;
  onReply?: (message: ChatMessage) => void;
  resolvedQuote?: ResolvedMessageQuote | null;
  onAuthExpired?: () => void;
  authRecoveryToken?: number;
};

function AttitudeIcon({
  name,
  sticker,
  className,
}: {
  name: string;
  sticker?: string;
  className?: string;
}) {
  const [failedSrc, setFailedSrc] = useState<string>();
  if (sticker && failedSrc !== sticker) {
    return (
      <img
        className={className}
        src={sticker}
        alt={name}
        loading="lazy"
        onError={() => setFailedSrc(sticker)}
      />
    );
  }
  return <span aria-hidden="true">{ATTITUDE_ICONS[name] ?? name}</span>;
}

function attitudeChips(
  mid: number,
  attitudes: Attitude[],
  interactive: boolean,
  pendingAttitudes?: ReadonlySet<string>,
  onToggleAttitude?: (mid: number, name: string, nextSelected: boolean) => void,
) {
  return attitudes
    .filter((attitude) => attitude?.name && (attitude.count ?? 0) > 0)
    .map((attitude) => {
      const name = attitude.name as string;
      const sticker = emojiSource(`[${name}]`);
      const selected = Boolean(attitude.selected);
      const pending = Boolean(pendingAttitudes?.has(`${mid}:${name}`));
      const content = (
        <>
          <AttitudeIcon name={name} sticker={sticker} className="attitude-chip-icon" />
          {attitude.count}
        </>
      );
      if (interactive && onToggleAttitude) {
        return (
          <button
            key={name}
            type="button"
            className={`attitude-chip attitude-chip-button${selected ? ' selected' : ''}`}
            title={name}
            aria-label={
              selected
                ? `取消表态 ${name}（${attitude.count}）`
                : `表态 ${name}（${attitude.count}）`
            }
            aria-pressed={selected}
            disabled={pending}
            onClick={() => onToggleAttitude(mid, name, !selected)}
          >
            {content}
          </button>
        );
      }
      return (
        <span key={name} className={`attitude-chip${selected ? ' selected' : ''}`} title={name}>
          {content}
        </span>
      );
    });
}

function MessageItem({
  message,
  isAdmin,
  onOpenImage,
  highlighted = false,
  attitudesEnabled = false,
  pendingAttitudes,
  onToggleAttitude,
  askEnabled = false,
  askDisabled = false,
  askDisabledReason = '',
  onPrepareAsk,
  onSubmitAsk,
  replyEnabled = false,
  onReply,
  resolvedQuote,
  onAuthExpired,
  authRecoveryToken = 0,
}: Props) {
  const [playing, setPlaying] = useState(false);
  const [playFailed, setPlayFailed] = useState(false);
  const [videoFrame, setVideoFrame] = useState<{ src: string; fit: VideoFrameFit }>();
  const [loadedVideoCoverSrc, setLoadedVideoCoverSrc] = useState<string>();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [loadedStickerSource, setLoadedStickerSource] = useState<string>();
  const [stickerFrame, setStickerFrame] = useState<{
    src: string;
    width: number;
    contained: boolean;
  }>();
  const [failedImageSrc, setFailedImageSrc] = useState<string>();
  const [failedVideoCoverSrc, setFailedVideoCoverSrc] = useState<string>();
  const [imageRetryKey, setImageRetryKey] = useState(0);
  const [videoCoverRetryKey, setVideoCoverRetryKey] = useState(0);
  const handledRecoveryTokenRef = useRef(authRecoveryToken);
  const previewRef = useRef<HTMLButtonElement>(null);
  const isSystem = message.senderName?.trim() === SYSTEM_SENDER;
  const hasVideo = Boolean(message.videoUrl) && Boolean(message.previewUrl);
  const hasImage = Boolean(message.previewUrl) && !hasVideo;
  const isSticker = message.mediaType === 15;
  const imageSource = useLoopingGif(
    message.previewUrl,
    hasImage && !isSystem && isSticker,
    previewRef,
    imageRetryKey,
  );
  const imageFailed = Boolean(imageSource) && failedImageSrc === imageSource;
  const videoCoverFailed =
    Boolean(message.previewUrl) && failedVideoCoverSrc === message.previewUrl;
  const videoCoverLoaded =
    Boolean(message.previewUrl) && loadedVideoCoverSrc === message.previewUrl;
  const videoFit = videoFrame && videoFrame.src === message.previewUrl ? videoFrame.fit : undefined;
  const stickerFit =
    isSticker && imageSource && stickerFrame && stickerFrame.src === imageSource
      ? stickerFrame
      : undefined;

  useEffect(() => {
    if (authRecoveryToken === handledRecoveryTokenRef.current) return;
    handledRecoveryTokenRef.current = authRecoveryToken;
    if (failedImageSrc) {
      setFailedImageSrc(undefined);
      setImageRetryKey((key) => key + 1);
    }
    if (failedVideoCoverSrc) {
      setFailedVideoCoverSrc(undefined);
      setVideoCoverRetryKey((key) => key + 1);
    }
    if (playFailed) {
      setPlayFailed(false);
    }
  }, [authRecoveryToken, failedImageSrc, failedVideoCoverSrc, playFailed]);
  const hasMedia = hasVideo || hasImage;
  const text = message.text?.trim() ? message.text : `[${message.msgTypeName || '消息'}]`;
  const hideText = hasMedia && HIDDEN_CAPTIONS.has(message.text?.trim() ?? '');
  const activeQuote =
    resolvedQuote !== undefined ? resolvedQuote : resolveMessageQuote(message, []);
  const canReact = attitudesEnabled && Boolean(onToggleAttitude);
  const canAsk = askEnabled && Boolean(onSubmitAsk) && canAskMessage(message);
  const canReply = replyEnabled && Boolean(onReply) && canReplyMessage(message);
  const currentAttitudes = message.attitudes ?? [];
  const selectedNames = new Set(
    currentAttitudes
      .filter((item) => item?.name && item.selected)
      .map((item) => item.name as string),
  );
  const attitudes = attitudeChips(
    message.mid,
    currentAttitudes,
    canReact,
    pendingAttitudes,
    onToggleAttitude,
  );

  if (isSystem) {
    return (
      <article className="message system-message" data-mid={message.mid}>
        <div className="bubble">
          <MessageText text={text} />
        </div>
      </article>
    );
  }

  return (
    <article
      className={`message${isAdmin ? ' admin-message' : ''}${highlighted ? ' target-message' : ''}`}
      data-mid={message.mid}
    >
      <Avatar
        className="message-avatar"
        name={message.senderName}
        avatar={message.senderAvatar}
        senderId={message.senderId}
        profileUrl={`https://weibo.com/u/${message.senderId}`}
      />
      <div className="message-content">
        <div className="message-meta">
          {`${message.senderName?.trim() || '未知成员'} · ${timeFormatter.format(new Date(message.createdAt))}`}
        </div>
        <div
          className="message-body-row"
          onPointerMove={canAsk ? onPrepareAsk : undefined}
          onFocus={canAsk ? onPrepareAsk : undefined}
        >
          <div className="message-body">
            {messageBody(message, text, hideText, onOpenImage, authRecoveryToken, activeQuote)}
            {hasImage && (
              <button
                ref={previewRef}
                type="button"
                className={isSticker ? 'media-preview sticker-preview' : 'media-preview'}
                data-fit={stickerFit?.contained ? 'contain' : undefined}
                style={stickerFit ? { width: `${stickerFit.width}px` } : undefined}
                hidden={imageFailed}
                aria-label="查看原图"
                onClick={() =>
                  onOpenImage({
                    images: [
                      {
                        url: message.originalUrl || message.previewUrl,
                        previewUrl: message.previewUrl,
                        loopGif: isSticker,
                      },
                    ],
                    index: 0,
                  })
                }
              >
                <img
                  key={imageRetryKey}
                  src={imageSource}
                  alt=""
                  loading="lazy"
                  data-loaded={
                    isSticker
                      ? Boolean(imageSource && loadedStickerSource === imageSource)
                      : undefined
                  }
                  onLoad={
                    isSticker
                      ? (event) => {
                          if (imageSource) {
                            const next = fitStickerFrame(
                              event.currentTarget.naturalWidth,
                              event.currentTarget.naturalHeight,
                            );
                            if (next) setStickerFrame({ src: imageSource, ...next });
                            setLoadedStickerSource(imageSource);
                          }
                        }
                      : undefined
                  }
                  onError={() => {
                    if (imageSource) setFailedImageSrc(imageSource);
                  }}
                />
              </button>
            )}
            {hasVideo && !playing && (
              <button
                type="button"
                className="media-preview video-preview"
                data-fit={videoFit?.contained ? 'contain' : undefined}
                style={videoFit ? { width: `${videoFit.width}px` } : undefined}
                aria-label="播放视频"
                onClick={() => {
                  setPlayFailed(false);
                  setPlaying(true);
                }}
              >
                <img
                  key={videoCoverRetryKey}
                  src={message.previewUrl}
                  alt=""
                  loading="lazy"
                  hidden={videoCoverFailed}
                  data-loaded={videoCoverLoaded}
                  onLoad={(event) => {
                    const next = fitVideoFrame(
                      event.currentTarget.naturalWidth,
                      event.currentTarget.naturalHeight,
                    );
                    if (next) setVideoFrame({ src: message.previewUrl, fit: next });
                    setLoadedVideoCoverSrc(message.previewUrl);
                  }}
                  onError={() => setFailedVideoCoverSrc(message.previewUrl)}
                />
                <span aria-hidden="true">▶</span>
              </button>
            )}
            {hasVideo && playing && (
              <video
                className="message-video"
                style={{ width: `${VIDEO_PLAYER_WIDTH}px` }}
                src={message.videoUrl}
                controls
                autoPlay
                playsInline
                aria-label="群聊视频"
                onError={() => {
                  setPlaying(false);
                  setPlayFailed(true);
                }}
              />
            )}
            {hasVideo && playFailed && <div role="status">视频播放失败。</div>}
          </div>
          {(canReply || canAsk || canReact) && (
            <div className="message-actions">
              {canReply && onReply && (
                <button
                  type="button"
                  className="message-reply-trigger"
                  aria-label="引用回复"
                  title="引用回复"
                  onClick={() => onReply(message)}
                >
                  <span className="attitude-add-emoji" aria-hidden="true">
                    ↩️
                  </span>
                  回复
                </button>
              )}
              {canAsk && onSubmitAsk && (
                <MessageAskPopover
                  message={message}
                  disabled={askDisabled}
                  disabledReason={askDisabledReason}
                  onSubmit={onSubmitAsk}
                  onAuthExpired={() => onAuthExpired?.()}
                />
              )}
              {canReact && (
                <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
                  <PopoverTrigger
                    className="attitude-add-trigger"
                    aria-label="添加表态"
                    title="添加表态"
                  >
                    <span className="attitude-add-emoji" aria-hidden="true">
                      😊
                    </span>
                    表态
                  </PopoverTrigger>
                  <PopoverContent
                    className="attitude-picker-popover"
                    side="top"
                    align="end"
                    sideOffset={6}
                  >
                    <div className="attitude-picker-header">
                      <PopoverTitle className="attitude-picker-title">选择表态</PopoverTitle>
                      <PopoverClose className="attitude-picker-close" aria-label="关闭表态选择">
                        <XIcon aria-hidden="true" />
                      </PopoverClose>
                    </div>
                    <div className="attitude-picker-grid">
                      {pickerOpen &&
                        OFFICIAL_ATTITUDES.map((name) => {
                          const sticker = emojiSource(`[${name}]`);
                          const selected = selectedNames.has(name);
                          const pending = Boolean(pendingAttitudes?.has(`${message.mid}:${name}`));
                          return (
                            <button
                              key={name}
                              type="button"
                              className={`attitude-picker-item${selected ? ' selected' : ''}`}
                              title={name}
                              aria-label={selected ? `取消表态 ${name}` : `表态 ${name}`}
                              aria-pressed={selected}
                              disabled={pending}
                              onClick={() => {
                                onToggleAttitude?.(message.mid, name, !selected);
                                setPickerOpen(false);
                              }}
                            >
                              <AttitudeIcon name={name} sticker={sticker} />
                            </button>
                          );
                        })}
                    </div>
                  </PopoverContent>
                </Popover>
              )}
            </div>
          )}
        </div>
        {attitudes.length > 0 && <div className="message-attitudes">{attitudes}</div>}
      </div>
    </article>
  );
}

export default memo(MessageItem);
