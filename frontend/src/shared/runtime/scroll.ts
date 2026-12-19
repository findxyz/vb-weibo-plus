import { type RefObject, useEffect, useLayoutEffect, useRef } from 'react';

export function useScrollTargetCentering(
  containerRef: RefObject<HTMLElement | null>,
  targetSelectorOrRef: string | RefObject<HTMLElement | null>,
  activeKey: string | number | null | undefined,
  options?: {
    paneSelector?: string;
    smooth?: boolean;
    fallbackDelayMs?: number;
    onSettled?: () => void;
  },
) {
  const onSettledRef = useRef(options?.onSettled);
  onSettledRef.current = options?.onSettled;
  const paneSelector = options?.paneSelector;
  const smooth = options?.smooth ?? false;
  const fallbackDelayMs = options?.fallbackDelayMs ?? 0;

  useLayoutEffect(() => {
    if (activeKey === null || activeKey === undefined || activeKey === '') return;
    const target =
      typeof targetSelectorOrRef === 'string'
        ? containerRef.current?.querySelector<HTMLElement>(targetSelectorOrRef)
        : targetSelectorOrRef.current;
    const container =
      containerRef.current ?? (target ? (target.parentElement as HTMLElement | null) : null);
    if (!target || !container) return;
    const pane = paneSelector
      ? (target.closest<HTMLElement>(paneSelector) ?? container)
      : container;

    const pendingImages = new Set<HTMLImageElement>();
    for (const image of container.querySelectorAll('img')) {
      if (
        (!image.complete || image.naturalWidth === 0) &&
        (target.contains(image) ||
          Boolean(image.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING))
      ) {
        pendingImages.add(image);
      }
    }

    const center = (behavior: ScrollBehavior) => {
      if (typeof target.scrollIntoView === 'function' && pane !== container) {
        target.scrollIntoView({ behavior, block: 'center' });
        return;
      }
      const containerRect = container.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      const targetTop = targetRect.top - containerRect.top + container.scrollTop;
      container.scrollTop = Math.max(
        0,
        targetTop - (container.clientHeight - target.offsetHeight) / 2,
      );
    };

    let frame = 0;
    if (smooth) {
      const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
      frame = requestAnimationFrame(() => center(reduced ? 'instant' : 'smooth'));
    } else {
      center('instant');
    }

    let settled = false;
    let fallbackTimer = 0;

    function stop() {
      settled = true;
      if (frame) cancelAnimationFrame(frame);
      if (fallbackTimer) window.clearTimeout(fallbackTimer);
      container?.removeEventListener('load', onMediaSettled, true);
      container?.removeEventListener('error', onMediaSettled, true);
      pane?.removeEventListener('wheel', stop);
      pane?.removeEventListener('pointerdown', stop);
      pane?.removeEventListener('touchstart', stop);
      pane?.removeEventListener('keydown', stop);
    }

    function onMediaSettled(event: Event) {
      if (settled) return;
      if (!pendingImages.delete(event.target as HTMLImageElement)) return;
      if (frame) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (!settled) center('instant');
      });
      if (!pendingImages.size) {
        container?.removeEventListener('load', onMediaSettled, true);
        container?.removeEventListener('error', onMediaSettled, true);
      }
    }

    container.addEventListener('load', onMediaSettled, true);
    container.addEventListener('error', onMediaSettled, true);
    pane.addEventListener('wheel', stop, { passive: true });
    pane.addEventListener('pointerdown', stop, { passive: true });
    pane.addEventListener('touchstart', stop, { passive: true });
    pane.addEventListener('keydown', stop, { passive: true });

    if (fallbackDelayMs > 0) {
      fallbackTimer = window.setTimeout(() => {
        if (!settled && !smooth) center('instant');
        onSettledRef.current?.();
      }, fallbackDelayMs);
    }

    return () => {
      stop();
    };
  }, [containerRef, targetSelectorOrRef, activeKey, paneSelector, smooth, fallbackDelayMs]);
}

export function useScrollAnchor(
  containerRef: RefObject<HTMLElement | null>,
  pendingAnchorRef: RefObject<{ mid: number; top: number } | null>,
  depsKey: unknown,
) {
  useLayoutEffect(() => {
    const anchor = pendingAnchorRef.current;
    if (!anchor) return;
    pendingAnchorRef.current = null;
    const container = containerRef.current;
    const element = container?.querySelector<HTMLElement>(`[data-mid="${anchor.mid}"]`);
    if (container && element) {
      container.scrollTop += element.getBoundingClientRect().top - anchor.top;
    }
  }, [containerRef, pendingAnchorRef, depsKey]);
}

export function useAutoScrollBottom(
  containerRef: RefObject<HTMLElement | null>,
  enabled: boolean,
  triggerKey: unknown,
) {
  useLayoutEffect(() => {
    if (!enabled) return;
    const scrollToBottom = () => {
      const container = containerRef.current;
      if (!container) return;
      container.scrollTop = container.scrollHeight;
    };
    scrollToBottom();
    const frame = requestAnimationFrame(scrollToBottom);
    return () => cancelAnimationFrame(frame);
  }, [containerRef, enabled, triggerKey]);
}

export function useFocusOnMount(ref: RefObject<HTMLElement | null>, enabled: boolean) {
  useEffect(() => {
    if (enabled) ref.current?.focus();
  }, [ref, enabled]);
}
