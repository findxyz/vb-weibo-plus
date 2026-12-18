import { useQueryClient } from '@tanstack/react-query';
import {
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from '@ui-sdk/react/popover';
import { XIcon } from 'lucide-react';
import { memo, useRef, useState } from 'react';
import { useAbortController } from '../shared/runtime';
import type { ChatMessage } from './api';
import { buildMessageAskQuestion, DEFAULT_ASK_PROMPT, getMessageWeiboCard } from './message-ask';

type Props = {
  message: ChatMessage;
  disabled?: boolean;
  disabledReason?: string;
  onSubmit: (question: string) => void;
  onAuthExpired: () => void;
};

function ActiveMessageAskPopover({
  message,
  disabled,
  disabledReason,
  onSubmit,
  onAuthExpired,
  onClose,
}: Props & { disabled: boolean; disabledReason: string; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [prompt, setPrompt] = useState(DEFAULT_ASK_PROMPT);
  const [submitting, setSubmitting] = useState(false);
  const [errorText, setErrorText] = useState('');
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const task = useAbortController();

  async function handleSubmit() {
    if (disabled || submitting) return;
    const trimmed = prompt.trim();
    if (!trimmed) return;
    const controller = task.start();
    setSubmitting(true);
    setErrorText('');
    try {
      const question = await buildMessageAskQuestion(
        message,
        trimmed,
        queryClient,
        controller.signal,
        onAuthExpired,
      );
      if (controller.signal.aborted) return;
      onSubmit(question);
      onClose();
    } catch (error) {
      if (controller.signal.aborted) return;
      setErrorText(error instanceof Error && error.message ? error.message : '准备提问内容失败。');
    } finally {
      task.clearIf(controller);
      if (!controller.signal.aborted) {
        setSubmitting(false);
      }
    }
  }

  const weiboCard = getMessageWeiboCard(message);
  const weiboNote = weiboCard?.status?.retweeted_status
    ? '将自动附带微博及转发原文'
    : weiboCard?.status
      ? '将自动附带完整微博原文'
      : '';
  const canSubmit = Boolean(prompt.trim() && !disabled && !submitting);

  return (
    <Popover
      open
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          task.abort();
          onClose();
        }
      }}
    >
      <PopoverTrigger
        className="message-ask-trigger"
        aria-label={
          disabled && disabledReason ? `向成步堂提问（${disabledReason}）` : '向成步堂提问'
        }
        title={disabled && disabledReason ? disabledReason : '向成步堂提问'}
        disabled={disabled}
      >
        <span className="attitude-add-emoji" aria-hidden="true">
          ❓
        </span>
        提问
      </PopoverTrigger>
      <PopoverContent
        className="message-ask-popover"
        side="top"
        align="start"
        sideOffset={6}
        initialFocus={() => inputRef.current}
      >
        <div className="message-ask-header">
          <PopoverTitle className="message-ask-title">⚖️ 向成步堂提问</PopoverTitle>
          <PopoverClose className="message-ask-close" aria-label="关闭提问窗口">
            <XIcon aria-hidden="true" />
          </PopoverClose>
        </div>
        <form
          className="message-ask-body"
          autoComplete="off"
          onSubmit={(event) => {
            event.preventDefault();
            void handleSubmit();
          }}
        >
          <textarea
            ref={inputRef}
            className="message-ask-input"
            rows={3}
            autoComplete="off"
            aria-label="提问内容"
            value={prompt}
            placeholder="输入想问成步堂的问题"
            disabled={submitting}
            onChange={(event) => setPrompt(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void handleSubmit();
              }
            }}
          />
          {weiboNote && <p className="message-ask-note">{weiboNote}</p>}
          {errorText && (
            <p className="message-ask-error" role="alert">
              {errorText}
            </p>
          )}
          <div className="message-ask-footer">
            <span className="message-ask-hint">Enter 发送</span>
            <div className="message-ask-buttons">
              <PopoverClose className="message-ask-cancel">
                <span className="message-ask-btn-emoji" aria-hidden="true">
                  ↩️
                </span>
                取消
              </PopoverClose>
              <button type="submit" className="message-ask-submit" disabled={!canSubmit}>
                <span className="message-ask-btn-emoji" aria-hidden="true">
                  {submitting ? '⏳' : '🚀'}
                </span>
                {submitting ? '拉取中…' : '发送'}
              </button>
            </div>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}

function MessageAskPopover({
  message,
  disabled = false,
  disabledReason = '',
  onSubmit,
  onAuthExpired,
}: Props) {
  const [open, setOpen] = useState(false);
  const effectiveOpen = open && !disabled;

  if (!effectiveOpen) {
    return (
      <button
        type="button"
        className="message-ask-trigger"
        aria-label={
          disabled && disabledReason ? `向成步堂提问（${disabledReason}）` : '向成步堂提问'
        }
        title={disabled && disabledReason ? disabledReason : '向成步堂提问'}
        disabled={disabled}
        onClick={() => {
          if (!disabled) setOpen(true);
        }}
      >
        <span className="attitude-add-emoji" aria-hidden="true">
          ❓
        </span>
        提问
      </button>
    );
  }

  return (
    <ActiveMessageAskPopover
      message={message}
      disabled={disabled}
      disabledReason={disabledReason}
      onSubmit={onSubmit}
      onAuthExpired={onAuthExpired}
      onClose={() => setOpen(false)}
    />
  );
}

export default memo(MessageAskPopover);
