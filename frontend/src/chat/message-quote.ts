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

type MessageMeta = {
  rawNormalized: string;
  replyNormalized: string;
  parsed: ParsedQuote | null;
  trimmedSender: string;
};

type SenderProfile = {
  senderId?: number;
  senderAvatar?: string;
};

type QuoteSearchIndex = {
  byExactSenderText: Map<string, ChatMessage[]>;
  byExactText: Map<string, ChatMessage[]>;
  bySender: Map<string, ChatMessage[]>;
  senderProfiles: Map<string, SenderProfile>;
};

const messageMetaCache = new WeakMap<ChatMessage, MessageMeta>();
const listIndexCache = new WeakMap<readonly ChatMessage[], QuoteSearchIndex>();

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
  return value.includes('\r') ? value.replace(/\r\n/g, '\n').trim() : value.trim();
}

function getMessageMeta(message: ChatMessage): MessageMeta {
  const cached = messageMetaCache.get(message);
  if (cached) return cached;
  const raw = message.text ?? '';
  const rawNormalized = raw ? normalizeMatchText(raw) : '';
  const parsed = raw.startsWith('「') ? parseQuoteContent(raw) : null;
  const replyNormalized = parsed ? normalizeMatchText(parsed.text) : '';
  const meta: MessageMeta = {
    rawNormalized,
    replyNormalized,
    parsed,
    trimmedSender: (message.senderName ?? '').trim(),
  };
  messageMetaCache.set(message, meta);
  return meta;
}

function pushBucket(map: Map<string, ChatMessage[]>, key: string, message: ChatMessage) {
  const list = map.get(key);
  if (list) list.push(message);
  else map.set(key, [message]);
}

function getOrBuildIndex(messages: readonly ChatMessage[]): QuoteSearchIndex {
  const cached = listIndexCache.get(messages);
  if (cached) return cached;

  const byExactSenderText = new Map<string, ChatMessage[]>();
  const byExactText = new Map<string, ChatMessage[]>();
  const bySender = new Map<string, ChatMessage[]>();
  const senderProfiles = new Map<string, SenderProfile>();

  for (let i = 0; i < messages.length; i += 1) {
    const message = messages[i];
    const meta = getMessageMeta(message);
    const sender = meta.trimmedSender;

    if (sender) {
      pushBucket(bySender, sender, message);
      let profile = senderProfiles.get(sender);
      if (!profile) {
        profile = {};
        senderProfiles.set(sender, profile);
      }
      if (message.senderId) profile.senderId = message.senderId;
      const avatar = message.senderAvatar?.trim();
      if (avatar) profile.senderAvatar = avatar;
    }

    if (meta.rawNormalized) {
      pushBucket(byExactText, meta.rawNormalized, message);
      if (sender) pushBucket(byExactSenderText, `${sender}\0${meta.rawNormalized}`, message);
    }
    if (meta.replyNormalized && meta.replyNormalized !== meta.rawNormalized) {
      pushBucket(byExactText, meta.replyNormalized, message);
      if (sender) pushBucket(byExactSenderText, `${sender}\0${meta.replyNormalized}`, message);
    }
  }

  const index: QuoteSearchIndex = {
    byExactSenderText,
    byExactText,
    bySender,
    senderProfiles,
  };
  listIndexCache.set(messages, index);
  return index;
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

function parseMatchNeedle(quotedContent: string): { text: string; isPrefix: boolean } | null {
  const needle = normalizeMatchText(quotedContent);
  if (!needle) return null;
  if (needle.endsWith('…')) {
    const prefix = needle.slice(0, -1).trimEnd();
    return prefix ? { text: prefix, isPrefix: true } : null;
  }
  if (needle.endsWith('...')) {
    const prefix = needle.slice(0, -3).trimEnd();
    return prefix ? { text: prefix, isPrefix: true } : null;
  }
  return { text: needle, isPrefix: false };
}

function candidateMatchesPrefix(candidate: ChatMessage, prefix: string): boolean {
  const meta = getMessageMeta(candidate);
  if (meta.rawNormalized.startsWith(prefix)) return true;
  if (meta.replyNormalized?.startsWith(prefix)) return true;
  return false;
}

function findLatestBefore(
  bucket: readonly ChatMessage[] | undefined,
  boundary: { createdAt: number; mid: number },
): ChatMessage | null {
  if (!bucket || bucket.length === 0) return null;
  for (let i = bucket.length - 1; i >= 0; i -= 1) {
    if (strictlyBefore(bucket[i], boundary)) return bucket[i];
  }
  return null;
}

function findUniqueBefore(
  bucket: readonly ChatMessage[] | undefined,
  boundary: { createdAt: number; mid: number },
): ChatMessage | null {
  if (!bucket || bucket.length === 0) return null;
  let match: ChatMessage | null = null;
  for (let i = bucket.length - 1; i >= 0; i -= 1) {
    if (!strictlyBefore(bucket[i], boundary)) continue;
    if (match) return null;
    match = bucket[i];
  }
  return match;
}

function findSourceMessage(
  messages: readonly ChatMessage[],
  index: QuoteSearchIndex,
  boundary: { createdAt: number; mid: number },
  sender: string | null,
  quotedContent: string,
): ChatMessage | null {
  if (!quotedContent.trim() || isMediaPlaceholderQuote(quotedContent)) return null;
  const parsedNeedle = parseMatchNeedle(quotedContent);
  if (!parsedNeedle) return null;

  const expectedSender = sender?.trim() || null;

  if (!parsedNeedle.isPrefix) {
    if (expectedSender) {
      return findLatestBefore(
        index.byExactSenderText.get(`${expectedSender}\0${parsedNeedle.text}`),
        boundary,
      );
    }
    return findUniqueBefore(index.byExactText.get(parsedNeedle.text), boundary);
  }

  if (expectedSender) {
    const senderList = index.bySender.get(expectedSender);
    if (!senderList) return null;
    for (let i = senderList.length - 1; i >= 0; i -= 1) {
      const candidate = senderList[i];
      if (!strictlyBefore(candidate, boundary)) continue;
      if (candidateMatchesPrefix(candidate, parsedNeedle.text)) return candidate;
    }
    return null;
  }

  let fallbackMatch: ChatMessage | null = null;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const candidate = messages[i];
    if (!strictlyBefore(candidate, boundary)) continue;
    if (!candidateMatchesPrefix(candidate, parsedNeedle.text)) continue;
    if (fallbackMatch) return null;
    fallbackMatch = candidate;
  }
  return fallbackMatch;
}

function resolveQuoteNode(
  node: ParsedQuote,
  boundary: { createdAt: number; mid: number },
  messages: readonly ChatMessage[],
  index: QuoteSearchIndex,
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
    : findSourceMessage(messages, index, boundary, node.sender, node.quotedContent);
  if (!source && !placeholder && lookupText !== targetContent) {
    source = findSourceMessage(messages, index, boundary, node.sender, lookupText);
  }

  const nextBoundary = source ? { createdAt: source.createdAt, mid: source.mid } : boundary;
  const effectiveSender = node.sender || source?.senderName?.trim() || null;
  const fallbackProfile =
    source?.senderId && source?.senderAvatar?.trim()
      ? undefined
      : effectiveSender
        ? index.senderProfiles.get(effectiveSender)
        : undefined;
  const senderId = source?.senderId || fallbackProfile?.senderId;
  const senderAvatar = source?.senderAvatar?.trim() || fallbackProfile?.senderAvatar;
  const isAdmin = Boolean(senderId !== undefined && adminIds?.has(senderId));

  let child: ResolvedQuoteNode | null = null;
  if (node.nested.nested) {
    child = resolveQuoteNode(
      node.nested,
      nextBoundary,
      messages,
      index,
      depth + 1,
      visitedMids,
      adminIds,
    );
  } else if (source && !visitedMids.has(source.mid)) {
    const sourceParsed = getMessageMeta(source).parsed;
    if (sourceParsed?.nested) {
      const nextVisited = new Set(visitedMids);
      nextVisited.add(source.mid);
      child = resolveQuoteNode(
        sourceParsed,
        { createdAt: source.createdAt, mid: source.mid },
        messages,
        index,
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
  const parsed = getMessageMeta(message).parsed;
  if (!parsed?.nested) return null;

  const index = getOrBuildIndex(messages);
  const quote = resolveQuoteNode(
    parsed,
    { createdAt: message.createdAt, mid: message.mid },
    messages,
    index,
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

export function resolveVisibleQuotes(
  visibleMessages: readonly ChatMessage[],
  messages: readonly ChatMessage[],
  adminIds?: ReadonlySet<number>,
): Map<number, ResolvedMessageQuote | null> {
  const map = new Map<number, ResolvedMessageQuote | null>();
  let index: QuoteSearchIndex | null = null;
  for (const message of visibleMessages) {
    if (!message.text?.startsWith('「')) continue;
    if (!index) index = getOrBuildIndex(messages);
    const parsed = getMessageMeta(message).parsed;
    if (!parsed?.nested) {
      map.set(message.mid, null);
      continue;
    }
    const quote = resolveQuoteNode(
      parsed,
      { createdAt: message.createdAt, mid: message.mid },
      messages,
      index,
      0,
      new Set([message.mid]),
      adminIds,
    );
    map.set(message.mid, quote ? { body: parsed.text, quote } : null);
  }
  return map;
}
