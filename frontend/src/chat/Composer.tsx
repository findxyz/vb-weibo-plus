import { memo, useCallback, useRef, useState } from 'react';
import { useAfterCommit, useRevokeObjectUrl } from '../shared/runtime';
import EmojiPanel from './EmojiPanel';
import { HttpError, sendImage, sendText, sendVideo } from './api';
import { composeQuotedContent, type ReplyTarget } from './message-reply';

const HINT_DEFAULT = '按下 Enter 发送内容 / Shift+Enter 换行';
const HINT_SENDING = '发送中…';
const HINT_CONFLICT = '消息已发出，但本地同步失败，稍后会自动补全。';
const HINT_FAILED = '消息发送失败，请稍后重试。';
const HINT_IMAGE_FAILED = '图片发送失败，请稍后重试。';
const HINT_VIDEO_FAILED = '视频发送失败，请稍后重试。';
const MAX_IMAGE_SIZE = 20 * 1024 * 1024;
const MAX_VIDEO_SIZE = 100 * 1024 * 1024;

type Hint = { text: string; level: 'default' | 'sending' | 'error' };
type Attachment = { kind: 'image' | 'video'; file: File; url: string };

function Composer({
  gid,
  replyTarget = null,
  onCancelReply,
  onSent,
  onAuthExpired,
  onOpenHistory,
  onOpenAnalysis,
}: {
  gid: number | null;
  replyTarget?: ReplyTarget | null;
  onCancelReply?: () => void;
  onSent: (gid: number) => void;
  onAuthExpired: () => void;
  onOpenHistory?: () => void;
  onOpenAnalysis?: () => void;
}) {
  const [text, setText] = useState('');
  const [hint, setHint] = useState<Hint>({ text: HINT_DEFAULT, level: 'default' });
  const [sending, setSending] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [attachment, setAttachment] = useState<Attachment | null>(null);
  const [prevReplyTarget, setPrevReplyTarget] = useState<ReplyTarget | null>(replyTarget);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const videoInputRef = useRef<HTMLInputElement>(null);
  const attachmentRef = useRef<HTMLDivElement>(null);
  const caretRef = useRef<number | null>(null);
  const disabled = gid == null || sending;
  const isEmojiOpen = emojiOpen && gid != null;

  if (replyTarget !== prevReplyTarget) {
    setPrevReplyTarget(replyTarget);
    if (replyTarget) {
      setAttachment(null);
      if (hint.level !== 'sending') {
        setHint({ text: HINT_DEFAULT, level: 'default' });
      }
    }
  }

  useRevokeObjectUrl(attachment?.url);

  useAfterCommit(replyTarget, () => {
    if (!replyTarget) return;
    if (imageInputRef.current) imageInputRef.current.value = '';
    if (videoInputRef.current) videoInputRef.current.value = '';
    inputRef.current?.focus();
  });

  useAfterCommit(text, () => {
    const caret = caretRef.current;
    if (caret == null || !inputRef.current) return;
    caretRef.current = null;
    inputRef.current.focus();
    inputRef.current.setSelectionRange(caret, caret);
  });

  const handleCloseEmoji = useCallback(() => setEmojiOpen(false), []);

  function defaultHint() {
    setHint({ text: HINT_DEFAULT, level: 'default' });
  }

  function changeText(value: string) {
    setText(value);
    if (!sending && hint.level !== 'default') defaultHint();
  }

  function resetInputs() {
    if (imageInputRef.current) imageInputRef.current.value = '';
    if (videoInputRef.current) videoInputRef.current.value = '';
  }

  function accept(kind: 'image' | 'video', file: File | null) {
    if (!file) return;
    const isImage = kind === 'image';
    const validType = isImage ? file.type.startsWith('image/') : file.type === 'video/mp4';
    if (!validType) {
      setHint({ text: isImage ? '仅支持图片文件。' : '仅支持 MP4 视频文件。', level: 'error' });
      return;
    }
    const maxSize = isImage ? MAX_IMAGE_SIZE : MAX_VIDEO_SIZE;
    if (file.size > maxSize) {
      setHint({ text: isImage ? '图片不能超过 20MB。' : '视频不能超过 100MB。', level: 'error' });
      return;
    }
    setEmojiOpen(false);
    if (replyTarget) onCancelReply?.();
    setAttachment({ kind, file, url: URL.createObjectURL(file) });
    setHint({ text: isImage ? '按下 Enter 发送图片' : '按下 Enter 发送视频', level: 'default' });
  }

  function clearAttachment() {
    setAttachment(null);
    resetInputs();
    defaultHint();
  }

  const focusAttachment = useCallback((node: HTMLDivElement | null) => {
    attachmentRef.current = node;
    node?.focus();
  }, []);

  async function sendAttachment() {
    if (gid == null || sending || !attachment) return;
    const { kind, file } = attachment;
    setSending(true);
    setHint({ text: HINT_SENDING, level: 'sending' });
    try {
      await (kind === 'image' ? sendImage(gid, file) : sendVideo(gid, file));
      setAttachment(null);
      resetInputs();
      defaultHint();
      onSent(gid);
    } catch (error) {
      if (error instanceof HttpError && error.status === 401) {
        onAuthExpired();
        setHint({ text: '登录已失效，请重新扫码登录。', level: 'error' });
      } else if (error instanceof HttpError && error.status === 409) {
        setAttachment(null);
        resetInputs();
        setHint({ text: HINT_CONFLICT, level: 'error' });
        onSent(gid);
      } else {
        setHint({
          text:
            error instanceof Error && error.message
              ? error.message
              : kind === 'image'
                ? HINT_IMAGE_FAILED
                : HINT_VIDEO_FAILED,
          level: 'error',
        });
      }
    } finally {
      setSending(false);
    }
  }

  function handlePaste(event: React.ClipboardEvent) {
    if (disabled) return;
    const items = event.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.kind !== 'file') continue;
      if (item.type.startsWith('image/')) {
        event.preventDefault();
        accept('image', item.getAsFile());
        return;
      }
      if (item.type === 'video/mp4') {
        event.preventDefault();
        accept('video', item.getAsFile());
        return;
      }
    }
  }

  const insert = useCallback(
    (phrase: string) => {
      if (disabled) return;
      const input = inputRef.current;
      setText((current) => {
        const start = input?.selectionStart ?? current.length;
        const end = input?.selectionEnd ?? start;
        caretRef.current = start + phrase.length;
        return current.slice(0, start) + phrase + current.slice(end);
      });
      setHint((current) =>
        current.level !== 'default' ? { text: HINT_DEFAULT, level: 'default' } : current,
      );
    },
    [disabled],
  );

  async function send() {
    if (gid == null || sending) return;
    if (attachment) {
      await sendAttachment();
      return;
    }
    const content = text.trim();
    if (!content) return;
    const payload = replyTarget ? composeQuotedContent(replyTarget, content) : content;
    setSending(true);
    setHint({ text: HINT_SENDING, level: 'sending' });
    try {
      await sendText(gid, payload);
      setText('');
      onCancelReply?.();
      defaultHint();
      onSent(gid);
    } catch (error) {
      if (error instanceof HttpError && error.status === 401) onAuthExpired();
      const message = error instanceof Error ? error.message : '';
      const hintText =
        error instanceof HttpError && error.status === 409
          ? message || HINT_CONFLICT
          : message || HINT_FAILED;
      setHint({ text: hintText, level: 'error' });
    } finally {
      setSending(false);
    }
  }

  const hintClass =
    hint.level === 'sending' ? ' is-sending' : hint.level === 'error' ? ' is-error' : '';

  return (
    <div className="composer" aria-label="消息编辑器">
      <div className="composer-tools">
        <button
          ref={triggerRef}
          type="button"
          className={isEmojiOpen ? 'active' : undefined}
          aria-expanded={isEmojiOpen}
          disabled={disabled || Boolean(attachment)}
          onClick={() => setEmojiOpen((open) => !open)}
        >
          😊 表情
        </button>
        <button type="button" disabled={disabled} onClick={() => imageInputRef.current?.click()}>
          <span className="composer-tool-emoji" aria-hidden="true">
            🖼️
          </span>
          图片
        </button>
        <input
          ref={imageInputRef}
          type="file"
          accept="image/*"
          hidden
          onChange={(event) => {
            accept('image', event.target.files?.[0] ?? null);
            event.target.value = '';
          }}
        />
        <button type="button" disabled={disabled} onClick={() => videoInputRef.current?.click()}>
          <span className="composer-tool-emoji" aria-hidden="true">
            🎬
          </span>
          视频
        </button>
        <input
          ref={videoInputRef}
          type="file"
          accept="video/mp4"
          hidden
          onChange={(event) => {
            accept('video', event.target.files?.[0] ?? null);
            event.target.value = '';
          }}
        />
        <button type="button" className="history-open" disabled={disabled} onClick={onOpenHistory}>
          📜 聊天记录
        </button>
        <button type="button" disabled={disabled} onClick={onOpenAnalysis}>
          🤖 群聊分析
        </button>
      </div>
      <EmojiPanel
        open={isEmojiOpen}
        triggerRef={triggerRef}
        onInsert={insert}
        onClose={handleCloseEmoji}
      />
      {replyTarget && !attachment && (
        <div className="composer-reply" role="region" aria-label="引用回复目标">
          <span className="composer-reply-label">
            ↩️ 回复 @{replyTarget.senderName}：{replyTarget.preview}
          </span>
          <button
            type="button"
            className="composer-reply-cancel"
            aria-label="取消引用回复"
            title="取消引用回复"
            disabled={sending}
            onClick={() => {
              onCancelReply?.();
              inputRef.current?.focus();
            }}
          >
            ✕
          </button>
        </div>
      )}
      {attachment && (
        <div
          ref={focusAttachment}
          className="composer-attachment"
          tabIndex={0}
          onPaste={handlePaste}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.ctrlKey && !event.shiftKey && !event.metaKey) {
              event.preventDefault();
              void sendAttachment();
            }
          }}
        >
          {attachment.kind === 'image' ? (
            <img className="composer-attachment-preview" src={attachment.url} alt="" />
          ) : (
            <video className="composer-attachment-preview-video" src={attachment.url} muted />
          )}
          <button
            type="button"
            className="composer-attachment-remove"
            aria-label="删除附件"
            disabled={sending}
            onClick={clearAttachment}
          >
            ✕
          </button>
        </div>
      )}
      {!attachment && (
        <textarea
          ref={inputRef}
          aria-label="输入消息"
          placeholder="输入消息后按 Enter 发送"
          autoComplete="off"
          value={text}
          disabled={gid == null}
          readOnly={sending}
          onChange={(event) => changeText(event.target.value)}
          onPaste={sending ? undefined : handlePaste}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && replyTarget && !sending) {
              event.preventDefault();
              onCancelReply?.();
              return;
            }
            if (event.key === 'Enter' && !event.ctrlKey && !event.shiftKey && !event.metaKey) {
              event.preventDefault();
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              void send();
            }
          }}
        />
      )}
      <span className={`composer-hint${hintClass}`} aria-hidden="true">
        {hint.text}
      </span>
    </div>
  );
}

export default memo(Composer);
