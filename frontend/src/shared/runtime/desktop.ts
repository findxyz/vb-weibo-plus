import { type MouseEvent, useCallback, useEffect, useState } from 'react';

export interface DesktopBridge {
  maximized: boolean;
  drag(): void;
  resizeNorth(): void;
  minimize(): void;
  toggleMaximize(): void;
  close(): void;
  setTitle(title: string): void;
  syncState(): void;
  revealDownload?(path: string): void;
}

declare global {
  interface Window {
    __WEIBO_DESKTOP__?: DesktopBridge;
  }
}

export function useDesktopWindow(title: string) {
  const bridge = typeof window !== 'undefined' ? window.__WEIBO_DESKTOP__ : undefined;
  const isDesktop = Boolean(bridge);
  const [maximized, setMaximized] = useState(() => bridge?.maximized ?? false);

  useEffect(() => {
    if (!bridge) return;
    const handleState = (event: Event) => {
      const detail = (event as CustomEvent<{ maximized?: boolean }>).detail;
      if (typeof detail?.maximized === 'boolean') {
        setMaximized(detail.maximized);
      }
    };
    window.addEventListener('desktop-window-state', handleState);
    bridge.syncState();
    return () => {
      window.removeEventListener('desktop-window-state', handleState);
    };
  }, [bridge]);

  useEffect(() => {
    if (!bridge || !title) return;
    bridge.setTitle(title);
  }, [bridge, title]);

  const minimize = useCallback(() => {
    bridge?.minimize();
  }, [bridge]);

  const toggleMaximize = useCallback(() => {
    bridge?.toggleMaximize();
  }, [bridge]);

  const close = useCallback(() => {
    bridge?.close();
  }, [bridge]);

  const onTitlebarMouseDown = useCallback(
    (event: MouseEvent<HTMLElement>) => {
      if (!bridge || event.button !== 0) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('button, a, input, select, textarea, [data-no-drag]')) return;
      event.preventDefault();
      if (!maximized && event.clientY <= 4) {
        bridge.resizeNorth();
        return;
      }
      if (event.detail === 2) {
        bridge.toggleMaximize();
        return;
      }
      bridge.drag();
    },
    [bridge, maximized],
  );

  const onResizeTopMouseDown = useCallback(
    (event: MouseEvent<HTMLElement>) => {
      if (!bridge || event.button !== 0 || maximized) return;
      event.preventDefault();
      event.stopPropagation();
      bridge.resizeNorth();
    },
    [bridge, maximized],
  );

  return {
    isDesktop,
    maximized,
    minimize,
    toggleMaximize,
    close,
    onTitlebarMouseDown,
    onResizeTopMouseDown,
  };
}
