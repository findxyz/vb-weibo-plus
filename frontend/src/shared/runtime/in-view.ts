import { type RefObject, useEffect, useRef, useState } from 'react';

type ObserverEntry = {
  observer: IntersectionObserver;
  callbacks: Map<Element, () => void>;
};

const viewportObservers = new Map<string, ObserverEntry>();
const rootObservers = new WeakMap<Element, Map<string, ObserverEntry>>();

function getSharedObserver(root: Element | null, rootMargin: string): ObserverEntry {
  let pool: Map<string, ObserverEntry>;
  if (root) {
    let existingPool = rootObservers.get(root);
    if (!existingPool) {
      existingPool = new Map();
      rootObservers.set(root, existingPool);
    }
    pool = existingPool;
  } else {
    pool = viewportObservers;
  }

  const existing = pool.get(rootMargin);
  if (existing) return existing;

  const callbacks = new Map<Element, () => void>();
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const callback = callbacks.get(entry.target);
        if (!callback) continue;
        callbacks.delete(entry.target);
        observer.unobserve(entry.target);
        callback();
      }
    },
    root ? { root, rootMargin } : { rootMargin },
  );
  const created = { observer, callbacks };
  pool.set(rootMargin, created);
  return created;
}

export function observeOnceInView(
  element: Element,
  rootMargin: string,
  onVisible: () => void,
  root: Element | null = null,
): () => void {
  if (typeof IntersectionObserver === 'undefined') {
    onVisible();
    return () => {};
  }
  const shared = getSharedObserver(root, rootMargin);
  shared.callbacks.set(element, onVisible);
  shared.observer.observe(element);
  return () => {
    shared.callbacks.delete(element);
    shared.observer.unobserve(element);
  };
}

export function useOnceInView(
  ref: RefObject<Element | null>,
  options?: {
    rootMargin?: string;
    enabled?: boolean;
    ancestorSelector?: string;
    rootSelector?: string;
    canTrigger?: () => boolean;
  },
) {
  const rootMargin = options?.rootMargin ?? '240px 0px';
  const enabled = options?.enabled ?? true;
  const ancestorSelector = options?.ancestorSelector;
  const rootSelector = options?.rootSelector;
  const canTriggerRef = useRef(options?.canTrigger);
  canTriggerRef.current = options?.canTrigger;
  const [visible, setVisible] = useState(
    () => !enabled || typeof IntersectionObserver === 'undefined',
  );

  useEffect(() => {
    if (!enabled || visible) return;
    const node = ref.current;
    if (!node) return;
    const target = ancestorSelector ? (node.closest(ancestorSelector) ?? node) : node;
    const root = rootSelector ? node.closest(rootSelector) : null;
    return observeOnceInView(
      target,
      rootMargin,
      () => {
        if (canTriggerRef.current && !canTriggerRef.current()) return;
        setVisible(true);
      },
      root,
    );
  }, [ref, enabled, visible, rootMargin, ancestorSelector, rootSelector]);

  return enabled ? visible : false;
}
