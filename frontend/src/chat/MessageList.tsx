import { memo, useCallback, useMemo, useRef, useState } from 'react';
import {
  useAfterLayout,
  useAsyncEffect,
  useFeedLayout,
  useFeedResizeObserver,
  useFeedScroll,
  useFeedVisibilityPolling,
  useTransientState,
  useUserInteractionRelease,
} from '../shared/runtime';
import { STORAGE_KEYS } from '../shared/storage-keys';
import {
  compareMessages,
  fetchAttitudes,
  fetchEarlierMessages,
  fetchLatestMessages,
  fetchNewerMessages,
  HttpError,
  MESSAGE_PAGE_SIZE,
  nextAfterCursor,
  nextBeforeCursor,
  setAttitude,
  type Attitude,
  type ChatMessage,
  type MessageCursor,
} from './api';
import { applyOptimisticAttitude } from './attitudes';
import ImageViewer, { type ImageSelection } from './ImageViewer';
import MessageItem from './MessageItem';
import { trimMessageCache } from './message-cache';
import { resolveVisibleQuotes, type ResolvedMessageQuote } from './message-quote';

const WINDOW_CHUNK = 60;
const KEEP_ABOVE = 180;
const KEEP_BELOW = 180;
const WINDOW_CAP = KEEP_ABOVE + KEEP_BELOW;
const ESTIMATED_HEIGHT = 96;
const GAP_HEIGHT = 16;
const LOAD_EARLIER_THRESHOLD = 900;
const FOLLOW_BOTTOM_THRESHOLD = 2;
const POLL_BASE_MS = 1000;
const POLL_MAX_MS = 30000;

type Anchor = { mid: number; top: number };

function messageHeight(heights: Map<number, number>, mid: number) {
  return (heights.get(mid) ?? ESTIMATED_HEIGHT) + GAP_HEIGHT;
}

function sumHeights(
  heights: Map<number, number>,
  messages: readonly ChatMessage[],
  from: number,
  to: number,
) {
  let sum = 0;
  for (let i = from; i < to; i += 1) sum += messageHeight(heights, messages[i].mid);
  return sum;
}

function isAtBottom(container: HTMLElement) {
  return (
    container.scrollHeight - container.scrollTop - container.clientHeight <= FOLLOW_BOTTOM_THRESHOLD
  );
}

const MessageRows = memo(function MessageRows({
  messages,
  adminIds,
  onOpenImage,
  attitudesEnabled,
  attitudesByMid,
  pendingAttitudesByMid,
  onToggleAttitude,
  askEnabled,
  askDisabled,
  askDisabledReason,
  onPrepareAsk,
  onSubmitAsk,
  replyEnabled,
  onReply,
  resolvedQuotes,
  onAuthExpired,
  authRecoveryToken,
}: {
  messages: readonly ChatMessage[];
  adminIds: ReadonlySet<number>;
  onOpenImage: (selection: ImageSelection) => void;
  attitudesEnabled: boolean;
  attitudesByMid: ReadonlyMap<number, Attitude[]>;
  pendingAttitudesByMid: ReadonlyMap<number, ReadonlySet<string>>;
  onToggleAttitude: (mid: number, name: string, nextSelected: boolean) => void;
  askEnabled: boolean;
  askDisabled: boolean;
  askDisabledReason: string;
  onPrepareAsk?: () => void;
  onSubmitAsk?: (question: string) => void;
  replyEnabled: boolean;
  onReply?: (message: ChatMessage) => void;
  resolvedQuotes: ReadonlyMap<number, ResolvedMessageQuote | null>;
  onAuthExpired: () => void;
  authRecoveryToken: number;
}) {
  return (
    <>
      {messages.map((message) => (
        <MessageItem
          key={message.mid}
          message={message}
          isAdmin={adminIds.has(message.senderId)}
          onOpenImage={onOpenImage}
          attitudesEnabled={attitudesEnabled}
          attitudes={attitudesByMid.get(message.mid)}
          pendingAttitudeNames={pendingAttitudesByMid.get(message.mid)}
          onToggleAttitude={onToggleAttitude}
          askEnabled={askEnabled}
          askDisabled={askDisabled}
          askDisabledReason={askDisabledReason}
          onPrepareAsk={onPrepareAsk}
          onSubmitAsk={onSubmitAsk}
          replyEnabled={replyEnabled}
          onReply={onReply}
          resolvedQuote={resolvedQuotes.get(message.mid) ?? null}
          onAuthExpired={onAuthExpired}
          authRecoveryToken={authRecoveryToken}
        />
      ))}
    </>
  );
});

type Props = {
  gid: number;
  adminIds: ReadonlySet<number>;
  refreshToken?: number;
  authRecoveryToken?: number;
  pollingEnabled?: boolean;
  onAuthExpired: () => void;
  askEnabled?: boolean;
  askDisabled?: boolean;
  askDisabledReason?: string;
  onPrepareAsk?: () => void;
  onSubmitAsk?: (question: string) => void;
  replyEnabled?: boolean;
  onReply?: (message: ChatMessage) => void;
};

function MessageList({
  gid,
  adminIds,
  refreshToken = 0,
  authRecoveryToken = 0,
  pollingEnabled = true,
  onAuthExpired,
  askEnabled = false,
  askDisabled = false,
  askDisabledReason = '',
  onPrepareAsk,
  onSubmitAsk,
  replyEnabled = false,
  onReply,
}: Props) {
  const [ordered, setOrdered] = useState<ChatMessage[]>([]);
  const [windowMids, setWindowMids] = useState<{ start: number; end: number } | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [initAttempt, setInitAttempt] = useState(0);
  const [errorText, setErrorText] = useState('');
  const [viewerImage, setViewerImage] = useState<ImageSelection | null>(null);
  const [newMessagesVisible, setNewMessagesVisible] = useState(false);
  const [announcement, setAnnouncement] = useState({ serial: 0, text: '' });
  const [following, setFollowing] = useState(false);
  const [attitudesEnabled, setAttitudesEnabled] = useState(
    () => localStorage.getItem(STORAGE_KEYS.CHAT_ATTITUDES) === '1',
  );
  const [attitudesByMid, setAttitudesByMid] = useState<ReadonlyMap<number, Attitude[]>>(
    () => new Map(),
  );
  const [attitudeLayoutTick, setAttitudeLayoutTick] = useState(0);
  const [pendingAttitudesByMid, setPendingAttitudesByMid] = useState<
    ReadonlyMap<number, ReadonlySet<string>>
  >(() => new Map());
  const [attitudeError, showAttitudeError, clearAttitudeError] = useTransientState('', 3200);

  const containerRef = useRef<HTMLDivElement>(null);
  const topSpacerRef = useRef<HTMLDivElement>(null);
  const bottomSpacerRef = useRef<HTMLDivElement>(null);
  const heightsRef = useRef(new Map<number, number>());
  const messagesRef = useRef(new Map<number, ChatMessage>());
  const orderedRef = useRef<ChatMessage[]>([]);
  const cacheGenerationRef = useRef(0);
  const beforeCursorRef = useRef<MessageCursor | null>(null);
  const hasMoreRef = useRef(false);
  const loadingEarlierRef = useRef(false);
  const settleRef = useRef<{ boundary: ChatMessage } | null>(null);
  const pendingBottomRef = useRef<'once' | 'follow' | null>(null);
  const pendingStickBottomRef = useRef(false);
  const pendingRevealMidRef = useRef<number | null>(null);
  const followingRef = useRef(false);
  const scrollPositionRef = useRef({ top: 0, height: 0 });
  const pendingAnchorRef = useRef<Anchor | null>(null);
  const pendingCompensationRef = useRef<{
    mids: number[];
    apply: boolean;
    estimated: number;
  } | null>(null);
  const pendingJumpRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const pendingCatchUpRef = useRef(false);
  const refreshingRef = useRef(false);
  const initializingRef = useRef(true);
  const attitudesEnabledRef = useRef(attitudesEnabled);
  const attitudesByMidRef = useRef(new Map<number, Attitude[]>());
  const pendingAttitudesRef = useRef(new Map<number, Set<string>>());
  const statusRef = useRef(status);
  const handledRefreshTokenRef = useRef(refreshToken);
  const handledRecoveryTokenRef = useRef(authRecoveryToken);

  attitudesEnabledRef.current = attitudesEnabled;
  statusRef.current = status;

  useAsyncEffect(
    async (signal) => {
      const controller = new AbortController();
      const onOuterAbort = () => controller.abort();
      signal.addEventListener('abort', onOuterAbort, { once: true });
      abortRef.current = controller;
      initializingRef.current = true;
      setStatus('loading');
      setErrorText('');
      pendingAttitudesRef.current.clear();
      attitudesByMidRef.current.clear();
      pendingStickBottomRef.current = false;
      pendingRevealMidRef.current = null;
      setAttitudesByMid(new Map());
      setPendingAttitudesByMid(new Map());
      clearAttitudeError();
      try {
        const page = await fetchLatestMessages(gid, MESSAGE_PAGE_SIZE, controller.signal);
        if (controller.signal.aborted) return;
        const items = page.items.toSorted(compareMessages);
        beforeCursorRef.current = nextBeforeCursor(page);
        hasMoreRef.current = page.hasMore;
        heightsRef.current.clear();
        messagesRef.current = new Map(items.map((message) => [message.mid, message]));
        orderedRef.current = items;
        setOrdered(items);
        if (items.length === 0) {
          setWindowMids(null);
        } else {
          showLatest(items, 'once');
        }
        setStatus('ready');
        void loadAttitudes(items);
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error instanceof HttpError && error.status === 401) onAuthExpired();
        setStatus('error');
        setErrorText(error instanceof Error ? error.message : '消息加载失败');
      } finally {
        if (!controller.signal.aborted) initializingRef.current = false;
      }
    },
    [gid, initAttempt],
  );

  const indexByMid = useMemo(() => {
    const index = new Map<number, number>();
    for (let i = 0; i < ordered.length; i += 1) {
      index.set(ordered[i].mid, i);
    }
    return index;
  }, [ordered]);

  const startIndex = windowMids
    ? (indexByMid.get(windowMids.start) ?? Math.max(0, ordered.length - WINDOW_CAP))
    : 0;
  const endIndex = windowMids
    ? (indexByMid.get(windowMids.end) ?? ordered.length - 1)
    : ordered.length - 1;
  const visibleMessages = useMemo(
    () => ordered.slice(startIndex, endIndex + 1),
    [ordered, startIndex, endIndex],
  );
  const resolvedQuotes = useMemo(
    () => resolveVisibleQuotes(visibleMessages, ordered, adminIds),
    [adminIds, ordered, visibleMessages],
  );

  function setScrollTop(container: HTMLElement, top: number) {
    container.scrollTop = top;
    scrollPositionRef.current = { top: container.scrollTop, height: container.scrollHeight };
  }

  useFeedLayout(() => {
    const container = containerRef.current;
    const topSpacer = topSpacerRef.current;
    const bottomSpacer = bottomSpacerRef.current;
    if (!container || !topSpacer || !bottomSpacer) return;

    const heights = heightsRef.current;
    const settle = settleRef.current;
    let resized = false;
    let settledResize = false;

    const anchor = pendingAnchorRef.current;
    const jumpIndex = pendingJumpRef.current;
    const revealMid = pendingRevealMidRef.current;

    for (const element of container.querySelectorAll<HTMLElement>('[data-mid]')) {
      const mid = Number(element.dataset.mid);
      const height = element.offsetHeight;
      if (heights.has(mid) && heights.get(mid) !== height) {
        resized = true;
        const message = messagesRef.current.get(mid);
        if (message && settle && compareMessages(message, settle.boundary) <= 0) {
          settledResize = true;
        }
      }
      heights.set(mid, height);
    }

    const topHeight = `${sumHeights(heights, ordered, 0, startIndex)}px`;
    const bottomHeight = `${sumHeights(heights, ordered, endIndex + 1, ordered.length)}px`;
    if (topSpacer.style.height !== topHeight) topSpacer.style.height = topHeight;
    if (bottomSpacer.style.height !== bottomHeight) bottomSpacer.style.height = bottomHeight;

    if (anchor) {
      pendingAnchorRef.current = null;
      const element = container.querySelector<HTMLElement>(`[data-mid="${anchor.mid}"]`);
      if (element) {
        setScrollTop(
          container,
          container.scrollTop + element.getBoundingClientRect().top - anchor.top,
        );
      }
    }
    const compensation = pendingCompensationRef.current;
    if (compensation) {
      pendingCompensationRef.current = null;
      if (compensation.apply) {
        let measured = 0;
        for (const mid of compensation.mids) measured += messageHeight(heights, mid);
        setScrollTop(container, container.scrollTop + measured - compensation.estimated);
      }
    }
    if (jumpIndex != null) {
      pendingJumpRef.current = null;
      const target = ordered[jumpIndex];
      const element = target && container.querySelector<HTMLElement>(`[data-mid="${target.mid}"]`);
      if (element) {
        setScrollTop(
          container,
          container.scrollTop +
            element.getBoundingClientRect().top -
            container.getBoundingClientRect().top,
        );
      }
    }
    const bottomRequest = pendingBottomRef.current;
    pendingBottomRef.current = null;
    const stickBottom = pendingStickBottomRef.current;
    pendingStickBottomRef.current = false;
    pendingRevealMidRef.current = null;

    if (bottomRequest === 'once' || (bottomRequest === 'follow' && followingRef.current)) {
      setScrollTop(container, container.scrollHeight);
      settleRef.current = ordered.length ? { boundary: ordered[ordered.length - 1] } : null;
      setNewMessagesVisible(false);
    } else if (resized && (followingRef.current || settledResize || stickBottom)) {
      setScrollTop(container, container.scrollHeight);
    } else if (revealMid !== null) {
      const element = container.querySelector<HTMLElement>(`[data-mid="${revealMid}"]`);
      if (element) {
        const overflow =
          element.getBoundingClientRect().bottom +
          GAP_HEIGHT -
          container.getBoundingClientRect().bottom;
        if (overflow > 0) {
          setScrollTop(container, container.scrollTop + overflow);
        }
      }
    }
    if (scrollPositionRef.current.top === container.scrollTop) {
      scrollPositionRef.current.height = container.scrollHeight;
    }
  }, [status, ordered, windowMids, startIndex, endIndex, attitudesEnabled]);

  useAfterLayout(attitudeLayoutTick, () => {
    const container = containerRef.current;
    if (!container) return;
    const stickBottom = pendingStickBottomRef.current;
    pendingStickBottomRef.current = false;
    const revealMid = pendingRevealMidRef.current;
    pendingRevealMidRef.current = null;
    if (stickBottom) {
      setScrollTop(container, container.scrollHeight);
      return;
    }
    if (revealMid !== null) {
      const element = container.querySelector<HTMLElement>(`[data-mid="${revealMid}"]`);
      if (element) {
        const overflow =
          element.getBoundingClientRect().bottom +
          GAP_HEIGHT -
          container.getBoundingClientRect().bottom;
        if (overflow > 0) {
          setScrollTop(container, container.scrollTop + overflow);
        }
      }
    }
  });

  const resizeSyncKey = status === 'ready' ? visibleMessages : status;
  useFeedResizeObserver(containerRef, resizeSyncKey, (changes) => {
    const container = containerRef.current;
    if (!container) return;
    let shouldScrollBottom = false;
    const settle = settleRef.current;
    for (const { mid, height } of changes) {
      if (heightsRef.current.get(mid) === height) continue;
      heightsRef.current.set(mid, height);
      if (followingRef.current) {
        shouldScrollBottom = true;
      } else if (settle) {
        const message = messagesRef.current.get(mid);
        if (message && compareMessages(message, settle.boundary) <= 0) {
          shouldScrollBottom = true;
        }
      }
    }
    if (shouldScrollBottom) {
      setScrollTop(container, container.scrollHeight);
    }
  });

  useFeedVisibilityPolling({
    enabled: pollingEnabled,
    baseMs: POLL_BASE_MS,
    maxMs: POLL_MAX_MS,
    poll: () => refreshOnce(),
    onBlur: () => {
      settleRef.current = null;
      pendingCatchUpRef.current = true;
    },
    onHidden: () => {
      settleRef.current = null;
      pendingCatchUpRef.current = true;
      updateFollowing(false);
    },
  });

  useAsyncEffect(async () => {
    if (refreshToken === handledRefreshTokenRef.current) return;
    handledRefreshTokenRef.current = refreshToken;
    if (!refreshToken) return;
    await refreshOnce();
  }, [refreshToken]);

  useAsyncEffect(async () => {
    if (authRecoveryToken === handledRecoveryTokenRef.current) return;
    handledRecoveryTokenRef.current = authRecoveryToken;
    if (statusRef.current === 'error') {
      setInitAttempt((attempt) => attempt + 1);
      return;
    }
    if (statusRef.current !== 'ready') return;
    pendingCatchUpRef.current = true;
    void refreshOnce();
    if (attitudesEnabledRef.current) {
      void loadAttitudes(ordered.slice(startIndex, endIndex + 1));
    }
  }, [authRecoveryToken]);

  useFeedScroll(
    containerRef,
    (container) => {
      const previous = scrollPositionRef.current;
      const top = container.scrollTop;
      const height = container.scrollHeight;
      scrollPositionRef.current = { top, height };
      const atBottom = isAtBottom(container);
      const leftBottom = followingRef.current && top < previous.top && !atBottom;
      if ((height === previous.height || leftBottom) && top !== previous.top && !document.hidden) {
        updateFollowing(top > previous.top && atBottom);
        if (!followingRef.current) settleRef.current = null;
      }
    },
    () => {
      const container = containerRef.current;
      if (
        container &&
        newMessagesVisible &&
        !document.hidden &&
        container.scrollHeight - container.scrollTop - container.clientHeight < 80
      ) {
        setNewMessagesVisible(false);
      }
      void loadEarlierIfNeeded();
      shiftWindow();
    },
  );

  useUserInteractionRelease(() => {
    settleRef.current = null;
  });

  function captureAnchor(container: HTMLElement): Anchor | null {
    const containerTop = container.getBoundingClientRect().top;
    for (const element of renderedElements(container)) {
      const rect = element.getBoundingClientRect();
      if (rect.bottom > containerTop) {
        return { mid: Number(element.dataset.mid), top: rect.top };
      }
    }
    return null;
  }

  async function loadEarlier() {
    const container = containerRef.current;
    const controller = abortRef.current;
    const cursor = beforeCursorRef.current;
    if (!container || !controller || !cursor || loadingEarlierRef.current) return;
    loadingEarlierRef.current = true;
    const generation = cacheGenerationRef.current;
    try {
      const page = await fetchEarlierMessages(gid, MESSAGE_PAGE_SIZE, cursor, controller.signal);
      if (controller.signal.aborted || generation !== cacheGenerationRef.current) return;
      const items = page.items.toSorted(compareMessages);
      beforeCursorRef.current = items.length ? nextBeforeCursor(page) : null;
      hasMoreRef.current = items.length ? page.hasMore : false;
      if (!items.length) return;
      const freshItems = items.filter((message) => !messagesRef.current.has(message.mid));
      for (const message of items) messagesRef.current.set(message.mid, message);
      const anchor = captureAnchor(container);
      pendingAnchorRef.current = anchor;
      const currentOrdered = orderedRef.current;
      const merged =
        freshItems.length === items.length &&
        currentOrdered.length > 0 &&
        compareMessages(items[items.length - 1], currentOrdered[0]) < 0
          ? [...items, ...currentOrdered]
          : [...messagesRef.current.values()].sort(compareMessages);
      const anchorIndex = anchor ? merged.findIndex((message) => message.mid === anchor.mid) : 0;
      const { start, end } = windowBounds(Math.max(anchorIndex, 0), merged.length);
      orderedRef.current = merged;
      setOrdered(merged);
      setWindowMids({ start: merged[start].mid, end: merged[end].mid });
      void loadAttitudes(items);
    } catch (error) {
      if (!controller.signal.aborted) {
        if (error instanceof HttpError && error.status === 401) onAuthExpired();
        else console.warn('加载更早消息失败：', error);
      }
    } finally {
      loadingEarlierRef.current = false;
    }
  }

  function loadEarlierIfNeeded() {
    const container = containerRef.current;
    if (!container || !hasMoreRef.current || loadingEarlierRef.current) return;
    if (!beforeCursorRef.current) return;
    if (container.scrollTop > LOAD_EARLIER_THRESHOLD) return;
    if (container.scrollHeight <= container.clientHeight) return;
    void loadEarlier();
  }

  function renderedElements(container: HTMLElement) {
    const result: HTMLElement[] = [];
    for (const child of container.children) {
      if (child instanceof HTMLElement && child.dataset.mid) result.push(child);
    }
    return result;
  }

  function appendFresh(items: ChatMessage[]) {
    if (!items.length) return;
    const sortedItems = items.length > 1 ? items.toSorted(compareMessages) : items;
    let freshCount = 0;
    for (const message of sortedItems) {
      if (!messagesRef.current.has(message.mid)) freshCount += 1;
      messagesRef.current.set(message.mid, message);
    }
    settleRef.current = null;
    const currentOrdered = orderedRef.current;
    const merged =
      freshCount === sortedItems.length &&
      currentOrdered.length > 0 &&
      compareMessages(currentOrdered[currentOrdered.length - 1], sortedItems[0]) < 0
        ? [...currentOrdered, ...sortedItems]
        : [...messagesRef.current.values()].sort(compareMessages);
    const retained = trimMessageCache(merged, messagesRef.current, heightsRef.current);
    if (retained !== merged) {
      cacheGenerationRef.current += 1;
      beforeCursorRef.current = null;
      hasMoreRef.current = false;
      pendingCompensationRef.current = null;
      pendingJumpRef.current = null;
      const anchor = containerRef.current && captureAnchor(containerRef.current);
      pendingAnchorRef.current = anchor && messagesRef.current.has(anchor.mid) ? anchor : null;
      if (anchor && !pendingAnchorRef.current) pendingJumpRef.current = 0;
      setWindowMids((current) => {
        if (current && messagesRef.current.has(current.end)) {
          return {
            start: messagesRef.current.has(current.start) ? current.start : retained[0].mid,
            end: current.end,
          };
        }
        return {
          start: retained[0].mid,
          end: retained[Math.min(WINDOW_CAP, retained.length) - 1].mid,
        };
      });
    }
    orderedRef.current = retained;
    setOrdered(retained);
    if (freshCount)
      setAnnouncement((previous) => ({
        serial: previous.serial + 1,
        text: `收到 ${freshCount} 条新消息`,
      }));
    setNewMessagesVisible(true);
    if (followingRef.current) showLatest(retained, 'follow');
    void loadAttitudes(items);
  }

  function updateAttitudesForMid(mid: number, next: Attitude[]) {
    attitudesByMidRef.current.set(mid, next);
    setAttitudesByMid((current) => {
      const copy = new Map(current);
      copy.set(mid, next);
      return copy;
    });
    setAttitudeLayoutTick((tick) => tick + 1);
  }

  function applyAttitudes(result: Record<string, Attitude[]>) {
    const updates = new Map<number, Attitude[]>();
    for (const [midKey, attitudes] of Object.entries(result)) {
      const mid = Number(midKey);
      if (!messagesRef.current.has(mid)) continue;
      const list = Array.isArray(attitudes) ? attitudes : [];
      attitudesByMidRef.current.set(mid, list);
      updates.set(mid, list);
    }
    if (updates.size > 0) {
      const container = containerRef.current;
      if (container && !document.hidden && isAtBottom(container)) {
        pendingStickBottomRef.current = true;
      }
      setAttitudesByMid((current) => {
        const copy = new Map(current);
        for (const [mid, list] of updates) copy.set(mid, list);
        return copy;
      });
      setAttitudeLayoutTick((tick) => tick + 1);
    }
  }

  async function loadAttitudes(items: ChatMessage[]) {
    const controller = abortRef.current;
    if (!controller || !attitudesEnabledRef.current || !items.length) return;
    const mids = [...new Set(items.map((message) => message.mid))];
    try {
      const result = await fetchAttitudes(gid, mids, controller.signal);
      if (controller.signal.aborted) return;
      applyAttitudes(result);
    } catch (error) {
      if (!controller.signal.aborted) {
        if (error instanceof HttpError && error.status === 401) onAuthExpired();
        else console.warn('获取表态失败：', error);
      }
    }
  }

  function toggleAttitudes() {
    const next = !attitudesEnabled;
    attitudesEnabledRef.current = next;
    setAttitudesEnabled(next);
    localStorage.setItem(STORAGE_KEYS.CHAT_ATTITUDES, next ? '1' : '0');
    if (next) void loadAttitudes(ordered.slice(startIndex, endIndex + 1));
  }

  function snapshotPendingMap(): Map<number, ReadonlySet<string>> {
    const next = new Map<number, ReadonlySet<string>>();
    for (const [mid, set] of pendingAttitudesRef.current) {
      if (set.size > 0) next.set(mid, new Set(set));
    }
    return next;
  }

  async function handleToggleAttitude(mid: number, name: string, nextSelected: boolean) {
    let midSet = pendingAttitudesRef.current.get(mid);
    if (midSet?.has(name)) return;
    const current = messagesRef.current.get(mid);
    if (!current) return;
    const controller = abortRef.current;
    const previous = attitudesByMidRef.current.get(mid) ?? current.attitudes ?? [];
    const optimistic = applyOptimisticAttitude(previous, name, nextSelected);

    const container = containerRef.current;
    if (container && isAtBottom(container)) {
      pendingStickBottomRef.current = true;
    }
    if (nextSelected) {
      pendingRevealMidRef.current = mid;
    }
    if (!midSet) {
      midSet = new Set();
      pendingAttitudesRef.current.set(mid, midSet);
    }
    midSet.add(name);
    setPendingAttitudesByMid(snapshotPendingMap());
    updateAttitudesForMid(mid, optimistic);

    try {
      await setAttitude(gid, mid, name, nextSelected);
      if (controller?.signal.aborted) return;
      setAnnouncement((prev) => ({
        serial: prev.serial + 1,
        text: nextSelected ? `已表态 ${name}` : `已取消表态 ${name}`,
      }));
    } catch (error) {
      if (!controller?.signal.aborted) {
        const latest =
          attitudesByMidRef.current.get(mid) ?? messagesRef.current.get(mid)?.attitudes;
        if (latest) {
          updateAttitudesForMid(mid, applyOptimisticAttitude(latest, name, !nextSelected));
        }
        if (error instanceof HttpError && error.status === 401) {
          onAuthExpired();
        } else {
          const fallback = nextSelected ? '表态失败' : '取消表态失败';
          showAttitudeError(error instanceof Error && error.message ? error.message : fallback);
        }
      }
    } finally {
      const activeSet = pendingAttitudesRef.current.get(mid);
      if (activeSet) {
        activeSet.delete(name);
        if (activeSet.size === 0) pendingAttitudesRef.current.delete(mid);
      }
      if (!controller?.signal.aborted) {
        setPendingAttitudesByMid(snapshotPendingMap());
      }
    }
  }

  const toggleAttitudeRef = useRef(handleToggleAttitude);
  toggleAttitudeRef.current = handleToggleAttitude;
  const onToggleAttitude = useCallback((mid: number, name: string, nextSelected: boolean) => {
    void toggleAttitudeRef.current(mid, name, nextSelected);
  }, []);
  const handleCloseViewer = useCallback(() => setViewerImage(null), []);

  async function catchUp(signal: AbortSignal) {
    let newest: ChatMessage | null = null;
    for (const message of messagesRef.current.values()) {
      if (!newest || compareMessages(message, newest) > 0) newest = message;
    }
    if (!newest) return true;
    let cursor: MessageCursor = { createdAt: newest.createdAt, mid: newest.mid };
    for (;;) {
      if (document.hidden || signal.aborted) return false;
      const page = await fetchNewerMessages(gid, MESSAGE_PAGE_SIZE, cursor, signal);
      if (signal.aborted) return false;
      const items = page.items.filter((message) => !messagesRef.current.has(message.mid));
      if (items.length) appendFresh(items);
      const next = nextAfterCursor(page);
      if (!next) break;
      if (next.mid === cursor.mid && next.createdAt === cursor.createdAt) break;
      cursor = next;
    }
    return true;
  }

  async function refreshOnce() {
    const controller = abortRef.current;
    if (!controller || refreshingRef.current || initializingRef.current || document.hidden)
      return true;
    refreshingRef.current = true;
    try {
      if (pendingCatchUpRef.current) {
        const completed = await catchUp(controller.signal);
        if (completed) pendingCatchUpRef.current = false;
        return completed;
      }
      const page = await fetchLatestMessages(gid, MESSAGE_PAGE_SIZE, controller.signal);
      if (controller.signal.aborted) return true;
      const fresh = page.items.filter((message) => !messagesRef.current.has(message.mid));
      if (fresh.length) appendFresh(fresh);
      return true;
    } catch (error) {
      if (!controller.signal.aborted) {
        if (error instanceof HttpError && error.status === 401) onAuthExpired();
        else console.warn('刷新消息失败：', error);
      }
      return false;
    } finally {
      refreshingRef.current = false;
    }
  }

  function showLatest(all: ChatMessage[], request: 'once' | 'follow') {
    if (!all.length) return;
    const start = Math.max(0, all.length - WINDOW_CAP);
    setWindowMids({ start: all[start].mid, end: all[all.length - 1].mid });
    pendingBottomRef.current = request;
  }

  function updateFollowing(next: boolean) {
    if (followingRef.current === next) return;
    followingRef.current = next;
    setFollowing(next);
  }

  function jumpToLatest() {
    updateFollowing(true);
    showLatest(ordered, 'follow');
    void refreshOnce();
  }

  function countAbove(elements: HTMLElement[], top: number) {
    let count = 0;
    for (const element of elements) {
      if (element.getBoundingClientRect().bottom > top) break;
      count += 1;
    }
    return count;
  }

  function countBelow(elements: HTMLElement[], bottom: number) {
    let count = 0;
    for (let index = elements.length - 1; index >= 0; index -= 1) {
      if (elements[index].getBoundingClientRect().top < bottom) break;
      count += 1;
    }
    return count;
  }

  function shiftWindow() {
    const container = containerRef.current;
    const topSpacer = topSpacerRef.current;
    const bottomSpacer = bottomSpacerRef.current;
    if (!container || !topSpacer || !bottomSpacer || !ordered.length || document.hidden) return;
    const elements = renderedElements(container);
    if (!elements.length) return;
    const rect = container.getBoundingClientRect();
    const first = elements[0];
    const last = elements[elements.length - 1];

    if (startIndex > 0 && first.getBoundingClientRect().top >= rect.bottom) {
      jumpToIndex(findIndexAtViewport(topSpacer, 0, startIndex, rect.top));
      return;
    }
    if (endIndex < ordered.length - 1 && last.getBoundingClientRect().bottom <= rect.top) {
      jumpToIndex(findIndexAtViewport(bottomSpacer, endIndex + 1, ordered.length, rect.top));
      return;
    }
    if (countAbove(elements, rect.top) < KEEP_ABOVE / 2 && startIndex > 0) {
      expandWindow('up');
      return;
    }
    if (countBelow(elements, rect.bottom) < KEEP_BELOW / 2 && endIndex < ordered.length - 1) {
      expandWindow('down');
    }
  }

  function findIndexAtViewport(spacer: HTMLElement, from: number, to: number, viewportTop: number) {
    const heights = heightsRef.current;
    let y = spacer.getBoundingClientRect().top;
    for (let index = from; index < to; index += 1) {
      const height = messageHeight(heights, ordered[index].mid);
      if (y + height >= viewportTop) return index;
      y += height;
    }
    return Math.max(from, to - 1);
  }

  function windowBounds(center: number, length: number) {
    const start = Math.max(0, Math.min(center - KEEP_ABOVE, length - WINDOW_CAP));
    return { start, end: Math.min(length - 1, start + WINDOW_CAP - 1) };
  }

  function jumpToIndex(target: number) {
    const container = containerRef.current;
    if (!container) return;
    const { start, end } = windowBounds(target, ordered.length);
    pendingJumpRef.current = target;
    setWindowMids({ start: ordered[start].mid, end: ordered[end].mid });
  }

  function expandWindow(direction: 'up' | 'down') {
    const container = containerRef.current;
    if (!container) return;
    const oldStart = startIndex;
    const oldEnd = endIndex;
    let newStart = oldStart;
    let newEnd = oldEnd;
    if (direction === 'up') {
      newStart = Math.max(0, oldStart - WINDOW_CHUNK);
      if (newEnd - newStart + 1 > WINDOW_CAP) newEnd = newStart + WINDOW_CAP - 1;
    } else {
      newEnd = Math.min(ordered.length - 1, oldEnd + WINDOW_CHUNK);
      if (newEnd - newStart + 1 > WINDOW_CAP) newStart = newEnd - WINDOW_CAP + 1;
    }
    const addedFrom = direction === 'up' ? newStart : oldEnd + 1;
    const addedTo = direction === 'up' ? oldStart : newEnd + 1;
    const apply =
      direction === 'up' ||
      (bottomSpacerRef.current?.getBoundingClientRect().top ?? Number.POSITIVE_INFINITY) <
        container.getBoundingClientRect().bottom;
    const anchor = captureAnchor(container);
    if (anchor) pendingAnchorRef.current = anchor;
    pendingCompensationRef.current = anchor
      ? null
      : {
          mids: ordered.slice(addedFrom, addedTo).map((message) => message.mid),
          apply,
          estimated: sumHeights(heightsRef.current, ordered, addedFrom, addedTo),
        };
    setWindowMids({ start: ordered[newStart].mid, end: ordered[newEnd].mid });
  }

  return (
    <>
      <span className="visually-hidden" role="status" aria-live="polite" aria-atomic="true">
        <span key={announcement.serial}>{announcement.text}</span>
      </span>
      {attitudeError && (
        <div className="attitude-feedback" role="alert">
          {attitudeError}
        </div>
      )}
      <div className="messages" ref={containerRef}>
        <div className="list-spacer" ref={topSpacerRef} aria-hidden="true" />
        {status === 'loading' && (
          <p className="messages-state" role="status">
            正在加载消息……
          </p>
        )}
        {status === 'error' && (
          <p
            className="messages-state"
            role="alert"
          >{`消息加载失败，点击左侧群聊重试。（${errorText}）`}</p>
        )}
        {status === 'ready' && !ordered.length && (
          <p className="messages-state" role="status">
            这个群还没有本地消息。
          </p>
        )}
        {status === 'ready' && (
          <MessageRows
            messages={visibleMessages}
            adminIds={adminIds}
            onOpenImage={setViewerImage}
            attitudesEnabled={attitudesEnabled}
            attitudesByMid={attitudesByMid}
            pendingAttitudesByMid={pendingAttitudesByMid}
            onToggleAttitude={onToggleAttitude}
            askEnabled={askEnabled}
            askDisabled={askDisabled}
            askDisabledReason={askDisabledReason}
            onPrepareAsk={onPrepareAsk}
            onSubmitAsk={onSubmitAsk}
            replyEnabled={replyEnabled}
            onReply={onReply}
            resolvedQuotes={resolvedQuotes}
            onAuthExpired={onAuthExpired}
            authRecoveryToken={authRecoveryToken}
          />
        )}
        <div className="list-spacer" ref={bottomSpacerRef} aria-hidden="true" />
      </div>
      <button
        type="button"
        className={`attitudes-toggle${attitudesEnabled ? ' active' : ''}`}
        aria-pressed={attitudesEnabled}
        aria-label={attitudesEnabled ? '表态已打开，随每次查询实时刷新' : '是否打开表态'}
        title={attitudesEnabled ? '表态已打开，随每次查询实时刷新' : '是否打开表态'}
        onClick={toggleAttitudes}
      >
        <span className="attitudes-toggle-icon" aria-hidden="true">
          👍
        </span>
        <svg className="attitudes-toggle-slash" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4.5 4.5 19.5 19.5" />
        </svg>
      </button>
      <button
        type="button"
        className="scroll-bottom-button"
        aria-label="滚到最新消息"
        aria-description={following ? '正在跟随新消息' : undefined}
        title={following ? '正在跟随新消息' : '滚到最新消息并跟随'}
        data-following={following}
        onClick={jumpToLatest}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 4v12" />
          <path d="m6.5 10.5 5.5 5.5 5.5-5.5" />
          <path d="M5 20h14" />
        </svg>
      </button>
      <button
        type="button"
        className="new-messages-button"
        hidden={!newMessagesVisible}
        onClick={jumpToLatest}
      >
        有新消息
      </button>
      <ImageViewer selection={viewerImage} onChange={setViewerImage} onClose={handleCloseViewer} />
    </>
  );
}

export default memo(MessageList);
