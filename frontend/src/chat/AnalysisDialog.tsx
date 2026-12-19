import { memo, useCallback, useMemo, useRef, useState } from 'react';
import { shanghaiToday } from '../shared/date';
import {
  useAbortController,
  useDialogBackdropDismiss,
  useModalDialog,
  useTransientState,
} from '../shared/runtime';
import {
  fetchAnalyses,
  fetchAnalysis,
  HttpError,
  streamAnalysis,
  type AnalysisPage,
  type AnalysisView,
  type ChatGroup,
} from './api';
import { groupName } from './display';
import { loadMarkdown, type Markdown } from './markdown';

const PAGE_SIZE = 20;
const DEFAULT_PROMPT = '请总结今天群聊的主要讨论话题和参与者';

function friendlyError(message: string) {
  const match = message.match(/\{[\s\S]*\}/);
  if (!match) return message;
  try {
    const detail = JSON.parse(match[0])?.error?.message;
    return detail ? message.slice(0, match.index) + detail : message;
  } catch {
    return message;
  }
}

type Props = {
  gid: number | null;
  group: ChatGroup | null;
  open: boolean;
  onClose: () => void;
  onAuthExpired: () => void;
};

function AnalysisDialog({ gid, group, open, onClose, onAuthExpired }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const task = useAbortController();
  const versionRef = useRef(0);
  const [date, setDate] = useState('');
  const [prompt, setPrompt] = useState(DEFAULT_PROMPT);
  const [screen, setScreen] = useState<'list' | 'detail'>('list');
  const [page, setPage] = useState(1);
  const [list, setList] = useState<AnalysisPage | null>(null);
  const [selected, setSelected] = useState<AnalysisView | null>(null);
  const [streamed, setStreamed] = useState('');
  const [analyzing, setAnalyzing] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [markdown, setMarkdown] = useState<Markdown | null>(null);
  const [copyIcon, showCopyIcon] = useTransientState('📋', 1500);

  const loadList = useCallback(
    async (nextPage: number, version = versionRef.current) => {
      if (gid == null) return;
      const controller = task.start();
      setPage(nextPage);
      setScreen('list');
      setFeedback('');
      try {
        const pageData = await fetchAnalyses(gid, nextPage, PAGE_SIZE, controller.signal);
        if (controller.signal.aborted || version !== versionRef.current) return;
        setList(pageData);
        setFeedback('');
        if (!pageData.items.length) setFeedback('暂无历史分析记录。');
      } catch (error) {
        if (controller.signal.aborted || version !== versionRef.current) return;
        if (error instanceof HttpError && error.status === 401) onAuthExpired();
        setList(null);
        setFeedback('查询历史分析失败，请稍后重试。');
      }
    },
    [gid, onAuthExpired, task],
  );

  const handleOpen = useCallback(() => {
    const version = ++versionRef.current;
    task.abort();
    setDate(shanghaiToday());
    setPrompt(DEFAULT_PROMPT);
    setScreen('list');
    setPage(1);
    setList(null);
    setSelected(null);
    setStreamed('');
    setAnalyzing(false);
    setDetailLoading(false);
    setFeedback('');
    setMarkdown(null);
    void loadMarkdown()
      .then((libs) => {
        if (version === versionRef.current) setMarkdown(libs);
      })
      .catch(() => {});
    void loadList(1, version);
  }, [loadList, task]);

  useModalDialog(dialogRef, open, handleOpen);

  function handleDialogClose() {
    versionRef.current += 1;
    task.abort();
    onClose();
  }

  async function openDetail(id: number) {
    const version = versionRef.current;
    const controller = task.start();
    setScreen('detail');
    setSelected(null);
    setStreamed('');
    setDetailLoading(true);
    setFeedback('');
    try {
      const libs = await loadMarkdown();
      if (version === versionRef.current) setMarkdown(libs);
      const view = await fetchAnalysis(id, controller.signal);
      if (controller.signal.aborted || version !== versionRef.current) return;
      setSelected(view);
    } catch (error) {
      if (controller.signal.aborted || version !== versionRef.current) return;
      if (error instanceof HttpError && error.status === 401) onAuthExpired();
      setFeedback('加载分析详情失败。');
    } finally {
      if (version === versionRef.current) setDetailLoading(false);
    }
  }

  function backToList() {
    versionRef.current += 1;
    task.abort();
    setSelected(null);
    setStreamed('');
    setFeedback('');
    void loadList(page);
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (gid == null || analyzing) return;
    const version = ++versionRef.current;
    const controller = task.start();
    setScreen('detail');
    setSelected(null);
    setStreamed('');
    setDetailLoading(false);
    setFeedback('');
    setAnalyzing(true);
    let buffer = '';
    let timer = 0;
    const flush = () => {
      timer = 0;
      if (version === versionRef.current) setStreamed(buffer);
    };
    try {
      const libs = await loadMarkdown();
      if (version === versionRef.current) setMarkdown(libs);
      const view = await streamAnalysis(gid, date, prompt, controller.signal, (delta) => {
        buffer += delta;
        if (!timer) timer = window.setTimeout(flush, 250);
      });
      if (timer) window.clearTimeout(timer);
      timer = 0;
      if (version !== versionRef.current) return;
      setStreamed(buffer);
      if (view) {
        setSelected(view);
        setStreamed('');
      } else {
        setFeedback('分析完成。');
      }
    } catch (error) {
      if (version !== versionRef.current) return;
      if (error instanceof HttpError && error.status === 401) onAuthExpired();
      const message = error instanceof Error ? error.message : String(error);
      setFeedback(`分析失败：${friendlyError(message)}`);
    } finally {
      if (timer) window.clearTimeout(timer);
      if (version === versionRef.current) setAnalyzing(false);
    }
  }

  function download() {
    if (!selected) return;
    const header =
      `# 群聊分析报告\n\n- 分析日期：${selected.date}\n- 分析条数：${selected.messageCount} 条\n` +
      `- 分析时间：${selected.createdAt}\n- 提示词：${selected.prompt}\n\n---\n\n`;
    const blob = new Blob([header + selected.result], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `群聊分析_${selected.createdAt.replace(/[: ]/g, '-')}.md`;
    link.click();
    URL.revokeObjectURL(url);
  }

  async function copyPrompt() {
    if (!selected) return;
    try {
      await navigator.clipboard.writeText(selected.prompt);
      showCopyIcon('✅');
    } catch {
      showCopyIcon('❌');
    }
  }

  const pageCount = list ? Math.max(1, Math.ceil(list.total / PAGE_SIZE)) : 1;
  const title = `群聊分析${group ? ` - ${groupName(group)}` : ''}`;
  const rendered = selected ? selected.result : streamed;
  const renderedHtml = useMemo(
    () => (rendered && markdown ? markdown.render(rendered) : ''),
    [markdown, rendered],
  );

  function requestClose() {
    const dialog = dialogRef.current;
    if (dialog?.open) {
      dialog.close();
    } else {
      handleDialogClose();
    }
  }

  const backdropDismiss = useDialogBackdropDismiss(requestClose);

  return (
    <dialog
      ref={dialogRef}
      className="analysis-dialog"
      aria-labelledby="analysis-title"
      {...backdropDismiss}
      onClose={handleDialogClose}
    >
      {open && (
        <div className="analysis-window">
          <header className="analysis-titlebar">
            <span aria-hidden="true">🤖</span>
            <h2 id="analysis-title">{title}</h2>
            <button
              type="button"
              className="analysis-close"
              aria-label="关闭群聊分析"
              onClick={requestClose}
            />
          </header>
          <div className="analysis-layout">
            <form className="analysis-filters" autoComplete="off" onSubmit={submit}>
              <h3>分析条件</h3>
              <label htmlFor="analysis-date">分析日期</label>
              <input
                id="analysis-date"
                type="date"
                autoComplete="off"
                value={date}
                onChange={(event) => setDate(event.target.value)}
              />
              <label htmlFor="analysis-prompt">提示词</label>
              <textarea
                id="analysis-prompt"
                rows={6}
                autoComplete="off"
                value={prompt}
                onChange={(event) => setPrompt(event.target.value)}
              />
              <button type="submit" disabled={analyzing}>
                {analyzing ? '分析中…' : '🤖 分析'}
              </button>
            </form>
            <section className="analysis-content" aria-label="群聊分析结果">
              {screen === 'list' && (
                <>
                  {list ? (
                    <div className="analysis-results">
                      <div className="analysis-results-list">
                        {list.items.map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            className="analysis-item"
                            onClick={() => {
                              void openDetail(item.id);
                            }}
                          >
                            <span className="analysis-item-date">{item.date}</span>
                            <span className="analysis-item-prompt" title={item.promptPreview}>
                              {item.promptPreview}
                            </span>
                            <span className="analysis-item-count">{`${item.messageCount} 条`}</span>
                            <span className="analysis-item-time">{item.createdAt}</span>
                          </button>
                        ))}
                      </div>
                      <footer className="analysis-pagination">
                        <button
                          type="button"
                          disabled={page <= 1}
                          onClick={() => {
                            void loadList(page - 1);
                          }}
                        >
                          ⬅️ 上一页
                        </button>
                        <span>{`第 ${list.page} / ${pageCount} 页，共 ${list.total} 条`}</span>
                        <button
                          type="button"
                          disabled={page >= pageCount}
                          onClick={() => {
                            void loadList(page + 1);
                          }}
                        >
                          下一页 ➡️
                        </button>
                      </footer>
                    </div>
                  ) : (
                    <div className="analysis-empty">{feedback || '设置分析条件后点击分析'}</div>
                  )}
                  {list && feedback && (
                    <div className="analysis-feedback" role="status">
                      {feedback}
                    </div>
                  )}
                </>
              )}
              {screen === 'detail' && (
                <div className="analysis-detail">
                  <header className="analysis-detail-toolbar">
                    <button type="button" disabled={analyzing} onClick={backToList}>
                      🚩 返回分析列表
                    </button>
                    <button type="button" disabled={!selected || analyzing} onClick={download}>
                      ⬇️ 下载 Markdown
                    </button>
                  </header>
                  {selected && (
                    <div className="analysis-detail-meta">
                      <span className="analysis-meta-field">
                        <span className="analysis-meta-label">分析日期：</span>
                        <span className="analysis-meta-value">{selected.date}</span>
                      </span>
                      <span className="analysis-meta-field">
                        <span className="analysis-meta-label">分析条数：</span>
                        <span className="analysis-meta-value">{`${selected.messageCount} 条`}</span>
                      </span>
                      <span className="analysis-meta-field">
                        <span className="analysis-meta-label">分析时间：</span>
                        <span className="analysis-meta-value">{selected.createdAt}</span>
                      </span>
                      <span className="analysis-meta-field analysis-meta-prompt">
                        <span className="analysis-meta-label">提示词：</span>
                        <span className="analysis-meta-value" title={selected.prompt}>
                          {selected.prompt}
                        </span>
                        <button
                          type="button"
                          className="analysis-meta-copy"
                          title="复制提示词"
                          onClick={() => {
                            void copyPrompt();
                          }}
                        >
                          {copyIcon}
                        </button>
                      </span>
                    </div>
                  )}
                  <div className="analysis-detail-content">
                    {feedback ? (
                      <div className="analysis-error" role="status">
                        {feedback}
                      </div>
                    ) : rendered ? (
                      renderedHtml ? (
                        // biome-ignore lint/security/noDangerouslySetInnerHtml: sanitized by DOMPurify
                        <div dangerouslySetInnerHTML={{ __html: renderedHtml }} />
                      ) : (
                        <pre>{rendered}</pre>
                      )
                    ) : (
                      <div className="analysis-pending">
                        {detailLoading ? '正在加载…' : '正在分析，请稍候…'}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </section>
          </div>
        </div>
      )}
    </dialog>
  );
}

export default memo(AnalysisDialog);
