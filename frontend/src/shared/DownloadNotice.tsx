import { useTransientState, useWindowEvent } from './runtime';

export default function DownloadNotice() {
  const [path, showPath, dismiss] = useTransientState('', 8000);

  useWindowEvent('desktop-download-complete' as keyof WindowEventMap, (event) => {
    const nextPath = (event as CustomEvent<unknown>).detail;
    if (typeof nextPath !== 'string' || !nextPath) return;
    showPath(nextPath);
  });

  return (
    <div aria-live="polite" aria-atomic="true">
      {path && (
        <div className="download-notice" role="status">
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
            <span>已保存到：{path}</span>
          </div>
        </div>
      )}
    </div>
  );
}
