import type { GroupQaSessionSummary } from './api';
import { formatAgentMeta } from './PhoenixAgentConfigView';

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
  busy: boolean;
  configOpen: boolean;
  agentCount: number;
  sessionId: string | null;
  recentSessions: GroupQaSessionSummary[];
  recentLoading: boolean;
  historyOpen: boolean;
  historySessions: GroupQaSessionSummary[];
  historyHasMore: boolean;
  historyTotal: number | null;
  historyLoading: boolean;
  onNewSession: () => void;
  onSelectSession: (id: string) => void;
  onToggleHistory: () => void;
  onLoadMoreHistory: () => void;
  onToggleConfig: () => void;
};

export default function PhoenixSessionSidebar({
  busy,
  configOpen,
  agentCount,
  sessionId,
  recentSessions,
  recentLoading,
  historyOpen,
  historySessions,
  historyHasMore,
  historyTotal,
  historyLoading,
  onNewSession,
  onSelectSession,
  onToggleHistory,
  onLoadMoreHistory,
  onToggleConfig,
}: Props) {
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
            {formatAgentMeta(item.provider, item.model, item.effort)}
          </span>
        </button>
      </div>
    );
  }

  return (
    <aside className="phoenix-qa-sidebar" aria-label="历史问答会话">
      <div className="phoenix-qa-sidebar-heading">
        <h3>问答会话</h3>
        <button type="button" className="phoenix-qa-tool" disabled={busy} onClick={onNewSession}>
          新对话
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

        <button
          type="button"
          className="phoenix-qa-history-toggle"
          aria-expanded={historyOpen}
          onClick={onToggleHistory}
        >
          <span>{historyTotal === null ? '历史会话' : `历史会话（${historyTotal}）`}</span>
          <span>{historyOpen ? '收起' : '展开'}</span>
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
                  className="phoenix-qa-load-more"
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

      <div className="phoenix-qa-sidebar-footer">
        <button
          type="button"
          className={`phoenix-qa-tool phoenix-qa-config-trigger${configOpen ? ' active' : ''}`}
          disabled={busy}
          onClick={onToggleConfig}
        >
          <span>配置</span>
          <span className="phoenix-qa-config-badge">
            {agentCount > 0 ? `${agentCount} 个智能体` : '未配置'}
          </span>
        </button>
      </div>
    </aside>
  );
}
