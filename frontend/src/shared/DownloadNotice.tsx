import { useTransientState, useWindowEvent } from './runtime';

function splitDownloadPath(fullPath: string): { fileName: string; directory: string } {
  const normalized = fullPath.replace(/[\\/]+$/, '');
  const sepIndex = Math.max(normalized.lastIndexOf('\\'), normalized.lastIndexOf('/'));
  if (sepIndex < 0) return { fileName: normalized || fullPath, directory: '' };
  return {
    fileName: normalized.slice(sepIndex + 1) || fullPath,
    directory: normalized.slice(0, sepIndex),
  };
}

export default function DownloadNotice() {
  const [path, showPath, dismiss, pause] = useTransientState('', 12000);

  useWindowEvent('desktop-download-complete' as keyof WindowEventMap, (event) => {
    const nextPath = (event as CustomEvent<unknown>).detail;
    if (typeof nextPath !== 'string' || !nextPath) return;
    showPath(nextPath);
  });

  const reveal =
    typeof window !== 'undefined' ? window.__WEIBO_DESKTOP__?.revealDownload : undefined;
  const { fileName, directory } = path ? splitDownloadPath(path) : { fileName: '', directory: '' };

  return (
    <div aria-live="polite" aria-atomic="true">
      {path && (
        <div
          className="download-notice"
          role="status"
          onMouseEnter={pause}
          onMouseLeave={() => showPath(path, 4000)}
        >
          <div className="download-notice-header">
            <strong>下载完成</strong>
            <button
              type="button"
              className="download-notice-close"
              aria-label="关闭下载提示"
              onClick={dismiss}
            />
          </div>
          <div className="download-notice-body">
            <div className="download-notice-row">
              <span className="download-notice-name" title={fileName}>
                {fileName}
              </span>
              {reveal && (
                <button
                  type="button"
                  className="download-notice-reveal"
                  onClick={() => reveal(path)}
                >
                  <svg
                    className="download-notice-reveal-icon"
                    width="13"
                    height="13"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M1.5 4.2A1.2 1.2 0 0 1 2.7 3h3.2l1.3 1.4h6.1a1.2 1.2 0 0 1 1.2 1.2v6.7a1.2 1.2 0 0 1-1.2 1.2H2.7a1.2 1.2 0 0 1-1.2-1.2z" />
                  </svg>
                  定位文件
                </button>
              )}
            </div>
            {directory && (
              <span className="download-notice-dir" title={path}>
                {directory}
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
