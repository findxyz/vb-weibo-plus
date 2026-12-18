import { useCallback, useEffect, useRef, useState } from 'react';

export function useTimeout(delayMs: number | null, callback: () => void, resetKey?: unknown) {
  const callbackRef = useRef(callback);
  callbackRef.current = callback;

  useEffect(() => {
    if (delayMs === null) return;
    const timer = window.setTimeout(() => callbackRef.current(), delayMs);
    return () => window.clearTimeout(timer);
  }, [delayMs, resetKey]);
}

export function useVisibilityTimeout(
  nextDelayMs: () => number | null,
  callback: () => void,
  enabled: boolean,
  resetKey?: unknown,
) {
  const nextDelayRef = useRef(nextDelayMs);
  const callbackRef = useRef(callback);
  nextDelayRef.current = nextDelayMs;
  callbackRef.current = callback;

  useEffect(() => {
    if (!enabled) return;
    let timer: number | null = null;
    const clear = () => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
    };
    const schedule = () => {
      clear();
      if (document.hidden) return;
      const delay = nextDelayRef.current();
      if (delay === null) return;
      timer = window.setTimeout(() => {
        timer = null;
        if (!document.hidden) callbackRef.current();
      }, delay);
    };
    schedule();
    const onVisibility = () => {
      if (document.hidden) clear();
      else schedule();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clear();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [enabled, resetKey]);
}

export function useTransientState<T>(emptyValue: T, durationMs: number) {
  const [value, setValue] = useState<T>(emptyValue);
  const timerRef = useRef<number | null>(null);
  const emptyRef = useRef(emptyValue);
  emptyRef.current = emptyValue;

  const clear = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setValue(emptyRef.current);
  }, []);

  const show = useCallback(
    (next: T, customDurationMs?: number) => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      setValue(next);
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        setValue(emptyRef.current);
      }, customDurationMs ?? durationMs);
    },
    [durationMs],
  );

  useEffect(
    () => () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    },
    [],
  );

  return [value, show, clear] as const;
}

export function useTimerSequence() {
  const timersRef = useRef<number[]>([]);

  const cancel = useCallback(() => {
    for (const timer of timersRef.current) window.clearTimeout(timer);
    timersRef.current = [];
  }, []);

  const schedule = useCallback(
    (steps: ReadonlyArray<{ delayMs: number; run: () => void }>) => {
      cancel();
      for (const step of steps) {
        const timer = window.setTimeout(() => {
          timersRef.current = timersRef.current.filter((id) => id !== timer);
          step.run();
        }, step.delayMs);
        timersRef.current.push(timer);
      }
    },
    [cancel],
  );

  useEffect(() => cancel, [cancel]);

  return { schedule, cancel };
}
