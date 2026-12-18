import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

export function useAbortController() {
  const controllerRef = useRef<AbortController | null>(null);
  const aliveRef = useRef(true);

  const abort = useCallback(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
  }, []);

  const start = useCallback(() => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    return controller;
  }, []);

  const clearIf = useCallback((controller: AbortController) => {
    if (controllerRef.current === controller) {
      controllerRef.current = null;
    }
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      controllerRef.current?.abort();
      controllerRef.current = null;
    };
  }, []);

  return { start, abort, clearIf, aliveRef, controllerRef };
}

export function useObjectUrl(blob: Blob | null | undefined) {
  const [url, setUrl] = useState('');

  useEffect(() => {
    if (!blob) {
      setUrl('');
      return;
    }
    const nextUrl = URL.createObjectURL(blob);
    setUrl(nextUrl);
    return () => URL.revokeObjectURL(nextUrl);
  }, [blob]);

  return url;
}

export function useRevokeObjectUrl(url: string | null | undefined) {
  useEffect(() => {
    if (!url) return;
    return () => URL.revokeObjectURL(url);
  }, [url]);
}

export function useAfterCommit(trigger: unknown, callback: () => void) {
  const callbackRef = useRef(callback);
  callbackRef.current = callback;

  useEffect(() => {
    callbackRef.current();
  }, [trigger]);
}

export function useAfterLayout(trigger: unknown, callback: () => void) {
  const callbackRef = useRef(callback);
  callbackRef.current = callback;

  useLayoutEffect(() => {
    callbackRef.current();
  }, [trigger]);
}

export function useLifecycleCleanup(onUnmount: () => void) {
  const onUnmountRef = useRef(onUnmount);
  onUnmountRef.current = onUnmount;

  useEffect(() => () => onUnmountRef.current(), []);
}

export function useAsyncEffect(
  effect: (signal: AbortSignal) => void | Promise<void>,
  deps: readonly unknown[],
) {
  const effectRef = useRef(effect);
  effectRef.current = effect;

  useEffect(() => {
    const controller = new AbortController();
    void effectRef.current(controller.signal);
    return () => controller.abort();
    // biome-ignore lint/correctness/useExhaustiveDependencies: callers pass explicit dependency list
  }, deps);
}
