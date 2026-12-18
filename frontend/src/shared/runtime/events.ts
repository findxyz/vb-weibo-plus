import { useEffect, useRef } from 'react';

export function useWindowEvent<K extends keyof WindowEventMap>(
  type: K,
  listener: (event: WindowEventMap[K]) => void,
  enabled = true,
  capture = false,
  passive?: boolean,
) {
  const listenerRef = useRef(listener);
  listenerRef.current = listener;

  useEffect(() => {
    if (!enabled) return;
    const handler = (event: WindowEventMap[K]) => listenerRef.current(event);
    const options: AddEventListenerOptions | boolean =
      passive === undefined ? capture : { capture, passive };
    window.addEventListener(type, handler, options);
    return () => window.removeEventListener(type, handler, options);
  }, [type, enabled, capture, passive]);
}

export function useDocumentEvent<K extends keyof DocumentEventMap>(
  type: K,
  listener: (event: DocumentEventMap[K]) => void,
  enabled = true,
  capture = false,
  passive?: boolean,
) {
  const listenerRef = useRef(listener);
  listenerRef.current = listener;

  useEffect(() => {
    if (!enabled) return;
    const handler = (event: DocumentEventMap[K]) => listenerRef.current(event);
    const options: AddEventListenerOptions | boolean =
      passive === undefined ? capture : { capture, passive };
    document.addEventListener(type, handler, options);
    return () => document.removeEventListener(type, handler, options);
  }, [type, enabled, capture, passive]);
}

export function useEscapeKey(enabled: boolean, onEscape: () => void, capture = false) {
  useWindowEvent(
    'keydown',
    (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onEscape();
    },
    enabled,
    capture,
  );
}
