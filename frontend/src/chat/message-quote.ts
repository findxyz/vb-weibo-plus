import type { ChatMessage } from './api';

const QUOTE_SEPARATOR_RE = /」\r?\n- - - - - - - - - - - - - - -\r?\n/g;
const SENDER_PREFIX_RE = /^@([^:：\r\n]{1,80})[:：]/;
const MAX_QUOTE_DEPTH = 10;
const MEDIA_PLACEHOLDERS = new Set(['图片', '文件', '视频', '链接', '微博', '表情', '动画表情']);

export type ParsedQuote = {
  sender: string | null;
  text: string;
  quotedContent: string;
  nested: ParsedQuote | null;
};

export type ResolvedQuoteNode = {
  sender: string | null;
  senderAvatar?: string;
  isAdmin?: boolean;
  text: string;
  isPlaceholder: boolean;
  nested: ResolvedQuoteNode | null;
};

export type ResolvedMessageQuote = {
  body: string;
  quote: ResolvedQuoteNode;
};

function findLastQuoteSeparator(content: string): { index: number; length: number } | null {
  QUOTE_SEPARATOR_RE.lastIndex = 0;
  let last: { index: number; length: number } | null = null;
  let match = QUOTE_SEPARATOR_RE.exec(content);
  while (match !== null) {
    last = { index: match.index, length: match[0].length };
    match = QUOTE_SEPARATOR_RE.exec(content);
  }
  return last;
}

function isMediaPlaceholderQuote(content: string): boolean {
  return MEDIA_PLACEHOLDERS.has(content.trim());
}

export function parseQuoteContent(content: string, depth = 0): ParsedQuote | null {
  if (!content.startsWith('「') || depth >= MAX_QUOTE_DEPTH) return null;
  const separator = findLastQuoteSeparator(content);
  if (!separator || separator.index <= 1) return null;

  const quotedRaw = content.slice(1, separator.index);
  const reply = content.slice(separator.index + separator.length);

  let sender: string | null = null;
  let remaining = quotedRaw;
  const senderMatch = SENDER_PREFIX_RE.exec(quotedRaw);
  if (senderMatch) {
    sender = senderMatch[1].trim() || null;
    remaining = quotedRaw.slice(senderMatch[0].length);
  }

  let nested: ParsedQuote | null = null;
  if (remaining.startsWith('「')) {
    nested = parseQuoteContent(remaining, depth + 1);
    if (!nested && remaining) {
      nested = { sender: null, text: remaining, quotedContent: '', nested: null };
    }
  } else if (remaining) {
    nested = { sender: null, text: remaining, quotedContent: '', nested: null };
  }

  return {
    sender,
    text: reply,
    quotedContent: remaining,
    nested,
  };
}

function normalizeMatchText(value: string): string {
  return value.replace(/\r\n/g, '\n').trim();
}

function quoteTextMatches(quotedContent: string, candidateText: string): boolean {
  const needle = normalizeMatchText(quotedContent);
  const haystack = normalizeMatchText(candidateText);
  if (!needle || !haystack) return false;
  if (needle.endsWith('…')) {
    const prefix = needle.slice(0, -1).trimEnd();
    return prefix.length > 0 && haystack.startsWith(prefix);
  }
  if (needle.endsWith('...')) {
    const prefix = needle.slice(0, -3).trimEnd();
    return prefix.length > 0 && haystack.startsWith(prefix);
  }
  return haystack === needle;
}

function candidateMatchesQuotedContent(candidate: ChatMessage, quotedContent: string): boolean {
  const raw = candidate.text ?? '';
  if (!raw) return false;
  if (quoteTextMatches(quotedContent, raw)) return true;
  const parsed = parseQuoteContent(raw);
  if (parsed && quoteTextMatches(quotedContent, parsed.text)) return true;
  return false;
}

function strictlyBefore(
  candidate: { createdAt: number; mid: number },
  boundary: { createdAt: number; mid: number },
): boolean {
  if (candidate.mid === boundary.mid) return false;
  if (candidate.createdAt !== boundary.createdAt) {
    return candidate.createdAt < boundary.createdAt;
  }
  return candidate.mid < boundary.mid;
}

function findSourceMessageInList(
  messages: readonly ChatMessage[],
  boundary: { createdAt: number; mid: number },
  sender: string | null,
  quotedContent: string,
): ChatMessage | null {
  if (!quotedContent.trim() || isMediaPlaceholderQuote(quotedContent)) return null;
  const expectedSender = sender?.trim() || null;
  let fallbackMatch: ChatMessage | null = null;
  let fallbackCount = 0;

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const candidate = messages[index];
    if (!strictlyBefore(candidate, boundary)) continue;
    if (!candidateMatchesQuotedContent(candidate, quotedContent)) continue;

    if (expectedSender) {
      if ((candidate.senderName ?? '').trim() === expectedSender) {
        return candidate;
      }
      continue;
    }

    fallbackMatch = candidate;
    fallbackCount += 1;
    if (fallbackCount >= 2) return null;
  }

  return fallbackMatch;
}

function findSenderProfileInList(
  messages: readonly ChatMessage[],
  sender: string | null,
): { senderId?: number; senderAvatar?: string } {
  const expected = sender?.trim();
  if (!expected) return {};
  let senderId: number | undefined;
  let senderAvatar: string | undefined;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const candidate = messages[index];
    if ((candidate.senderName ?? '').trim() !== expected) continue;
    if (senderId === undefined && candidate.senderId) {
      senderId = candidate.senderId;
    }
    const avatar = candidate.senderAvatar?.trim();
    if (!senderAvatar && avatar) {
      senderAvatar = avatar;
    }
    if (senderId !== undefined && senderAvatar) break;
  }
  return { senderId, senderAvatar };
}

function resolveQuoteNode(
  node: ParsedQuote,
  boundary: { createdAt: number; mid: number },
  messages: readonly ChatMessage[],
  depth: number,
  visitedMids: Set<number>,
  adminIds?: ReadonlySet<number>,
): ResolvedQuoteNode | null {
  if (!node.nested || depth >= MAX_QUOTE_DEPTH) return null;

  const targetContent = node.quotedContent.trim();
  const displayText = node.nested.text;
  const lookupText = node.nested.nested && displayText.trim() ? displayText.trim() : targetContent;
  const placeholder = isMediaPlaceholderQuote(targetContent) || isMediaPlaceholderQuote(lookupText);
  let source = placeholder
    ? null
    : findSourceMessageInList(messages, boundary, node.sender, node.quotedContent);
  if (!source && !placeholder && lookupText !== targetContent) {
    source = findSourceMessageInList(messages, boundary, node.sender, lookupText);
  }

  const nextBoundary = source ? { createdAt: source.createdAt, mid: source.mid } : boundary;
  const effectiveSender = node.sender || source?.senderName?.trim() || null;
  const fallbackProfile =
    source?.senderId && source?.senderAvatar?.trim()
      ? {}
      : findSenderProfileInList(messages, effectiveSender);
  const senderId = source?.senderId || fallbackProfile.senderId;
  const senderAvatar = source?.senderAvatar?.trim() || fallbackProfile.senderAvatar;
  const isAdmin = Boolean(senderId !== undefined && adminIds?.has(senderId));

  let child: ResolvedQuoteNode | null = null;
  if (node.nested.nested) {
    child = resolveQuoteNode(node.nested, nextBoundary, messages, depth + 1, visitedMids, adminIds);
  } else if (source && !visitedMids.has(source.mid)) {
    const sourceParsed = parseQuoteContent(source.text ?? '');
    if (sourceParsed?.nested) {
      const nextVisited = new Set(visitedMids);
      nextVisited.add(source.mid);
      child = resolveQuoteNode(
        sourceParsed,
        { createdAt: source.createdAt, mid: source.mid },
        messages,
        depth + 1,
        nextVisited,
        adminIds,
      );
    }
  }

  return {
    sender: effectiveSender,
    senderAvatar,
    isAdmin,
    text: displayText,
    isPlaceholder: !child && isMediaPlaceholderQuote(displayText),
    nested: child,
  };
}

export function resolveMessageQuote(
  message: ChatMessage,
  messages: readonly ChatMessage[],
  adminIds?: ReadonlySet<number>,
): ResolvedMessageQuote | null {
  const raw = message.text ?? '';
  if (!raw.startsWith('「')) return null;
  const parsed = parseQuoteContent(raw);
  if (!parsed?.nested) return null;

  const quote = resolveQuoteNode(
    parsed,
    { createdAt: message.createdAt, mid: message.mid },
    messages,
    0,
    new Set([message.mid]),
    adminIds,
  );
  if (!quote) return null;

  return {
    body: parsed.text,
    quote,
  };
}
