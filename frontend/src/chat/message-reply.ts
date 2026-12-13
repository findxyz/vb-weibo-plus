import type { ChatMessage } from './api';
import { getMessageWeiboCard } from './message-ask';

export type ReplyTarget = {
  mid: number;
  senderName: string;
  preview: string;
};

const SYSTEM_SENDER = '粉丝群';
const NON_REPLYABLE_MEDIA_TYPES = new Set([1, 4, 5, 10, 13, 15]);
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

function resolveReplyPreview(message: ChatMessage): string | null {
  if (message.senderName?.trim() === SYSTEM_SENDER) return null;
  if (message.fileUrl || message.videoUrl || message.previewUrl) return null;
  if (NON_REPLYABLE_MEDIA_TYPES.has(message.mediaType)) return null;

  const card = getMessageWeiboCard(message);
  if (card?.status) {
    const summary = stripHtml(card.status.text);
    return summary ? truncateSnippet(`[微博] ${summary}`) : null;
  }

  const rawText = message.text?.trim() ?? '';
  if (!rawText) return null;
  const snippet = truncateSnippet(extractLatestText(rawText));
  return snippet || null;
}

export function canReplyMessage(message: ChatMessage): boolean {
  return resolveReplyPreview(message) !== null;
}

export function buildReplyTarget(message: ChatMessage): ReplyTarget | null {
  const preview = resolveReplyPreview(message);
  if (!preview) return null;
  return {
    mid: message.mid,
    senderName: message.senderName?.trim() || '未知成员',
    preview,
  };
}

export function composeQuotedContent(target: ReplyTarget, replyText: string): string {
  return `「@${target.senderName}:${target.preview}」${QUOTE_DIVIDER}${replyText}`;
}
