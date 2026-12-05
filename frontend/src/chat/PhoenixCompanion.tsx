import { useEffect, useRef, useState } from 'react';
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
import chugsGif from './assets/phoenix/chugs.gif';
import coffeeGif from './assets/phoenix/coffee.gif';
import confidentGif from './assets/phoenix/confident.gif';
import deskSlamGif from './assets/phoenix/desk-slam.gif';
import documentGif from './assets/phoenix/document.gif';
import headShakeGif from './assets/phoenix/head-shake.gif';
import noddingGif from './assets/phoenix/nodding.gif';
import normalGif from './assets/phoenix/normal.gif';
import pointingGif from './assets/phoenix/pointing.gif';
import sheepishGif from './assets/phoenix/sheepish.gif';
import sweatingGif from './assets/phoenix/sweating.gif';
import thinkingGif from './assets/phoenix/thinking.gif';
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
  normal: normalGif,
  document: documentGif,
  thinking: thinkingGif,
  'desk-slam': deskSlamGif,
  pointing: pointingGif,
  sweating: sweatingGif,
  confident: confidentGif,
  sheepish: sheepishGif,
  'head-shake': headShakeGif,
  nodding: noddingGif,
  coffee: coffeeGif,
  chugs: chugsGif,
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

type Props = {
  gid: number;
  groupTitle: string;
};

export default function PhoenixCompanion({ gid, groupTitle }: Props) {
  const [idlePose, setIdlePose] = useState<PhoenixPose>('normal');
  const [reactionPose, setReactionPose] = useState<PhoenixPose | null>(null);
  const [stage, setStage] = useState<QaStage>('idle');
  const [open, setOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [configOpen, setConfigOpen] = useState(false);
  const [unreadDone, setUnreadDone] = useState(false);

  const [agents, setAgents] = useState<GroupQaAgent[]>([]);
  const [agentsLoaded, setAgentsLoaded] = useState(false);
  const [selectedAgentId, setSelectedAgentId] = useState('');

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
  const [draft, setDraft] = useState('');
  const [errorText, setErrorText] = useState('');
  const [markdown, setMarkdown] = useState<Markdown | null>(null);

  const dialogRef = useRef<HTMLDialogElement>(null);
  const lastRandomRef = useRef<PhoenixPose | null>(null);
  const reactionTimersRef = useRef<number[]>([]);
  const streamControllerRef = useRef<AbortController | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const openRef = useRef(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  openRef.current = open;
  sessionIdRef.current = sessionId;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const handleClose = () => {
      setOpen(false);
    };
    dialog.addEventListener('close', handleClose);
    return () => dialog.removeEventListener('close', handleClose);
  }, []);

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
    setConfigOpen(false);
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
        setAgents(list);
        setAgentsLoaded(true);
        setSelectedAgentId((current) =>
          list.some((item) => item.id === current) ? current : (list[0]?.id ?? ''),
        );
      })
      .catch(() => {
        if (active) setAgentsLoaded(true);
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

    return () => {
      active = false;
      controller.abort();
    };
  }, [open, gid]);

  useEffect(() => {
    if (!open || configOpen) return;
    const body = bodyRef.current;
    if (body) body.scrollTop = body.scrollHeight;
  }, [open, configOpen, turns.length, errorText]);

  const busy = stage !== 'idle';
  const selectedAgent = agents.find((item) => item.id === selectedAgentId) ?? null;
  const hasAgent = selectedAgent !== null;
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
      if (detail.agentId && agents.some((item) => item.id === detail.agentId)) {
        setSelectedAgentId(detail.agentId);
      }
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
    setConfigOpen(false);
    inputRef.current?.focus();
  }

  function handleAgentChange(nextId: string) {
    setSelectedAgentId(nextId);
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
    }
  }

  function handleAgentDeleted(id: string) {
    setAgents((prev) => {
      const remaining = prev.filter((item) => item.id !== id);
      if (selectedAgentId === id) {
        const fallbackId = remaining[0]?.id ?? '';
        setSelectedAgentId(fallbackId);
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

  async function handleSend() {
    const question = draft.trim();
    if (!question || busy || !selectedAgent) return;

    clearTimerList(reactionTimersRef.current);
    setReactionPose(null);
    setErrorText('');
    setConfigOpen(false);
    setDraft('');
    setStage('thinking');

    const effectiveModel = sessionId ? sessionModel : selectedAgent.model;
    const effectiveEffort = sessionId ? sessionEffort : selectedAgent.effort;
    const localTurnId = -Date.now();
    setTurns((prev) => [
      ...prev,
      {
        id: localTurnId,
        question,
        answer: '',
        model: effectiveModel,
        effort: effectiveEffort,
        status: 'RUNNING',
        createdAt: Date.now(),
      },
    ]);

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
        sessionIdRef.current,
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

  const sessionLocked = sessionId !== null;
  const sessionAgentMissing =
    sessionLocked && Boolean(sessionAgentId) && !agents.some((item) => item.id === sessionAgentId);
  const canAsk = hasAgent && !sessionAgentMissing;
  const displayModel = sessionLocked ? sessionModel : (selectedAgent?.model ?? '');
  const displayEffort = sessionLocked ? sessionEffort : (selectedAgent?.effort ?? '');
  const activeSession =
    recentSessions.find((item) => item.id === sessionId) ??
    historySessions.find((item) => item.id === sessionId) ??
    null;
  const headerSubtitle = configOpen ? '智能体配置' : activeSession ? activeSession.title : '';

  return (
    <div className="phoenix-companion" data-pose={activePose} data-stage={stage}>
      <dialog
        ref={dialogRef}
        className="phoenix-qa-dialog"
        aria-labelledby="phoenix-qa-title"
        onClick={(event) => {
          if (event.target === dialogRef.current) setOpen(false);
        }}
      >
        <div className="phoenix-qa-window">
          <header className="phoenix-qa-titlebar">
            <h2 id="phoenix-qa-title">
              {headerSubtitle
                ? `成步堂龙一 · ${groupTitle} / ${headerSubtitle}`
                : `成步堂龙一 · ${groupTitle}`}
            </h2>
            {busy && <span className="phoenix-qa-title-stage">{stageHint(stage)}</span>}
            <div className="phoenix-qa-title-controls">
              <button
                type="button"
                className="phoenix-qa-sidebar-toggle"
                aria-label={sidebarOpen ? '收起会话栏' : '展开会话栏'}
                aria-pressed={sidebarOpen}
                onClick={() => setSidebarOpen((value) => !value)}
              />
              <button
                type="button"
                className="phoenix-qa-close"
                aria-label="关闭"
                onClick={() => setOpen(false)}
              />
            </div>
          </header>

          <div className={`phoenix-qa-layout${sidebarOpen ? '' : ' sidebar-hidden'}`}>
            {sidebarOpen && (
              <PhoenixSessionSidebar
                busy={busy}
                configOpen={configOpen}
                agentCount={agents.length}
                sessionId={sessionId}
                recentSessions={recentSessions}
                recentLoading={recentLoading}
                historyOpen={historyOpen}
                historySessions={historySessions}
                historyHasMore={historyHasMore}
                historyTotal={historyTotal}
                historyLoading={historyLoading}
                onNewSession={handleNewSession}
                onSelectSession={(id) => {
                  void handleSelectSession(id);
                }}
                onToggleHistory={handleToggleHistory}
                onLoadMoreHistory={() => {
                  void loadHistorySessions(historyPage + 1, true);
                }}
                onToggleConfig={() => setConfigOpen((value) => !value)}
              />
            )}

            <div className="phoenix-qa-main">
              {configOpen ? (
                <PhoenixAgentConfigView
                  agents={agents}
                  selectedAgentId={selectedAgentId}
                  onSelectAgent={handleAgentChange}
                  onAgentSaved={handleAgentSaved}
                  onAgentDeleted={handleAgentDeleted}
                  onBack={() => setConfigOpen(false)}
                />
              ) : (
                <div className="phoenix-qa-chat-view">
                  <div className="phoenix-qa-body" ref={bodyRef}>
                    <div className="phoenix-qa-thread">
                      {agentsLoaded && !hasAgent ? (
                        <div className="phoenix-qa-unconfigured">
                          <p>尚未配置任何智能体，请先添加配置后再使用群聊问答功能。</p>
                          <button
                            type="button"
                            className="phoenix-qa-send"
                            onClick={() => setConfigOpen(true)}
                          >
                            立即配置
                          </button>
                        </div>
                      ) : turns.length === 0 ? (
                        <div className="phoenix-qa-welcome">
                          <img
                            className="phoenix-qa-welcome-sprite"
                            src={POSE_ASSETS[activePose]}
                            alt=""
                            draggable={false}
                          />
                          <strong>向成步堂龙一提问</strong>
                          <p>
                            {`问我关于「${groupTitle}」的任何问题，例如：最近三天群里发生了什么新鲜事？`}
                          </p>
                        </div>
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

                  <footer className="phoenix-qa-footer">
                    <div className="phoenix-qa-composer">
                      <textarea
                        ref={inputRef}
                        className="phoenix-qa-input"
                        rows={2}
                        value={draft}
                        placeholder={
                          sessionAgentMissing
                            ? '该会话原智能体配置已删除，请点击「新对话」重新提问'
                            : hasAgent
                              ? '向成步堂提问…（Enter 发送，Shift+Enter 换行）'
                              : '请先在左侧「配置」中添加智能体'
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
                      <div className="phoenix-qa-composer-bar">
                        <span className="phoenix-qa-composer-hint">
                          {sessionLocked
                            ? `${displayModel || '默认模型'}${displayEffort ? ` · ${displayEffort}` : ''}（会话已锁定）`
                            : selectedAgent
                              ? `${displayModel || '默认模型'}${displayEffort ? ` · ${displayEffort}` : ''}`
                              : '未配置智能体'}
                        </span>
                        <div className="phoenix-qa-composer-actions">
                          {agents.length > 0 && (
                            <select
                              className="phoenix-qa-agent-select"
                              aria-label="选择智能体配置"
                              value={
                                sessionLocked && sessionAgentId ? sessionAgentId : selectedAgentId
                              }
                              disabled={busy || sessionLocked}
                              onChange={(event) => handleAgentChange(event.target.value)}
                            >
                              {agents.map((item) => (
                                <option key={item.id} value={item.id}>
                                  {item.name}
                                </option>
                              ))}
                            </select>
                          )}
                          {busy ? (
                            <button
                              type="button"
                              className="phoenix-qa-stop"
                              onClick={() => {
                                void handleStop();
                              }}
                            >
                              停止
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="phoenix-qa-send"
                              disabled={!canAsk || !draft.trim()}
                              onClick={() => {
                                void handleSend();
                              }}
                            >
                              提问
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  </footer>
                </div>
              )}
            </div>
          </div>
        </div>
      </dialog>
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
