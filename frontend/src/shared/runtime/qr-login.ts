import { useEffect, useState } from 'react';

export type QrImageState = {
  src: string;
  loading: string;
};

export function useQrImagePoll(active: boolean): QrImageState {
  const [state, setState] = useState<QrImageState>({ src: '', loading: '' });

  useEffect(() => {
    if (!active) {
      setState({ src: '', loading: '' });
      return;
    }
    let stopped = false;
    let hasImage = false;
    let timer = 0;
    let preload: HTMLImageElement | null = null;
    setState({ src: '', loading: '正在获取二维码…' });

    const refresh = () => {
      if (stopped) return;
      if (preload) {
        preload.onload = null;
        preload.onerror = null;
      }
      const next = new Image();
      preload = next;
      next.onload = () => {
        if (stopped) return;
        hasImage = true;
        setState({ src: next.src, loading: '' });
        timer = window.setTimeout(refresh, 10000);
      };
      next.onerror = () => {
        if (stopped) return;
        timer = window.setTimeout(refresh, hasImage ? 10000 : 1000);
      };
      next.src = `/weibo/login/qr/image?t=${Date.now()}`;
    };

    timer = window.setTimeout(refresh, 3000);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      if (preload) {
        preload.onload = null;
        preload.onerror = null;
      }
    };
  }, [active]);

  return state;
}
