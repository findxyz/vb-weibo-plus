import { type RefObject, useEffect, useLayoutEffect, useRef } from 'react';

export function useFeedLayout(callback: () => void, deps: readonly unknown[]) {
  const callbackRef = useRef(callback);
  callbackRef.current = callback;

  useLayoutEffect(() => {
    callbackRef.current();
    // biome-ignore lint/correctness/useExhaustiveDependencies: explicit feed layout trigger list
  }, deps);
}

export function useFeedResizeObserver(
  containerRef: RefObject<HTMLElement | null>,
  syncKey: unknown,
  onResizeBatch: (changes: ReadonlyArray<{ mid: number; height: number }>) => void,
) {
  const onResizeRef = useRef(onResizeBatch);
  onResizeRef.current = onResizeBatch;
  const observerRef = useRef<ResizeObserver | null>(null);
  const observedRef = useRef<Set<HTMLElement>>(new Set());

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const observer = new ResizeObserver((entries) => {
      const changes: Array<{ mid: number; height: number }> = [];
      for (const entry of entries) {
        const element = entry.target as HTMLElement;
        const mid = Number(element.dataset.mid);
        if (!Number.isFinite(mid)) continue;
        const blockSize = entry.borderBoxSize?.[0]?.blockSize;
        const height =
          typeof blockSize === 'number' && blockSize > 0
            ? Math.round(blockSize)
            : Math.round(entry.contentRect.height);
        changes.push({ mid, height });
      }
      if (changes.length > 0) {
        onResizeRef.current(changes);
      }
    });
    observerRef.current = observer;
    const observed = observedRef.current;
    return () => {
      observer.disconnect();
      observed.clear();
      observerRef.current = null;
    };
  }, [containerRef]);

  useLayoutEffect(() => {
    const container = containerRef.current;
    const observer = observerRef.current;
    if (!container || !observer) return;
    const observed = observedRef.current;
    const current = new Set(container.querySelectorAll<HTMLElement>('[data-mid]'));
    for (const element of observed) {
      if (!current.has(element)) {
        observer.unobserve(element);
        observed.delete(element);
      }
    }
    for (const element of current) {
      if (!observed.has(element)) {
        observer.observe(element);
        observed.add(element);
      }
    }
  }, [containerRef, syncKey]);
}

export function useFeedScroll(
  containerRef: RefObject<HTMLElement | null>,
  onScrollImmediate: (container: HTMLElement) => void,
  onScrollFrame: () => void,
) {
  const immediateRef = useRef(onScrollImmediate);
  const frameCallbackRef = useRef(onScrollFrame);
  immediateRef.current = onScrollImmediate;
  frameCallbackRef.current = onScrollFrame;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let frameId = 0;
    let pending = false;

    const handleScroll = () => {
      immediateRef.current(container);
      if (frameId) {
        pending = true;
        return;
      }
      frameCallbackRef.current();
      frameId = requestAnimationFrame(() => {
        frameId = 0;
        if (pending) {
          pending = false;
          frameCallbackRef.current();
        }
      });
    };

    container.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      container.removeEventListener('scroll', handleScroll);
      if (frameId) cancelAnimationFrame(frameId);
    };
  }, [containerRef]);
}

export function useFeedVisibilityPolling(options: {
  enabled: boolean;
  baseMs: number;
  maxMs: number;
  poll: () => Promise<boolean>;
  onBlur: () => void;
  onHidden: () => void;
}) {
  const pollRef = useRef(options.poll);
  const onBlurRef = useRef(options.onBlur);
  const onHiddenRef = useRef(options.onHidden);
  pollRef.current = options.poll;
  onBlurRef.current = options.onBlur;
  onHiddenRef.current = options.onHidden;

  useEffect(() => {
    let stopped = false;
    let running = false;
    let wakePending = false;
    let failures = 0;
    let timer = 0;

    const loop = async () => {
      if (stopped || !options.enabled) return;
      if (running) {
        wakePending = true;
        return;
      }
      running = true;
      const ok = await pollRef.current();
      running = false;
      if (stopped) return;
      failures = ok ? 0 : Math.min(failures + 1, 5);
      if (wakePending) {
        wakePending = false;
        void loop();
        return;
      }
      timer = window.setTimeout(loop, Math.min(options.baseMs * 2 ** failures, options.maxMs));
    };

    const wake = () => {
      if (stopped) return;
      window.clearTimeout(timer);
      void loop();
    };

    if (options.enabled) timer = window.setTimeout(loop, options.baseMs);

    const onBlur = () => onBlurRef.current();
    const onHidden = () => onHiddenRef.current();
    const onVisibility = () => {
      if (document.hidden) onHidden();
      else wake();
    };
    const onFocus = () => wake();

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('blur', onBlur);
    window.addEventListener('pagehide', onHidden);
    window.addEventListener('focus', onFocus);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('pagehide', onHidden);
      window.removeEventListener('focus', onFocus);
    };
  }, [options.enabled, options.baseMs, options.maxMs]);
}

export function useUserInteractionRelease(onRelease: () => void) {
  const onReleaseRef = useRef(onRelease);
  onReleaseRef.current = onRelease;

  useEffect(() => {
    const release = () => onReleaseRef.current();
    const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
    for (const name of events) window.addEventListener(name, release, { passive: true });
    return () => {
      for (const name of events) window.removeEventListener(name, release);
    };
  }, []);
}
