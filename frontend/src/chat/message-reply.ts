import type { ChatMessage } from './api';
import { getMessageWeiboCard } from './message-ask';

export type ReplyTarget = {
  mid: number;
  senderName: string;
  preview: string;
};

const SYSTEM_SENDER = '粉丝群';
const HIDDEN_CAPTIONS = new Set(['分享图片', '分享视频', '[动画表情]']);
const QUOTE_DIVIDER = '\n- - - - - - - - - - - - - - -\n';
const MAX_QUOTE_LENGTH = 120;

function stripHtml(text: string | null | undefined) {
  return (text ?? '').replace(/<[^>]+>/g, '').trim();
}

function extractLatestText(raw: string) {
  const dividerIndex = raw.lastIndexOf(QUOTE_DIVIDER);
  if (dividerIndex >= 0) {
    const trailing = raw.slice(dividerIndex + QUOTE_DIVIDER.length).trim();
    if (trailing) return trailing;
  }
  return raw.trim();
}

function truncateSnippet(value: string) {
  const normalized = value.replace(/\s+/g, ' ').trim();
  const chars = Array.from(normalized);
  if (chars.length <= MAX_QUOTE_LENGTH) return normalized;
  return `${chars.slice(0, MAX_QUOTE_LENGTH).join('')}…`;
}

export function canReplyMessage(message: ChatMessage): boolean {
  return message.senderName?.trim() !== SYSTEM_SENDER;
}

export function buildReplyTarget(message: ChatMessage): ReplyTarget {
  const senderName = message.senderName?.trim() || '未知成员';
  let preview = '';
  if (message.fileUrl) {
    const name = message.text?.trim() ?? '';
    preview = truncateSnippet(name ? `[文件] ${name}` : '[文件]');
  } else {
    const card = getMessageWeiboCard(message);
    if (card?.status) {
      const summary = stripHtml(card.status.text);
      preview = truncateSnippet(summary ? `[微博] ${summary}` : '[微博]');
    } else {
      const hasVideo = Boolean(message.videoUrl) && Boolean(message.previewUrl);
      const hasImage = Boolean(message.previewUrl) && !hasVideo;
      const isSticker = message.mediaType === 15;
      const rawText = message.text?.trim() ?? '';
      const hideText = (hasVideo || hasImage) && HIDDEN_CAPTIONS.has(rawText);
      if (!hideText && rawText) {
        preview = truncateSnippet(extractLatestText(rawText));
      } else if (hasVideo) {
        preview = '[视频]';
      } else if (hasImage) {
        preview = isSticker ? '[动画表情]' : '[图片]';
      } else {
        preview = `[${message.msgTypeName || '消息'}]`;
      }
    }
  }
  return {
    mid: message.mid,
    senderName,
    preview: preview || '[消息]',
  };
}

export function composeQuotedContent(target: ReplyTarget, replyText: string): string {
  return `「@${target.senderName}:${target.preview}」${QUOTE_DIVIDER}${replyText}`;
}
