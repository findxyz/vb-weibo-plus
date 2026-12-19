import { memo, useCallback, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react';
import {
  useAbortController,
  useAsyncEffect,
  useAutoScrollBottom,
  useDocumentEvent,
  useTimerSequence,
  useVisibilityTimeout,
  useWindowEvent,
} from '../shared/runtime';
import { STORAGE_KEYS } from '../shared/storage-keys';
import {
  fetchQaAgents,
  fetchQaSession,
  fetchQaSessions,
  HttpError,
  stopQaTurn,
  streamQaTurn,
  type GroupQaAgent,
  type GroupQaSessionSummary,
  type GroupQaStreamEvent,
  type GroupQaTurn,
} from './api';
import chugsSprite from './assets/phoenix/chugs.webp';
import coffeeSprite from './assets/phoenix/coffee.webp';
import confidentSprite from './assets/phoenix/confident.webp';
import deskSlamSprite from './assets/phoenix/desk-slam.webp';
import documentSprite from './assets/phoenix/document.webp';
import headShakeSprite from './assets/phoenix/head-shake.webp';
import noddingSprite from './assets/phoenix/nodding.webp';
import normalSprite from './assets/phoenix/normal.webp';
import pointingSprite from './assets/phoenix/pointing.webp';
import sheepishSprite from './assets/phoenix/sheepish.webp';
import sweatingSprite from './assets/phoenix/sweating.webp';
import thinkingSprite from './assets/phoenix/thinking.webp';
import { loadMarkdown, type Markdown } from './markdown';
import PhoenixAgentConfigView from './PhoenixAgentConfigView';
import PhoenixSessionSidebar from './PhoenixSessionSidebar';

export type PhoenixPose =
  | 'normal'
  | 'document'
  | 'thinking'
  | 'desk-slam'
  | 'pointing'
  | 'sweating'
  | 'confident'
  | 'sheepish'
  | 'head-shake'
  | 'nodding'
  | 'coffee'
  | 'chugs';

type QaStage = 'idle' | 'thinking' | 'reading' | 'answering';

const RECENT_SESSION_PAGE_SIZE = 50;
const HISTORY_SESSION_PAGE_SIZE = 5;

const POSE_ASSETS: Record<PhoenixPose, string> = {
  normal: normalSprite,
  document: documentSprite,
  thinking: thinkingSprite,
  'desk-slam': deskSlamSprite,
  pointing: pointingSprite,
  sweating: sweatingSprite,
  confident: confidentSprite,
  sheepish: sheepishSprite,
  'head-shake': headShakeSprite,
  nodding: noddingSprite,
  coffee: coffeeSprite,
  chugs: chugsSprite,
};

const RANDOM_IDLE_POSES: readonly PhoenixPose[] = [
  'sweating',
  'confident',
  'sheepish',
  'head-shake',
  'nodding',
  'coffee',
  'chugs',
];

const NORMAL_HOLD_MIN_MS = 4500;
const NORMAL_HOLD_RANGE_MS = 4000;
const ACTION_HOLD_MIN_MS = 3200;
const ACTION_HOLD_RANGE_MS = 1600;

function pickRandomIdle(previous: PhoenixPose | null): PhoenixPose {
  const candidates = RANDOM_IDLE_POSES.filter((pose) => pose !== previous);
  const index = Math.floor(Math.random() * candidates.length);
  return candidates[index] ?? 'sweating';
}

function stageHint(stage: QaStage): string {
  if (stage === 'reading') return '正在翻阅群聊记录…';
  if (stage === 'answering') return '正在整理回答…';
  if (stage === 'thinking') return '正在思考…';
  return '';
}

function readLastQaAgentId(): string {
  try {
    return localStorage.getItem(STORAGE_KEYS.CHAT_QA_LAST_AGENT) ?? '';
  } catch {
    return '';
  }
}

function writeLastQaAgentId(id: string) {
  try {
    if (id) {
      localStorage.setItem(STORAGE_KEYS.CHAT_QA_LAST_AGENT, id);
    } else {
      localStorage.removeItem(STORAGE_KEYS.CHAT_QA_LAST_AGENT);
    }
  } catch {}
}

export type PhoenixQaAvailability = {
  busy: boolean;
  hasAgent: boolean;
};

export type PhoenixCompanionHandle = {
  ensureAgentsLoaded: () => void;
  askInNewSession: (question: string) => boolean;
};

type Props = {
  gid: number;
  groupTitle: string;
  ref?: Ref<PhoenixCompanionHandle>;
  onAvailabilityChange?: (availability: PhoenixQaAvailability) => void;
};

const PhoenixTurnRow = memo(function PhoenixTurnRow({
  turn,
  markdown,
  busy,
  stage,
}: {
  turn: GroupQaTurn;
  markdown: Markdown | null;
  busy: boolean;
  stage: QaStage;
}) {
  const html = useMemo(
    () => (turn.answer && markdown ? markdown.render(turn.answer) : ''),
    [markdown, turn.answer],
  );
  return (
    <div className="phoenix-qa-turn">
      <div className="phoenix-qa-question">{turn.question}</div>
      <div className="phoenix-qa-answer">
        {turn.answer ? (
          html ? (
            <div
              className="phoenix-qa-markdown"
              // biome-ignore lint/security/noDangerouslySetInnerHtml: rendered markdown is sanitized by DOMPurify
              dangerouslySetInnerHTML={{ __html: html }}
            />
          ) : (
            <p className="phoenix-qa-plain">{turn.answer}</p>
          )
        ) : turn.status === 'RUNNING' && busy ? (
          <p className="phoenix-qa-pending">{stageHint(stage) || '正在翻阅卷宗…'}</p>
        ) : turn.status === 'STOPPED' ? (
          <p className="phoenix-qa-status">已停止本次思考。</p>
        ) : (
          <p className="phoenix-qa-status">未能生成回答。</p>
        )}
      </div>
    </div>
  );
});

function PhoenixCompanionInner({ gid, groupTitle, ref, onAvailabilityChange }: Props) {
  const [idlePose, setIdlePose] = useState<PhoenixPose>('normal');
  const [reactionPose, setReactionPose] = useState<PhoenixPose | null>(null);
  const [stage, setStage] = useState<QaStage>('idle');
  const [open, setOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [configOpen, setConfigOpen] = useState(false);
  const [agentMenuOpen, setAgentMenuOpen] = useState(false);
  const [unreadDone, setUnreadDone] = useState(false);

  const [agents, setAgents] = useState<GroupQaAgent[]>([]);
  const [agentsLoaded, setAgentsLoaded] = useState(false);
  const [selectedAgentId, setSelectedAgentId] = useState(readLastQaAgentId);

  const [recentSessions, setRecentSessions] = useState<GroupQaSessionSummary[]>([]);
  const [recentLoading, setRecentLoading] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historySessions, setHistorySessions] = useState<GroupQaSessionSummary[]>([]);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyHasMore, setHistoryHasMore] = useState(false);
  const [historyTotal, setHistoryTotal] = useState<number | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [sessionAgentId, setSessionAgentId] = useState('');
  const [sessionModel, setSessionModel] = useState('');
  const [sessionEffort, setSessionEffort] = useState('');
  const [turns, setTurns] = useState<GroupQaTurn[]>([]);
  const [scrollVersion, setScrollVersion] = useState(0);
  const [draft, setDraft] = useState('');
  const [errorText, setErrorText] = useState('');
  const [markdown, setMarkdown] = useState<Markdown | null>(null);

  const lastRandomRef = useRef<PhoenixPose | null>(null);
  const reactions = useTimerSequence();
  const streamTask = useAbortController();
  const agentsTask = useAbortController();
  const sessionTask = useAbortController();
  const agentsLoadedRef = useRef(false);
  const agentsLoadingRef = useRef(false);
  const stageRef = useRef<QaStage>('idle');
  const sessionIdRef = useRef<string | null>(null);
  const openRef = useRef(false);
  const companionRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const agentMenuRef = useRef<HTMLDivElement>(null);
  const agentTriggerRef = useRef<HTMLButtonElement>(null);
  const lastReportedAvailabilityRef = useRef<PhoenixQaAvailability | null>(null);

  openRef.current = open;
  stageRef.current = stage;
  sessionIdRef.current = sessionId;

  const notifyAvailability = useCallback(
    (nextBusy: boolean, nextHasAgent: boolean) => {
      const prev = lastReportedAvailabilityRef.current;
      if (prev && prev.busy === nextBusy && prev.hasAgent === nextHasAgent) return;
      lastReportedAvailabilityRef.current = { busy: nextBusy, hasAgent: nextHasAgent };
      onAvailabilityChange?.({ busy: nextBusy, hasAgent: nextHasAgent });
    },
    [onAvailabilityChange],
  );

  useDocumentEvent(
    'pointerdown',
    (event) => {
      const target = event.target as Node;
      if (agentMenuRef.current?.contains(target) || agentTriggerRef.current?.contains(target)) {
        return;
      }
      setAgentMenuOpen(false);
    },
    agentMenuOpen,
  );

  useDocumentEvent(
    'pointerdown',
    (event) => {
      if (event.button !== 0) return;
      const target = event.target as Node;
      if (companionRef.current?.contains(target)) return;
      setAgentMenuOpen(false);
      setSidebarOpen(false);
      setOpen(false);
    },
    open,
  );

  useWindowEvent(
    'keydown',
    (event) => {
      if (event.key !== 'Escape') return;
      if (agentMenuOpen) {
        setAgentMenuOpen(false);
      } else if (sidebarOpen) {
        setSidebarOpen(false);
      } else {
        setOpen(false);
      }
    },
    open,
  );

  function triggerReaction(sequence: readonly { pose: PhoenixPose; durationMs: number }[]) {
    reactions.cancel();
    if (!sequence.length) {
      setReactionPose(null);
      return;
    }
    setReactionPose(sequence[0].pose);
    let elapsed = 0;
    const steps: Array<{ delayMs: number; run: () => void }> = [];
    for (let i = 0; i < sequence.length; i += 1) {
      elapsed += sequence[i].durationMs;
      const nextPose = i + 1 < sequence.length ? sequence[i + 1].pose : null;
      steps.push({
        delayMs: elapsed,
        run: () => {
          setReactionPose(nextPose);
          if (nextPose === null) setIdlePose('normal');
        },
      });
    }
    reactions.schedule(steps);
  }

  useVisibilityTimeout(
    () =>
      idlePose === 'normal'
        ? NORMAL_HOLD_MIN_MS + Math.floor(Math.random() * NORMAL_HOLD_RANGE_MS)
        : ACTION_HOLD_MIN_MS + Math.floor(Math.random() * ACTION_HOLD_RANGE_MS),
    () => {
      if (idlePose === 'normal') {
        const next = pickRandomIdle(lastRandomRef.current);
        lastRandomRef.current = next;
        setIdlePose(next);
      } else {
        setIdlePose('normal');
      }
    },
    stage === 'idle' && reactionPose === null,
    idlePose,
  );

  function applyLoadedAgents(list: GroupQaAgent[]) {
    agentsLoadedRef.current = true;
    setAgents(list);
    setAgentsLoaded(true);
    let resolvedId = '';
    setSelectedAgentId((current) => {
      const preferred = current || readLastQaAgentId();
      if (list.some((item) => item.id === preferred)) {
        resolvedId = preferred;
        return preferred;
      }
      const fallback = list[0]?.id ?? '';
      writeLastQaAgentId(fallback);
      resolvedId = fallback;
      return fallback;
    });
    const nextHasAgent =
      Boolean(resolvedId && list.some((item) => item.id === resolvedId)) || list.length > 0;
    notifyAvailability(stageRef.current !== 'idle', nextHasAgent);
  }

  function ensureAgentsLoaded() {
    if (agentsLoadedRef.current || agentsLoadingRef.current) return;
    agentsLoadingRef.current = true;
    const controller = agentsTask.start();
    void fetchQaAgents(controller.signal)
      .then((list) => {
        if (controller.signal.aborted) return;
        applyLoadedAgents(list);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          agentsLoadedRef.current = true;
          setAgentsLoaded(true);
        }
      })
      .finally(() => {
        agentsTask.clearIf(controller);
        agentsLoadingRef.current = false;
      });
  }

  useAsyncEffect(
    async (signal) => {
      if (!open) return;
      setUnreadDone(false);
      void loadMarkdown()
        .then((libs) => {
          if (!signal.aborted) setMarkdown(libs);
        })
        .catch(() => {});

      void fetchQaAgents(signal)
        .then((list) => {
          if (!signal.aborted) applyLoadedAgents(list);
        })
        .catch(() => {
          if (!signal.aborted) {
            agentsLoadedRef.current = true;
            setAgentsLoaded(true);
          }
        });

      setRecentLoading(true);
      void fetchQaSessions(gid, 'recent', 1, RECENT_SESSION_PAGE_SIZE, signal)
        .then((page) => {
          if (!signal.aborted) setRecentSessions(page.items);
        })
        .catch(() => {})
        .finally(() => {
          if (!signal.aborted) setRecentLoading(false);
        });

      void fetchQaSessions(gid, 'history', 1, HISTORY_SESSION_PAGE_SIZE, signal)
        .then((page) => {
          if (signal.aborted) return;
          setHistorySessions(page.items);
          setHistoryPage(page.page);
          setHistoryHasMore(page.hasMore);
          setHistoryTotal(page.total);
        })
        .catch(() => {});
    },
    [open, gid],
  );

  const busy = stage !== 'idle';
  const selectedAgent = agents.find((item) => item.id === selectedAgentId) ?? null;
  const hasAgent = selectedAgent !== null;

  const scrollTrigger = `${sessionId ?? ''}:${scrollVersion}:${turns.length}:${errorText}:${Boolean(markdown)}`;
  useAutoScrollBottom(bodyRef, open && !configOpen, scrollTrigger);

  const activePose: PhoenixPose =
    stage === 'reading'
      ? 'document'
      : stage === 'thinking' || stage === 'answering'
        ? 'thinking'
        : (reactionPose ?? idlePose);

  async function refreshRecentSessions() {
    const controller = sessionTask.start();
    setRecentLoading(true);
    try {
      const page = await fetchQaSessions(
        gid,
        'recent',
        1,
        RECENT_SESSION_PAGE_SIZE,
        controller.signal,
      );
      if (!controller.signal.aborted) setRecentSessions(page.items);
    } catch {
      return;
    } finally {
      if (!controller.signal.aborted) setRecentLoading(false);
    }
  }

  async function loadHistorySessions(targetPage = 1, append = false) {
    const controller = sessionTask.start();
    setHistoryLoading(true);
    try {
      const page = await fetchQaSessions(
        gid,
        'history',
        targetPage,
        HISTORY_SESSION_PAGE_SIZE,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setHistorySessions((prev) => (append ? [...prev, ...page.items] : page.items));
      setHistoryPage(page.page);
      setHistoryHasMore(page.hasMore);
      setHistoryTotal(page.total);
    } catch {
      return;
    } finally {
      if (!controller.signal.aborted) setHistoryLoading(false);
    }
  }

  function handleToggleHistory() {
    const next = !historyOpen;
    setHistoryOpen(next);
    if (next && historyTotal === null && !historyLoading) {
      void loadHistorySessions(1, false);
    }
  }

  async function handleSelectSession(id: string) {
    if (busy) return;
    setErrorText('');
    const controller = sessionTask.start();
    try {
      const detail = await fetchQaSession(gid, id, controller.signal);
      if (controller.signal.aborted) return;
      setSessionId(detail.id);
      setSessionAgentId(detail.agentId);
      setSessionModel(detail.model);
      setSessionEffort(detail.effort);
      setTurns(detail.turns);
      setScrollVersion((value) => value + 1);
      if (detail.agentId && agents.some((item) => item.id === detail.agentId)) {
        setSelectedAgentId(detail.agentId);
      }
      setSidebarOpen(false);
      setConfigOpen(false);
    } catch (error) {
      if (!controller.signal.aborted) {
        setErrorText(error instanceof HttpError ? error.message : '加载历史会话失败。');
      }
    }
  }

  function handleNewSession() {
    if (busy) return;
    setSessionId(null);
    setSessionAgentId('');
    setSessionModel('');
    setSessionEffort('');
    setTurns([]);
    setErrorText('');
    setSidebarOpen(false);
    setConfigOpen(false);
    inputRef.current?.focus();
  }

  function handleAgentChange(nextId: string) {
    setSelectedAgentId(nextId);
    writeLastQaAgentId(nextId);
    setAgentMenuOpen(false);
    notifyAvailability(busy, Boolean(nextId && agents.some((item) => item.id === nextId)));
    if (nextId && sessionAgentId && nextId !== sessionAgentId) {
      setSessionId(null);
      setSessionAgentId('');
      setSessionModel('');
      setSessionEffort('');
      setTurns([]);
    }
  }

  function handleAgentSaved(saved: GroupQaAgent) {
    setAgents((prev) => {
      const filtered = prev.filter((item) => item.id !== saved.id);
      return [saved, ...filtered];
    });
    if (!sessionId) {
      setSelectedAgentId(saved.id);
      writeLastQaAgentId(saved.id);
    }
    notifyAvailability(busy, true);
  }

  function handleAgentDeleted(id: string) {
    const remaining = agents.filter((item) => item.id !== id);
    setAgents(remaining);
    if (selectedAgentId === id) {
      const fallbackId = remaining[0]?.id ?? '';
      setSelectedAgentId(fallbackId);
      writeLastQaAgentId(fallbackId);
      notifyAvailability(busy, Boolean(fallbackId));
      if (sessionAgentId === id) {
        setSessionId(null);
        setSessionAgentId('');
        setSessionModel('');
        setSessionEffort('');
        setTurns([]);
      }
    }
  }

  async function handleStop() {
    const currentSessionId = sessionIdRef.current;
    if (currentSessionId) {
      try {
        await stopQaTurn(gid, currentSessionId);
      } catch {
        streamTask.abort();
      }
    } else {
      streamTask.abort();
    }
  }

  async function sendQuestion(rawQuestion: string, options?: { forceNewSession?: boolean }) {
    const question = rawQuestion.trim();
    const forceNewSession = Boolean(options?.forceNewSession);
    if (!question || busy || !selectedAgent) return;

    reactions.cancel();
    setReactionPose(null);
    setErrorText('');
    setConfigOpen(false);
    setSidebarOpen(false);
    setAgentMenuOpen(false);
    setUnreadDone(false);
    if (!forceNewSession) {
      setDraft('');
    }
    if (forceNewSession) {
      setOpen(true);
      openRef.current = true;
      setSessionId(null);
      sessionIdRef.current = null;
      setSessionAgentId('');
      setSessionModel('');
      setSessionEffort('');
    }
    stageRef.current = 'thinking';
    setStage('thinking');
    notifyAvailability(true, hasAgent);

    const activeSessionId = forceNewSession ? null : sessionIdRef.current;
    const effectiveModel = activeSessionId ? sessionModel : selectedAgent.model;
    const effectiveEffort = activeSessionId ? sessionEffort : selectedAgent.effort;
    const localTurnId = -Date.now();
    const nextTurn: GroupQaTurn = {
      id: localTurnId,
      question,
      answer: '',
      model: effectiveModel,
      effort: effectiveEffort,
      status: 'RUNNING',
      createdAt: Date.now(),
    };
    setTurns((prev) => (forceNewSession ? [nextTurn] : [...prev, nextTurn]));

    const controller = streamTask.start();

    let activeTurnId = localTurnId;
    let ended = false;
    let deltaBuffer = '';
    let flushFrame = 0;

    const updateTurn = (updater: (turn: GroupQaTurn) => GroupQaTurn) => {
      setTurns((prev) =>
        prev.map((turn) =>
          turn.id === activeTurnId || turn.id === localTurnId ? updater(turn) : turn,
        ),
      );
    };

    const flushDeltas = () => {
      if (flushFrame) {
        cancelAnimationFrame(flushFrame);
        flushFrame = 0;
      }
      if (!deltaBuffer) return;
      const chunk = deltaBuffer;
      deltaBuffer = '';
      updateTurn((turn) => ({ ...turn, answer: turn.answer + chunk }));
    };

    const handleEvent = (event: GroupQaStreamEvent) => {
      if (event.sessionId) {
        if (!sessionIdRef.current) {
          setSessionModel(effectiveModel);
          setSessionEffort(effectiveEffort);
        }
        setSessionId(event.sessionId);
        setSessionAgentId(selectedAgent.id);
        sessionIdRef.current = event.sessionId;
      }
      if (event.turnId != null && event.turnId > 0) {
        const serverId = event.turnId;
        updateTurn((turn) => ({ ...turn, id: serverId }));
        activeTurnId = serverId;
      }
      if (event.type === 'stage') {
        if (event.stage === 'reading') {
          stageRef.current = 'reading';
          setStage('reading');
        } else if (event.stage === 'thinking') {
          stageRef.current = 'thinking';
          setStage('thinking');
        }
      } else if (event.type === 'delta' && event.delta) {
        stageRef.current = 'answering';
        setStage('answering');
        deltaBuffer += event.delta;
        if (!flushFrame) {
          flushFrame = requestAnimationFrame(() => {
            flushFrame = 0;
            flushDeltas();
          });
        }
      } else if (event.type === 'done') {
        flushDeltas();
        ended = true;
        stageRef.current = 'idle';
        setStage('idle');
        notifyAvailability(false, hasAgent);
        updateTurn((turn) => ({
          ...turn,
          answer: event.answer ?? turn.answer,
          status: 'DONE',
        }));
        if (!openRef.current) setUnreadDone(true);
        triggerReaction([
          { pose: 'desk-slam', durationMs: 1100 },
          { pose: 'pointing', durationMs: 2600 },
        ]);
        void refreshRecentSessions();
      } else if (event.type === 'stopped') {
        flushDeltas();
        ended = true;
        stageRef.current = 'idle';
        setStage('idle');
        notifyAvailability(false, hasAgent);
        updateTurn((turn) => ({
          ...turn,
          answer: event.answer ?? turn.answer,
          status: 'STOPPED',
        }));
        triggerReaction([{ pose: 'head-shake', durationMs: 2400 }]);
        void refreshRecentSessions();
      } else if (event.type === 'error') {
        flushDeltas();
        ended = true;
        stageRef.current = 'idle';
        setStage('idle');
        notifyAvailability(false, hasAgent);
        const message = event.message || '成步堂暂时无法回答，请稍后重试。';
        setErrorText(message);
        updateTurn((turn) => ({ ...turn, status: 'FAILED' }));
        triggerReaction([{ pose: 'sweating', durationMs: 3200 }]);
        void refreshRecentSessions();
      }
    };

    try {
      await streamQaTurn(
        gid,
        activeSessionId,
        selectedAgent.id,
        question,
        controller.signal,
        handleEvent,
      );
      flushDeltas();
      if (!ended) {
        stageRef.current = 'idle';
        setStage('idle');
        notifyAvailability(false, hasAgent);
        void refreshRecentSessions();
      }
    } catch (error) {
      flushDeltas();
      if (controller.signal.aborted) {
        stageRef.current = 'idle';
        setStage('idle');
        notifyAvailability(false, hasAgent);
        updateTurn((turn) => (turn.status === 'RUNNING' ? { ...turn, status: 'STOPPED' } : turn));
        return;
      }
      stageRef.current = 'idle';
      setStage('idle');
      notifyAvailability(false, hasAgent);
      const message =
        error instanceof HttpError ? error.message : '请求失败，请检查后端或智能体配置。';
      setErrorText(message);
      updateTurn((turn) => ({ ...turn, status: 'FAILED' }));
      triggerReaction([{ pose: 'sweating', durationMs: 3200 }]);
    } finally {
      if (flushFrame) cancelAnimationFrame(flushFrame);
      streamTask.clearIf(controller);
    }
  }

  async function handleSend() {
    await sendQuestion(draft);
  }

  useImperativeHandle(ref, () => ({
    ensureAgentsLoaded() {
      ensureAgentsLoaded();
    },
    askInNewSession(question: string) {
      if (busy || !selectedAgent || !question.trim()) return false;
      void sendQuestion(question, { forceNewSession: true });
      return true;
    },
  }));

  const sessionLocked = sessionId !== null;
  const sessionAgentMissing =
    sessionLocked && Boolean(sessionAgentId) && !agents.some((item) => item.id === sessionAgentId);
  const canAsk = hasAgent && !sessionAgentMissing;
  const displayModel = sessionLocked ? sessionModel : (selectedAgent?.model ?? '');
  const displayEffort = sessionLocked ? sessionEffort : (selectedAgent?.effort ?? '');
  const displayAgent =
    sessionLocked && sessionAgentId
      ? (agents.find((item) => item.id === sessionAgentId) ?? null)
      : selectedAgent;
  const displayAgentLabel = sessionAgentMissing
    ? '已删除配置'
    : (displayAgent?.name ?? '选择智能体');

  return (
    <div ref={companionRef} className="phoenix-companion" data-pose={activePose} data-stage={stage}>
      {open && (
        <section
          className="phoenix-qa-dialog"
          role="dialog"
          aria-modal="false"
          aria-labelledby="phoenix-qa-title"
        >
          <div className="phoenix-qa-window">
            <header className="phoenix-qa-titlebar">
              <h2 id="phoenix-qa-title">{`⚖️ 成步堂龙一 · ${groupTitle}`}</h2>
              <div className="phoenix-qa-title-controls">
                <button
                  type="button"
                  className="phoenix-qa-close"
                  aria-label="关闭"
                  onClick={() => setOpen(false)}
                />
              </div>
            </header>

            <div className="phoenix-qa-body-shell">
              {configOpen ? (
                <PhoenixAgentConfigView
                  agents={agents}
                  onAgentSaved={handleAgentSaved}
                  onAgentDeleted={handleAgentDeleted}
                  onBack={() => setConfigOpen(false)}
                />
              ) : (
                <div className="phoenix-qa-chat-view">
                  <div className="phoenix-qa-topbar">
                    <button
                      type="button"
                      className="phoenix-qa-tool"
                      aria-expanded={sidebarOpen}
                      onClick={() => setSidebarOpen((value) => !value)}
                    >
                      <span className="phoenix-qa-emoji" aria-hidden="true">
                        📚
                      </span>
                      会话
                    </button>
                    <button
                      type="button"
                      className="phoenix-qa-tool"
                      disabled={busy}
                      onClick={handleNewSession}
                    >
                      <span className="phoenix-qa-emoji" aria-hidden="true">
                        ✨
                      </span>
                      新对话
                    </button>
                    <div className="phoenix-qa-topbar-right">
                      <button
                        type="button"
                        className="phoenix-qa-tool"
                        disabled={busy}
                        onClick={() => {
                          setSidebarOpen(false);
                          setConfigOpen(true);
                        }}
                      >
                        <span className="phoenix-qa-emoji" aria-hidden="true">
                          🧰
                        </span>
                        配置
                      </button>
                    </div>
                  </div>
                  <div className="phoenix-qa-body" ref={bodyRef}>
                    <div className="phoenix-qa-thread">
                      {agentsLoaded && !hasAgent ? (
                        <div className="phoenix-qa-unconfigured">
                          <p>尚未配置任何智能体，请先添加配置后再使用群聊问答功能。</p>
                          <button
                            type="button"
                            className="phoenix-qa-tool"
                            onClick={() => setConfigOpen(true)}
                          >
                            <span className="phoenix-qa-emoji" aria-hidden="true">
                              ⚙️
                            </span>
                            立即配置
                          </button>
                        </div>
                      ) : turns.length === 0 ? (
                        <p className="phoenix-qa-welcome">
                          {`问我关于「${groupTitle}」的问题，例如：最近三天群里聊了什么？`}
                        </p>
                      ) : (
                        turns.map((turn) => (
                          <PhoenixTurnRow
                            key={turn.id}
                            turn={turn}
                            markdown={markdown}
                            busy={busy}
                            stage={stage}
                          />
                        ))
                      )}
                      {errorText && (
                        <p className="phoenix-qa-error" role="alert">
                          {errorText}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="phoenix-qa-composer">
                    <div className="phoenix-qa-composer-tools">
                      {(agents.length > 0 || sessionAgentMissing) && (
                        <div className="phoenix-qa-agent-picker">
                          <button
                            ref={agentTriggerRef}
                            type="button"
                            className="phoenix-qa-tool phoenix-qa-agent-trigger"
                            aria-label="选择智能体配置"
                            aria-haspopup="listbox"
                            aria-expanded={agentMenuOpen}
                            disabled={busy || sessionLocked}
                            onClick={() => setAgentMenuOpen((value) => !value)}
                          >
                            <span className="phoenix-qa-emoji" aria-hidden="true">
                              🤖
                            </span>
                            <span>{displayAgentLabel}</span>
                          </button>
                          {agentMenuOpen && !sessionLocked && !busy && (
                            <div
                              ref={agentMenuRef}
                              className="phoenix-qa-agent-menu"
                              role="listbox"
                              aria-label="智能体列表"
                            >
                              {agents.map((item) => (
                                <button
                                  key={item.id}
                                  type="button"
                                  role="option"
                                  aria-selected={item.id === selectedAgentId}
                                  className={`phoenix-qa-agent-option${item.id === selectedAgentId ? ' active' : ''}`}
                                  onClick={() => handleAgentChange(item.id)}
                                >
                                  <span>{item.name}</span>
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                      <span className="phoenix-qa-composer-meta">
                        {sessionLocked
                          ? `${displayModel || '默认模型'}${displayEffort ? ` · ${displayEffort}` : ''}（会话已锁定）`
                          : selectedAgent
                            ? `${displayModel || '默认模型'}${displayEffort ? ` · ${displayEffort}` : ''}`
                            : '未配置智能体'}
                      </span>
                      {busy && (
                        <button
                          type="button"
                          className="phoenix-qa-tool phoenix-qa-stop"
                          onClick={() => {
                            void handleStop();
                          }}
                        >
                          <span className="phoenix-qa-stop-icon" aria-hidden="true" />
                          停止
                        </button>
                      )}
                    </div>
                    <textarea
                      ref={inputRef}
                      className="phoenix-qa-input"
                      autoComplete="off"
                      value={draft}
                      placeholder={
                        sessionAgentMissing
                          ? '该会话原智能体配置已删除，请点击「新对话」重新提问'
                          : hasAgent
                            ? '向成步堂提问，按 Enter 发送'
                            : '请先点击上方「配置」添加智能体'
                      }
                      disabled={busy || !canAsk}
                      onChange={(event) => setDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if (
                          event.key === 'Enter' &&
                          !event.shiftKey &&
                          !event.nativeEvent.isComposing
                        ) {
                          event.preventDefault();
                          void handleSend();
                        }
                      }}
                    />
                    <span
                      className={`phoenix-qa-composer-hint${busy ? ' is-busy' : ''}`}
                      aria-hidden="true"
                    >
                      {busy ? stageHint(stage) : '按下 Enter 发送内容 / Shift+Enter 换行'}
                    </span>
                  </div>
                </div>
              )}
              {!configOpen && sidebarOpen && (
                <>
                  <button
                    type="button"
                    className="phoenix-qa-drawer-veil"
                    aria-label="收起会话列表"
                    onClick={() => setSidebarOpen(false)}
                  />
                  <PhoenixSessionSidebar
                    agents={agents}
                    sessionId={sessionId}
                    recentSessions={recentSessions}
                    recentLoading={recentLoading}
                    historyOpen={historyOpen}
                    historySessions={historySessions}
                    historyHasMore={historyHasMore}
                    historyTotal={historyTotal}
                    historyLoading={historyLoading}
                    onSelectSession={(id) => {
                      void handleSelectSession(id);
                    }}
                    onToggleHistory={handleToggleHistory}
                    onLoadMoreHistory={() => {
                      void loadHistorySessions(historyPage + 1, true);
                    }}
                    onClose={() => setSidebarOpen(false)}
                  />
                </>
              )}
            </div>
          </div>
        </section>
      )}
      <button
        type="button"
        className={`phoenix-companion-button${unreadDone ? ' has-unread' : ''}`}
        aria-label="成步堂龙一"
        aria-expanded={open}
        onClick={() => {
          setOpen((value) => !value);
          setUnreadDone(false);
        }}
      >
        <img
          className="phoenix-companion-sprite"
          src={POSE_ASSETS[activePose]}
          alt="成步堂龙一"
          draggable={false}
        />
      </button>
    </div>
  );
}

function PhoenixCompanion(props: Props) {
  return <PhoenixCompanionInner key={props.gid} {...props} />;
}

export default memo(PhoenixCompanion);
