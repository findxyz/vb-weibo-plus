import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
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

function clearTimerList(timers: number[]) {
  for (const timer of timers) {
    window.clearTimeout(timer);
  }
  timers.length = 0;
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

export default function PhoenixCompanion({ gid, groupTitle, ref, onAvailabilityChange }: Props) {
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
  const reactionTimersRef = useRef<number[]>([]);
  const streamControllerRef = useRef<AbortController | null>(null);
  const agentsControllerRef = useRef<AbortController | null>(null);
  const agentsLoadedRef = useRef(false);
  const agentsLoadingRef = useRef(false);
  const sessionIdRef = useRef<string | null>(null);
  const openRef = useRef(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const agentMenuRef = useRef<HTMLDivElement>(null);
  const agentTriggerRef = useRef<HTMLButtonElement>(null);

  openRef.current = open;
  sessionIdRef.current = sessionId;

  useEffect(() => {
    if (!agentMenuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (agentMenuRef.current?.contains(target) || agentTriggerRef.current?.contains(target)) {
        return;
      }
      setAgentMenuOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [agentMenuOpen]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (agentMenuOpen) {
          setAgentMenuOpen(false);
        } else if (sidebarOpen) {
          setSidebarOpen(false);
        } else {
          setOpen(false);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, agentMenuOpen, sidebarOpen]);

  function triggerReaction(sequence: readonly { pose: PhoenixPose; durationMs: number }[]) {
    clearTimerList(reactionTimersRef.current);
    if (!sequence.length) {
      setReactionPose(null);
      return;
    }
    setReactionPose(sequence[0].pose);
    let elapsed = 0;
    for (let i = 0; i < sequence.length; i += 1) {
      elapsed += sequence[i].durationMs;
      const nextPose = i + 1 < sequence.length ? sequence[i + 1].pose : null;
      const timer = window.setTimeout(() => {
        setReactionPose(nextPose);
        if (nextPose === null) setIdlePose('normal');
      }, elapsed);
      reactionTimersRef.current.push(timer);
    }
  }

  useEffect(() => {
    void gid;
    streamControllerRef.current?.abort();
    streamControllerRef.current = null;
    clearTimerList(reactionTimersRef.current);
    setOpen(false);
    setSidebarOpen(false);
    setConfigOpen(false);
    setAgentMenuOpen(false);
    setUnreadDone(false);
    setStage('idle');
    setReactionPose(null);
    setIdlePose('normal');
    setRecentSessions([]);
    setHistoryOpen(false);
    setHistorySessions([]);
    setHistoryPage(1);
    setHistoryHasMore(false);
    setHistoryTotal(null);
    setSessionId(null);
    setSessionAgentId('');
    setSessionModel('');
    setSessionEffort('');
    setTurns([]);
    setDraft('');
    setErrorText('');
  }, [gid]);

  useEffect(() => {
    return () => {
      streamControllerRef.current?.abort();
      agentsControllerRef.current?.abort();
      clearTimerList(reactionTimersRef.current);
    };
  }, []);

  useEffect(() => {
    if (stage !== 'idle' || reactionPose !== null) return;
    const delay =
      idlePose === 'normal'
        ? NORMAL_HOLD_MIN_MS + Math.floor(Math.random() * NORMAL_HOLD_RANGE_MS)
        : ACTION_HOLD_MIN_MS + Math.floor(Math.random() * ACTION_HOLD_RANGE_MS);

    const timer = window.setTimeout(() => {
      if (idlePose === 'normal') {
        const next = pickRandomIdle(lastRandomRef.current);
        lastRandomRef.current = next;
        setIdlePose(next);
      } else {
        setIdlePose('normal');
      }
    }, delay);

    return () => window.clearTimeout(timer);
  }, [idlePose, stage, reactionPose]);

  function ensureAgentsLoaded() {
    if (agentsLoadedRef.current || agentsLoadingRef.current) return;
    agentsLoadingRef.current = true;
    agentsControllerRef.current?.abort();
    const controller = new AbortController();
    agentsControllerRef.current = controller;
    void fetchQaAgents(controller.signal)
      .then((list) => {
        if (controller.signal.aborted) return;
        agentsLoadedRef.current = true;
        setAgents(list);
        setAgentsLoaded(true);
        setSelectedAgentId((current) => {
          const preferred = current || readLastQaAgentId();
          if (list.some((item) => item.id === preferred)) return preferred;
          const fallback = list[0]?.id ?? '';
          writeLastQaAgentId(fallback);
          return fallback;
        });
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          agentsLoadedRef.current = true;
          setAgentsLoaded(true);
        }
      })
      .finally(() => {
        if (agentsControllerRef.current === controller) {
          agentsControllerRef.current = null;
        }
        agentsLoadingRef.current = false;
      });
  }

  useEffect(() => {
    if (!open) return;
    setUnreadDone(false);
    let active = true;
    void loadMarkdown()
      .then((libs) => {
        if (active) setMarkdown(libs);
      })
      .catch(() => {});

    const controller = new AbortController();
    void fetchQaAgents(controller.signal)
      .then((list) => {
        if (!active) return;
        agentsLoadedRef.current = true;
        setAgents(list);
        setAgentsLoaded(true);
        setSelectedAgentId((current) => {
          const preferred = current || readLastQaAgentId();
          if (list.some((item) => item.id === preferred)) return preferred;
          const fallback = list[0]?.id ?? '';
          writeLastQaAgentId(fallback);
          return fallback;
        });
      })
      .catch(() => {
        if (active) {
          agentsLoadedRef.current = true;
          setAgentsLoaded(true);
        }
      });

    setRecentLoading(true);
    void fetchQaSessions(gid, 'recent', 1, RECENT_SESSION_PAGE_SIZE, controller.signal)
      .then((page) => {
        if (!active) return;
        setRecentSessions(page.items);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setRecentLoading(false);
      });

    void fetchQaSessions(gid, 'history', 1, HISTORY_SESSION_PAGE_SIZE, controller.signal)
      .then((page) => {
        if (!active) return;
        setHistorySessions(page.items);
        setHistoryPage(page.page);
        setHistoryHasMore(page.hasMore);
        setHistoryTotal(page.total);
      })
      .catch(() => {});

    return () => {
      active = false;
      controller.abort();
    };
  }, [open, gid]);

  useLayoutEffect(() => {
    void sessionId;
    void scrollVersion;
    void turns.length;
    void errorText;
    void markdown;
    if (!open || configOpen) return;
    const body = bodyRef.current;
    if (!body) return;
    body.scrollTop = body.scrollHeight;
    const frame = window.requestAnimationFrame(() => {
      if (bodyRef.current) {
        bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open, configOpen, sessionId, scrollVersion, turns.length, errorText, markdown]);

  const busy = stage !== 'idle';
  const selectedAgent = agents.find((item) => item.id === selectedAgentId) ?? null;
  const hasAgent = selectedAgent !== null;

  useEffect(() => {
    onAvailabilityChange?.({ busy, hasAgent });
  }, [busy, hasAgent, onAvailabilityChange]);
  const activePose: PhoenixPose =
    stage === 'reading'
      ? 'document'
      : stage === 'thinking' || stage === 'answering'
        ? 'thinking'
        : (reactionPose ?? idlePose);

  async function refreshRecentSessions() {
    const controller = new AbortController();
    setRecentLoading(true);
    try {
      const page = await fetchQaSessions(
        gid,
        'recent',
        1,
        RECENT_SESSION_PAGE_SIZE,
        controller.signal,
      );
      setRecentSessions(page.items);
    } catch {
      return;
    } finally {
      setRecentLoading(false);
    }
  }

  async function loadHistorySessions(targetPage = 1, append = false) {
    const controller = new AbortController();
    setHistoryLoading(true);
    try {
      const page = await fetchQaSessions(
        gid,
        'history',
        targetPage,
        HISTORY_SESSION_PAGE_SIZE,
        controller.signal,
      );
      setHistorySessions((prev) => (append ? [...prev, ...page.items] : page.items));
      setHistoryPage(page.page);
      setHistoryHasMore(page.hasMore);
      setHistoryTotal(page.total);
    } catch {
      return;
    } finally {
      setHistoryLoading(false);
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
    const controller = new AbortController();
    try {
      const detail = await fetchQaSession(gid, id, controller.signal);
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
      setErrorText(error instanceof HttpError ? error.message : '加载历史会话失败。');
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
  }

  function handleAgentDeleted(id: string) {
    setAgents((prev) => {
      const remaining = prev.filter((item) => item.id !== id);
      if (selectedAgentId === id) {
        const fallbackId = remaining[0]?.id ?? '';
        setSelectedAgentId(fallbackId);
        writeLastQaAgentId(fallbackId);
        if (sessionAgentId === id) {
          setSessionId(null);
          setSessionAgentId('');
          setSessionModel('');
          setSessionEffort('');
          setTurns([]);
        }
      }
      return remaining;
    });
  }

  async function handleStop() {
    const currentSessionId = sessionIdRef.current;
    if (currentSessionId) {
      try {
        await stopQaTurn(gid, currentSessionId);
      } catch {
        streamControllerRef.current?.abort();
      }
    } else {
      streamControllerRef.current?.abort();
    }
  }

  async function sendQuestion(rawQuestion: string, options?: { forceNewSession?: boolean }) {
    const question = rawQuestion.trim();
    const forceNewSession = Boolean(options?.forceNewSession);
    if (!question || busy || !selectedAgent) return;

    clearTimerList(reactionTimersRef.current);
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
    setStage('thinking');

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

    const controller = new AbortController();
    streamControllerRef.current = controller;

    let activeTurnId = localTurnId;
    let ended = false;

    const updateTurn = (updater: (turn: GroupQaTurn) => GroupQaTurn) => {
      setTurns((prev) =>
        prev.map((turn) =>
          turn.id === activeTurnId || turn.id === localTurnId ? updater(turn) : turn,
        ),
      );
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
        if (event.stage === 'reading') setStage('reading');
        else if (event.stage === 'thinking') setStage('thinking');
      } else if (event.type === 'delta' && event.delta) {
        setStage('answering');
        const chunk = event.delta;
        updateTurn((turn) => ({ ...turn, answer: turn.answer + chunk }));
      } else if (event.type === 'done') {
        ended = true;
        setStage('idle');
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
        ended = true;
        setStage('idle');
        updateTurn((turn) => ({
          ...turn,
          answer: event.answer ?? turn.answer,
          status: 'STOPPED',
        }));
        triggerReaction([{ pose: 'head-shake', durationMs: 2400 }]);
        void refreshRecentSessions();
      } else if (event.type === 'error') {
        ended = true;
        setStage('idle');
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
      if (!ended) {
        setStage('idle');
        void refreshRecentSessions();
      }
    } catch (error) {
      if (controller.signal.aborted) {
        setStage('idle');
        updateTurn((turn) => (turn.status === 'RUNNING' ? { ...turn, status: 'STOPPED' } : turn));
        return;
      }
      setStage('idle');
      const message =
        error instanceof HttpError ? error.message : '请求失败，请检查后端或智能体配置。';
      setErrorText(message);
      updateTurn((turn) => ({ ...turn, status: 'FAILED' }));
      triggerReaction([{ pose: 'sweating', durationMs: 3200 }]);
    } finally {
      if (streamControllerRef.current === controller) {
        streamControllerRef.current = null;
      }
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
    <div className="phoenix-companion" data-pose={activePose} data-stage={stage}>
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
                          <div key={turn.id} className="phoenix-qa-turn">
                            <div className="phoenix-qa-question">{turn.question}</div>
                            <div className="phoenix-qa-answer">
                              {turn.answer ? (
                                markdown ? (
                                  <div
                                    className="phoenix-qa-markdown"
                                    // biome-ignore lint/security/noDangerouslySetInnerHtml: rendered markdown is sanitized by DOMPurify
                                    dangerouslySetInnerHTML={{
                                      __html: markdown.render(turn.answer),
                                    }}
                                  />
                                ) : (
                                  <p className="phoenix-qa-plain">{turn.answer}</p>
                                )
                              ) : turn.status === 'RUNNING' && busy ? (
                                <p className="phoenix-qa-pending">
                                  {stageHint(stage) || '正在翻阅卷宗…'}
                                </p>
                              ) : turn.status === 'STOPPED' ? (
                                <p className="phoenix-qa-status">已停止本次思考。</p>
                              ) : (
                                <p className="phoenix-qa-status">未能生成回答。</p>
                              )}
                            </div>
                          </div>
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
