import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { STORAGE_KEYS } from '../shared/storage-keys';
import Avatar from './Avatar';
import AnalysisDialog from './AnalysisDialog';
import ChatReleaseButton from './ChatReleaseButton';
import Composer from './Composer';
import DreamLauncher from './DreamLauncher';
import GroupList from './GroupList';
import HistoryDialog from './HistoryDialog';
import MessageList from './MessageList';
import PhoenixCompanion, {
  type PhoenixCompanionHandle,
  type PhoenixQaAvailability,
} from './PhoenixCompanion';
import {
  type ChatGroup,
  type ChatMessage,
  fetchGroups,
  fetchLoginStatus,
  HttpError,
  setGroupAutoCapture,
  startQrLogin as requestQrLogin,
} from './api';
import { buildReplyTarget, type ReplyTarget } from './message-reply';
import { groupMemberCount, groupName } from './display';
import weiboLogo from '../shared/assets/weibo-logo.svg';

const EMPTY_ADMINS: number[] = [];

export default function ChatPage() {
  const queryClient = useQueryClient();
  const [loginExpired, setLoginExpired] = useState(false);
  const loginVersionRef = useRef(0);
  const groupFailuresRef = useRef(0);
  const markLoginExpired = useCallback(() => {
    loginVersionRef.current += 1;
    setLoginExpired(true);
  }, []);
  const groupsQuery = useQuery({
    queryKey: ['chat', 'groups'],
    queryFn: async ({ signal }) => {
      try {
        const result = await fetchGroups(signal);
        groupFailuresRef.current = 0;
        return result;
      } catch (error) {
        if (!signal.aborted) {
          groupFailuresRef.current = Math.min(groupFailuresRef.current + 1, 5);
          if (error instanceof HttpError && error.status === 401) markLoginExpired();
        }
        throw error;
      }
    },
    staleTime: Infinity,
    refetchOnMount: false,
    refetchInterval: () =>
      loginExpired ? false : Math.min(1000 * 2 ** groupFailuresRef.current, 30000),
    refetchIntervalInBackground: false,
  });
  const { refetch } = groupsQuery;
  const groups = groupsQuery.data ?? [];

  useEffect(() => {
    const onFocus = () => {
      if (!loginExpired) void refetch();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refetch, loginExpired]);

  const [selectedGid, setSelectedGid] = useState<number | null>(() => {
    const saved = Number(localStorage.getItem(STORAGE_KEYS.CHAT_LAST_GROUP));
    return Number.isSafeInteger(saved) && saved > 0 ? saved : null;
  });
  const [reloadToken, setReloadToken] = useState(0);
  const [authRecoveryToken, setAuthRecoveryToken] = useState(0);
  const selectedGidRef = useRef(selectedGid);
  useLayoutEffect(() => {
    selectedGidRef.current = selectedGid;
  }, [selectedGid]);
  const [refreshToken, setRefreshToken] = useState(0);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [analysisOpen, setAnalysisOpen] = useState(false);
  const handleOpenHistory = useCallback(() => setHistoryOpen(true), []);
  const handleCloseHistory = useCallback(() => setHistoryOpen(false), []);
  const handleOpenAnalysis = useCallback(() => setAnalysisOpen(true), []);
  const handleCloseAnalysis = useCallback(() => setAnalysisOpen(false), []);
  const handleMessageSent = useCallback((gid: number) => {
    if (gid === selectedGidRef.current) setRefreshToken((value) => value + 1);
  }, []);
  const [qaAvailability, setQaAvailability] = useState<PhoenixQaAvailability>({
    busy: false,
    hasAgent: false,
  });
  const phoenixRef = useRef<PhoenixCompanionHandle>(null);
  const handleQaAvailabilityChange = useCallback((next: PhoenixQaAvailability) => {
    setQaAvailability((current) =>
      current.busy === next.busy && current.hasAgent === next.hasAgent ? current : next,
    );
  }, []);
  const handlePrepareAsk = useCallback(() => {
    phoenixRef.current?.ensureAgentsLoaded();
  }, []);
  const handleSubmitAsk = useCallback((question: string) => {
    phoenixRef.current?.askInNewSession(question);
  }, []);
  const [replyTarget, setReplyTarget] = useState<ReplyTarget | null>(null);
  const handleReplyMessage = useCallback((message: ChatMessage) => {
    const target = buildReplyTarget(message);
    if (target) setReplyTarget(target);
  }, []);
  const handleCancelReply = useCallback(() => {
    setReplyTarget(null);
  }, []);
  const [immersive, setImmersive] = useState(
    () => localStorage.getItem(STORAGE_KEYS.CHAT_IMMERSIVE) === '1',
  );
  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.CHAT_IMMERSIVE, immersive ? '1' : '0');
  }, [immersive]);
  const [qrPending, setQrPending] = useState(false);
  const [qrImage, setQrImage] = useState<string | null>(null);
  const [qrLoading, setQrLoading] = useState('');
  const [qrError, setQrError] = useState('');
  const qrPendingRef = useRef(false);
  const qrImageRef = useRef<string | null>(null);
  const qrTimerRef = useRef(0);
  const qrControllerRef = useRef<AbortController | null>(null);
  const statusControllerRef = useRef<AbortController | null>(null);
  const checkStatusRef = useRef<() => void>(() => {});

  useEffect(() => {
    const controller = new AbortController();
    statusControllerRef.current = controller;
    const check = async () => {
      const version = loginVersionRef.current;
      try {
        const result = await fetchLoginStatus(controller.signal);
        if (
          controller.signal.aborted ||
          qrPendingRef.current ||
          version !== loginVersionRef.current
        )
          return;
        setLoginExpired(result.valid !== true);
      } catch {}
    };
    checkStatusRef.current = () => {
      void check();
    };
    void check();
    const timer = window.setInterval(() => {
      if (!document.hidden && !qrPendingRef.current) void check();
    }, 180_000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, []);

  useEffect(
    () => () => {
      qrPendingRef.current = false;
      qrControllerRef.current?.abort();
      clearTimeout(qrTimerRef.current);
    },
    [],
  );

  useEffect(() => {
    if (!groups.length) return;
    if (selectedGid == null || !groups.some((group) => group.gid === selectedGid)) {
      setSelectedGid(groups[0].gid);
    }
  }, [groups, selectedGid]);

  useEffect(() => {
    setReplyTarget(null);
    if (selectedGid != null)
      localStorage.setItem(STORAGE_KEYS.CHAT_LAST_GROUP, String(selectedGid));
  }, [selectedGid]);

  const selectedGroup = groups.find((group) => group.gid === selectedGid) ?? null;
  const title = selectedGroup ? `微博群聊 - ${groupName(selectedGroup)}` : '微博群聊';

  const lastSizeRef = useRef<{ gid: number; count: number } | null>(null);
  const [flashNonce, setFlashNonce] = useState(0);
  useEffect(() => {
    if (!selectedGroup || typeof selectedGroup.messageCount !== 'number') return;
    const previous = lastSizeRef.current;
    lastSizeRef.current = { gid: selectedGroup.gid, count: selectedGroup.messageCount };
    if (!previous || previous.gid !== selectedGroup.gid) return;
    if (previous.count !== selectedGroup.messageCount) setFlashNonce((value) => value + 1);
  }, [selectedGroup]);

  useEffect(() => {
    document.title = title;
  }, [title]);

  const [pendingAutoCaptureGids, setPendingAutoCaptureGids] = useState<Set<number>>(
    () => new Set(),
  );
  const [autoCaptureError, setAutoCaptureError] = useState<{ gid: number; message: string } | null>(
    null,
  );
  const pendingAutoCaptureRef = useRef<Set<number>>(new Set());

  const selectGroup = useCallback((gid: number) => {
    setHistoryOpen(false);
    setAnalysisOpen(false);
    setAutoCaptureError(null);
    setReplyTarget(null);
    setSelectedGid(gid);
    setReloadToken((token) => token + 1);
  }, []);
  const handleRetryGroups = useCallback(() => {
    void refetch();
  }, [refetch]);

  async function toggleAutoCapture(gid: number, enabled: boolean) {
    if (pendingAutoCaptureRef.current.has(gid)) return;
    pendingAutoCaptureRef.current.add(gid);
    setPendingAutoCaptureGids(new Set(pendingAutoCaptureRef.current));
    setAutoCaptureError(null);
    try {
      const updated = await setGroupAutoCapture(gid, enabled);
      void queryClient.cancelQueries({ queryKey: ['chat', 'groups'] });
      queryClient.setQueryData<ChatGroup[]>(['chat', 'groups'], (current) =>
        current?.map((group) =>
          group.gid === updated.gid ? { ...group, autoCapture: updated.autoCapture } : group,
        ),
      );
    } catch (error) {
      if (selectedGidRef.current === gid) {
        const message =
          error instanceof HttpError && error.message
            ? error.message
            : '自动同步设置失败，请稍后重试。';
        setAutoCaptureError({ gid, message });
      }
    } finally {
      pendingAutoCaptureRef.current.delete(gid);
      setPendingAutoCaptureGids(new Set(pendingAutoCaptureRef.current));
    }
  }

  const memberMeta = selectedGroup ? groupMemberCount(selectedGroup) : '';
  const askEnabled = Boolean(selectedGroup && !immersive);
  const askDisabled = qaAvailability.busy || !qaAvailability.hasAgent;
  const askDisabledReason = qaAvailability.busy
    ? '成步堂正在思考中，请稍候。'
    : !qaAvailability.hasAgent
      ? '请先在成步堂中配置智能体。'
      : '';
  const messageCount =
    selectedGroup && typeof selectedGroup.messageCount === 'number'
      ? selectedGroup.messageCount
      : null;

  function stopQrTimers(clearImage: boolean) {
    clearTimeout(qrTimerRef.current);
    qrTimerRef.current = 0;
    if (clearImage) {
      qrImageRef.current = null;
      setQrImage(null);
      setQrLoading('');
    } else if (!qrImageRef.current) {
      setQrLoading('暂无二维码');
    }
  }

  function refreshQrImage() {
    const controller = qrControllerRef.current;
    const preload = new Image();
    preload.onload = () => {
      if (!qrPendingRef.current || controller !== qrControllerRef.current) return;
      qrImageRef.current = preload.src;
      setQrImage(preload.src);
      setQrLoading('');
      qrTimerRef.current = window.setTimeout(refreshQrImage, 10_000);
    };
    preload.onerror = () => {
      if (!qrPendingRef.current || controller !== qrControllerRef.current) return;
      qrTimerRef.current = window.setTimeout(refreshQrImage, qrImageRef.current ? 10_000 : 1000);
    };
    preload.src = `/weibo/login/qr/image?t=${Date.now()}`;
  }

  async function startQrLogin() {
    if (qrPendingRef.current) return;
    qrPendingRef.current = true;
    setQrPending(true);
    setQrError('');
    setQrLoading('正在获取二维码…');
    qrImageRef.current = null;
    setQrImage(null);
    qrTimerRef.current = window.setTimeout(refreshQrImage, 3000);
    const controller = new AbortController();
    qrControllerRef.current = controller;
    let succeeded = false;
    try {
      await requestQrLogin(controller.signal);
      succeeded = true;
      loginVersionRef.current += 1;
      setLoginExpired(false);
      await refetch();
      setAuthRecoveryToken((token) => token + 1);
      void queryClient.refetchQueries({
        predicate: (query) =>
          query.queryKey[0] === 'chat' &&
          (query.queryKey[1] === 'weibo-cover' || query.queryKey[1] === 'weibo-text') &&
          query.state.status === 'error',
      });
      checkStatusRef.current();
    } catch {
      if (!controller.signal.aborted) setQrError('扫码登录失败，请重新扫码。');
    } finally {
      qrPendingRef.current = false;
      setQrPending(false);
      stopQrTimers(succeeded);
    }
  }

  const loginPanel = loginExpired ? (
    <div className="login-expired" role="status">
      {qrImage ? (
        <img src={qrImage} alt="扫码登录二维码" />
      ) : (
        qrLoading && <div className="qr-loading">{qrLoading}</div>
      )}
      <span className="panel-state">登录已失效</span>
      {qrError && <span className="panel-state">{qrError}</span>}
      <button
        type="button"
        disabled={qrPending}
        onClick={() => {
          void startQrLogin();
        }}
      >
        {qrPending ? '📱 扫码中…' : '📱 扫码登录'}
      </button>
    </div>
  ) : null;

  return (
    <div className="app">
      <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
      <header className="titlebar">
        <span className="title-logo" aria-hidden="true">
          <img src={weiboLogo} alt="" />
        </span>
        <h1>{title}</h1>
        <div className="window-controls">
          <button
            type="button"
            className="window-control immersive"
            aria-pressed={immersive}
            aria-label={immersive ? '退出沉浸阅读' : '进入沉浸阅读'}
            title={immersive ? '退出沉浸阅读' : '进入沉浸阅读'}
            onClick={() => setImmersive((value) => !value)}
          />
          <a
            className="window-control toggle"
            href="/post/index.html"
            aria-label="切换到本地微博"
            title="切换到本地微博"
          />
        </div>
      </header>
      <div className="workspace">
        <GroupList
          groups={groups}
          selectedGid={selectedGid}
          pending={groupsQuery.isPending}
          failed={groupsQuery.isError && !groupsQuery.data}
          onSelect={selectGroup}
          onRetry={handleRetryGroups}
          footer={
            <div className="groups-footer">
              {loginPanel}
              <ChatReleaseButton />
            </div>
          }
        />
        <section className={`conversation${immersive ? ' immersive' : ''}`}>
          {selectedGroup ? (
            <header className="group-header">
              <Avatar
                className="main-group-avatar"
                name={selectedGroup.name}
                avatar={selectedGroup.avatar}
              />
              <div className="group-summary">
                <div className="group-title-line">
                  <h2>{groupName(selectedGroup)}</h2>
                </div>
                <div className="group-number-line">
                  <p className="group-number">群号：{selectedGroup.gid}</p>
                  <div className="group-header-actions">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={selectedGroup.autoCapture}
                      title="开启后后台自动拉取新消息"
                      className="auto-capture-switch"
                      disabled={pendingAutoCaptureGids.has(selectedGroup.gid)}
                      onClick={() => {
                        void toggleAutoCapture(selectedGroup.gid, !selectedGroup.autoCapture);
                      }}
                    >
                      <span className="auto-capture-label">自动同步</span>
                      <span className="auto-capture-track" aria-hidden="true">
                        <span className="auto-capture-thumb" />
                      </span>
                    </button>
                    {autoCaptureError?.gid === selectedGroup.gid && (
                      <p className="auto-capture-error" role="alert">
                        {autoCaptureError.message}
                      </p>
                    )}
                  </div>
                </div>
                <p className="group-size">
                  {memberMeta}
                  {messageCount != null && (
                    <>
                      {' + '}
                      <span
                        key={flashNonce}
                        className={`current-message-count${flashNonce ? ' size-flash' : ''}`}
                      >
                        {messageCount}
                      </span>
                      {' 条消息'}
                    </>
                  )}
                </p>
              </div>
            </header>
          ) : (
            <header className="group-header empty-header">
              <p className="group-number">
                {groupsQuery.isPending ? '正在加载群聊……' : '选择左侧群聊查看消息'}
              </p>
            </header>
          )}
          <div className="messages-shell">
            {selectedGroup ? (
              <MessageList
                key={`${selectedGroup.gid}-${reloadToken}`}
                gid={selectedGroup.gid}
                admins={selectedGroup.admins ?? EMPTY_ADMINS}
                refreshToken={refreshToken}
                authRecoveryToken={authRecoveryToken}
                pollingEnabled={!loginExpired}
                onAuthExpired={markLoginExpired}
                askEnabled={askEnabled}
                askDisabled={askDisabled}
                askDisabledReason={askDisabledReason}
                onPrepareAsk={handlePrepareAsk}
                onSubmitAsk={handleSubmitAsk}
                replyEnabled={askEnabled}
                onReply={handleReplyMessage}
              />
            ) : (
              <p className="messages-state">
                {groupsQuery.isPending ? '正在加载群聊……' : '暂无群聊。'}
              </p>
            )}
            {selectedGroup && !immersive && (
              <PhoenixCompanion
                ref={phoenixRef}
                gid={selectedGroup.gid}
                groupTitle={groupName(selectedGroup)}
                onAvailabilityChange={handleQaAvailabilityChange}
              />
            )}
          </div>
          <Composer
            gid={selectedGroup?.gid ?? null}
            replyTarget={replyTarget}
            onCancelReply={handleCancelReply}
            onSent={handleMessageSent}
            onAuthExpired={markLoginExpired}
            onOpenHistory={handleOpenHistory}
            onOpenAnalysis={handleOpenAnalysis}
          />
        </section>
      </div>
      <HistoryDialog
        gid={selectedGroup?.gid ?? null}
        group={selectedGroup}
        open={historyOpen}
        onClose={handleCloseHistory}
        onAuthExpired={markLoginExpired}
      />
      <AnalysisDialog
        gid={selectedGroup?.gid ?? null}
        group={selectedGroup}
        open={analysisOpen}
        onClose={handleCloseAnalysis}
        onAuthExpired={markLoginExpired}
      />
      <DreamLauncher gid={selectedGroup?.gid ?? null} />
    </div>
  );
}
