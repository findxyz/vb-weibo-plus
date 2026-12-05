import type { GroupQaAgent, GroupQaSessionSummary } from './api';

function formatSessionMeta(agentName: string | undefined, model: string, effort: string): string {
  const parts: string[] = [];
  if (agentName) parts.push(agentName);
  parts.push(model || '默认模型');
  if (effort) parts.push(effort);
  return parts.join(' · ');
}

function formatSessionTime(timestamp: number): string {
  if (!timestamp) return '';
  const date = new Date(timestamp);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hour = String(date.getHours()).padStart(2, '0');
  const minute = String(date.getMinutes()).padStart(2, '0');
  return `${month}-${day} ${hour}:${minute}`;
}

type Props = {
  agents: GroupQaAgent[];
  sessionId: string | null;
  recentSessions: GroupQaSessionSummary[];
  recentLoading: boolean;
  historyOpen: boolean;
  historySessions: GroupQaSessionSummary[];
  historyHasMore: boolean;
  historyTotal: number | null;
  historyLoading: boolean;
  onSelectSession: (id: string) => void;
  onToggleHistory: () => void;
  onLoadMoreHistory: () => void;
  onClose: () => void;
};

export default function PhoenixSessionSidebar({
  agents,
  sessionId,
  recentSessions,
  recentLoading,
  historyOpen,
  historySessions,
  historyHasMore,
  historyTotal,
  historyLoading,
  onSelectSession,
  onToggleHistory,
  onLoadMoreHistory,
  onClose,
}: Props) {
  const agentNames = new Map(agents.map((item) => [item.id, item.name]));

  function renderSessionRow(item: GroupQaSessionSummary) {
    return (
      <div
        key={item.id}
        className={`phoenix-qa-history-row${item.id === sessionId ? ' active' : ''}`}
      >
        <button
          type="button"
          className="phoenix-qa-history-select"
          onClick={() => onSelectSession(item.id)}
        >
          <span className="phoenix-qa-history-top">
            <span className="phoenix-qa-history-title">{item.title}</span>
            <span className="phoenix-qa-history-time">{formatSessionTime(item.updatedAt)}</span>
          </span>
          <span className="phoenix-qa-history-meta">
            {formatSessionMeta(agentNames.get(item.agentId), item.model, item.effort)}
          </span>
        </button>
      </div>
    );
  }

  return (
    <aside className="phoenix-qa-sidebar phoenix-qa-drawer" aria-label="历史问答会话">
      <div className="phoenix-qa-sidebar-heading">
        <h3>
          <span className="phoenix-qa-emoji" aria-hidden="true">
            📚
          </span>
          问答会话
        </h3>
        <button type="button" className="phoenix-qa-tool" onClick={onClose}>
          <span className="phoenix-qa-emoji" aria-hidden="true">
            ⬅️
          </span>
          收起
        </button>
      </div>

      <div className="phoenix-qa-session-list">
        <div className="phoenix-qa-section-label">近 3 天</div>
        {recentLoading && recentSessions.length === 0 && (
          <p className="phoenix-qa-empty">正在加载近期会话…</p>
        )}
        {!recentLoading && recentSessions.length === 0 && (
          <p className="phoenix-qa-empty">近 3 天暂无问答。</p>
        )}
        {recentSessions.map(renderSessionRow)}
      </div>

      <div className="phoenix-qa-history-dock">
        <button
          type="button"
          className="phoenix-qa-history-toggle"
          aria-expanded={historyOpen}
          onClick={onToggleHistory}
        >
          <span className="phoenix-qa-history-toggle-label">
            <span className="phoenix-qa-emoji" aria-hidden="true">
              📜
            </span>
            历史会话
          </span>
          <span className="phoenix-qa-history-count">{historyTotal ?? 0}</span>
        </button>

        {historyOpen && (
          <div className="phoenix-qa-history-archive">
            {historyLoading && historySessions.length === 0 && (
              <p className="phoenix-qa-empty">正在加载历史会话…</p>
            )}
            {!historyLoading && historySessions.length === 0 && (
              <p className="phoenix-qa-empty">暂无 3 天前的历史会话。</p>
            )}
            {historySessions.map(renderSessionRow)}
            {historyHasMore && (
              <div className="phoenix-qa-load-more-wrap">
                <button
                  type="button"
                  className="phoenix-qa-tool"
                  disabled={historyLoading}
                  onClick={onLoadMoreHistory}
                >
                  {historyLoading ? '加载中…' : '加载更多'}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
