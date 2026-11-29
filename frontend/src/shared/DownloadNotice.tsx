import { useEffect, useRef, useState } from 'react';

export default function DownloadNotice() {
  const [path, setPath] = useState('');
  const timerRef = useRef<number | undefined>(undefined);

  function dismiss() {
    window.clearTimeout(timerRef.current);
    timerRef.current = undefined;
    setPath('');
  }

  useEffect(() => {
    function showNotice(event: Event) {
      const nextPath = (event as CustomEvent<unknown>).detail;
      if (typeof nextPath !== 'string' || !nextPath) return;
      setPath(nextPath);
      window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        timerRef.current = undefined;
        setPath('');
      }, 8000);
    }
    window.addEventListener('desktop-download-complete', showNotice);
    return () => {
      window.removeEventListener('desktop-download-complete', showNotice);
      window.clearTimeout(timerRef.current);
    };
  }, []);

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
