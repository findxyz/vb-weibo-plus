import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo, useRef, useState } from 'react';
import weiboLogo from '../shared/assets/weibo-logo.svg';
import {
  useAbortController,
  useDesktopWindow,
  useQrImagePoll,
  useWindowEvent,
} from '../shared/runtime';
import { STORAGE_KEYS } from '../shared/storage-keys';
import AnalysisDialog from './AnalysisDialog';
import Avatar from './Avatar';
import {
  type ChatGroup,
  type ChatMessage,
  fetchGroups,
  fetchLoginStatus,
  HttpError,
  setGroupAutoCapture,
  startQrLogin as requestQrLogin,
} from './api';
import ChatReleaseButton from './ChatReleaseButton';
import Composer from './Composer';
import { groupMemberCount, groupName } from './display';
import DreamLauncher from './DreamLauncher';
import GroupList from './GroupList';
import HistoryDialog from './HistoryDialog';
import MessageList from './MessageList';
import { buildReplyTarget, type ReplyTarget } from './message-reply';
import PhoenixCompanion, {
  type PhoenixCompanionHandle,
  type PhoenixQaAvailability,
} from './PhoenixCompanion';

const EMPTY_ADMIN_SET: ReadonlySet<number> = new Set();

export default function ChatPage() {
  const queryClient = useQueryClient();
  const [loginExpired, setLoginExpired] = useState(false);
  const [qrPending, setQrPending] = useState(false);
  const [qrStarted, setQrStarted] = useState(false);
  const [qrError, setQrError] = useState('');
  const loginVersionRef = useRef(0);
  const groupFailuresRef = useRef(0);
  const qrPendingRef = useRef(false);
  const qrTask = useAbortController();

  const markLoginExpired = useCallback(() => {
    loginVersionRef.current += 1;
    setLoginExpired(true);
  }, []);

  const loginStatusQuery = useQuery({
    queryKey: ['chat', 'login-status'],
    queryFn: async ({ signal }) => {
      const version = loginVersionRef.current;
      const result = await fetchLoginStatus(signal);
      if (signal.aborted || qrPendingRef.current || version !== loginVersionRef.current) {
        return { valid: true, stale: true };
      }
      setLoginExpired(result.valid !== true);
      return { valid: result.valid === true, stale: false };
    },
    staleTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchInterval: qrPending ? false : 180_000,
    refetchIntervalInBackground: false,
  });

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

  useWindowEvent(
    'focus',
    () => {
      if (!loginExpired) void refetch();
    },
    !loginExpired,
  );

  const [savedGid, setSavedGid] = useState<number | null>(() => {
    const saved = Number(localStorage.getItem(STORAGE_KEYS.CHAT_LAST_GROUP));
    return Number.isSafeInteger(saved) && saved > 0 ? saved : null;
  });
  const selectedGroup = useMemo(() => {
    if (!groups.length) return null;
    if (savedGid != null) {
      const matched = groups.find((group) => group.gid === savedGid);
      if (matched) return matched;
    }
    return groups[0];
  }, [groups, savedGid]);
  const selectedGid = selectedGroup?.gid ?? savedGid;

  const [reloadToken, setReloadToken] = useState(0);
  const [authRecoveryToken, setAuthRecoveryToken] = useState(0);
  const selectedGidRef = useRef(selectedGid);
  selectedGidRef.current = selectedGid;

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

  const [replyState, setReplyState] = useState<{ gid: number | null; target: ReplyTarget } | null>(
    null,
  );
  const replyTarget = replyState && replyState.gid === selectedGid ? replyState.target : null;
  const handleReplyMessage = useCallback((message: ChatMessage) => {
    const target = buildReplyTarget(message);
    if (target) setReplyState({ gid: selectedGidRef.current, target });
  }, []);
  const handleCancelReply = useCallback(() => {
    setReplyState(null);
  }, []);

  const [immersive, setImmersive] = useState(
    () => localStorage.getItem(STORAGE_KEYS.CHAT_IMMERSIVE) === '1',
  );

  const title = selectedGroup ? `微博群聊 - ${groupName(selectedGroup)}` : '微博群聊';

  const [sizeTracker, setSizeTracker] = useState<{
    gid: number;
    count: number;
    flashNonce: number;
  } | null>(null);
  if (selectedGroup && typeof selectedGroup.messageCount === 'number') {
    if (!sizeTracker || sizeTracker.gid !== selectedGroup.gid) {
      setSizeTracker({
        gid: selectedGroup.gid,
        count: selectedGroup.messageCount,
        flashNonce: 0,
      });
    } else if (sizeTracker.count !== selectedGroup.messageCount) {
      setSizeTracker({
        gid: selectedGroup.gid,
        count: selectedGroup.messageCount,
        flashNonce: sizeTracker.flashNonce + 1,
      });
    }
  }
  const flashNonce =
    sizeTracker && selectedGroup && sizeTracker.gid === selectedGroup.gid
      ? sizeTracker.flashNonce
      : 0;

  const [pendingAutoCaptureGids, setPendingAutoCaptureGids] = useState<Set<number>>(
    () => new Set(),
  );
  const [autoCaptureError, setAutoCaptureError] = useState<{ gid: number; message: string } | null>(
    null,
  );
  const pendingAutoCaptureRef = useRef<Set<number>>(new Set());

  const selectGroup = useCallback((gid: number) => {
    localStorage.setItem(STORAGE_KEYS.CHAT_LAST_GROUP, String(gid));
    setHistoryOpen(false);
    setAnalysisOpen(false);
    setAutoCaptureError(null);
    setReplyState(null);
    setSavedGid(gid);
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

  const adminsKey = selectedGroup?.admins?.length ? selectedGroup.admins.join(',') : '';
  const adminIds = useMemo<ReadonlySet<number>>(
    () => (adminsKey ? new Set(adminsKey.split(',').map(Number)) : EMPTY_ADMIN_SET),
    [adminsKey],
  );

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

  const qrPoll = useQrImagePoll(qrPending);

  const startQrLogin = useCallback(async () => {
    if (qrPendingRef.current) return;
    qrPendingRef.current = true;
    setQrPending(true);
    setQrStarted(true);
    setQrError('');
    const controller = qrTask.start();
    try {
      await requestQrLogin(controller.signal);
      loginVersionRef.current += 1;
      setLoginExpired(false);
      setQrStarted(false);
      await refetch();
      setAuthRecoveryToken((token) => token + 1);
      void queryClient.refetchQueries({
        predicate: (query) =>
          query.queryKey[0] === 'chat' &&
          (query.queryKey[1] === 'weibo-cover' || query.queryKey[1] === 'weibo-text') &&
          query.state.status === 'error',
      });
      void loginStatusQuery.refetch();
    } catch {
      if (!controller.signal.aborted) setQrError('扫码登录失败，请重新扫码。');
    } finally {
      qrPendingRef.current = false;
      setQrPending(false);
    }
  }, [loginStatusQuery, qrTask, queryClient, refetch]);

  const qrImage = qrPending ? qrPoll.src : '';
  const qrLoading = qrPending
    ? qrPoll.loading || '正在获取二维码…'
    : qrStarted && !qrImage
      ? '暂无二维码'
      : '';

  const groupListFooter = useMemo(
    () => (
      <div className="groups-footer">
        {loginExpired ? (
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
        ) : null}
        <ChatReleaseButton />
      </div>
    ),
    [loginExpired, qrError, qrImage, qrLoading, qrPending, startQrLogin],
  );

  const desktop = useDesktopWindow(title);

  return (
    <div
      className={desktop.isDesktop ? 'app desktop-window' : 'app'}
      data-maximized={desktop.isDesktop && desktop.maximized ? 'true' : undefined}
    >
      <title>{title}</title>
      <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
      <header
        className="titlebar"
        onMouseDown={desktop.isDesktop ? desktop.onTitlebarMouseDown : undefined}
      >
        {desktop.isDesktop && !desktop.maximized && (
          <span
            className="desktop-resize-top"
            aria-hidden="true"
            onMouseDown={desktop.onResizeTopMouseDown}
          />
        )}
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
            onClick={() => {
              setImmersive((value) => {
                const next = !value;
                localStorage.setItem(STORAGE_KEYS.CHAT_IMMERSIVE, next ? '1' : '0');
                return next;
              });
            }}
          />
          <a
            className="window-control toggle"
            href="/post/index.html"
            aria-label="切换到本地微博"
            title="切换到本地微博"
          />
          {desktop.isDesktop && (
            <>
              <span className="titlebar-divider" aria-hidden="true" />
              <button
                type="button"
                className="window-control minimize"
                aria-label="最小化"
                title="最小化"
                onClick={desktop.minimize}
              />
              <button
                type="button"
                className={desktop.maximized ? 'window-control restore' : 'window-control maximize'}
                aria-label={desktop.maximized ? '还原' : '最大化'}
                title={desktop.maximized ? '还原' : '最大化'}
                onClick={desktop.toggleMaximize}
              />
              <button
                type="button"
                className="window-control close"
                aria-label="关闭"
                title="关闭"
                onClick={desktop.close}
              />
            </>
          )}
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
          footer={groupListFooter}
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
                adminIds={adminIds}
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
        gid={historyOpen ? (selectedGroup?.gid ?? null) : null}
        group={historyOpen ? selectedGroup : null}
        admins={adminIds}
        open={historyOpen}
        onClose={handleCloseHistory}
        onAuthExpired={markLoginExpired}
      />
      <AnalysisDialog
        gid={analysisOpen ? (selectedGroup?.gid ?? null) : null}
        group={analysisOpen ? selectedGroup : null}
        open={analysisOpen}
        onClose={handleCloseAnalysis}
        onAuthExpired={markLoginExpired}
      />
      <DreamLauncher gid={selectedGroup?.gid ?? null} />
    </div>
  );
}
