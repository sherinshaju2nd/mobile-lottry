import { useCallback, useEffect, useRef } from "react";

/**
 * Returns a stable function that runs `callback` at most once per `intervalMs`.
 * Calls inside the interval are collapsed into ONE trailing run at the end of it, so the
 * last event of a burst is never dropped. Pending runs are cancelled on unmount.
 */
export const useThrottledCallback = (callback: () => void, intervalMs: number): (() => void) => {
  const callbackRef = useRef(callback);
  callbackRef.current = callback;
  const lastRunAtRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    },
    [],
  );

  return useCallback(() => {
    const run = () => {
      timerRef.current = null;
      lastRunAtRef.current = Date.now();
      try {
        callbackRef.current();
      } catch (err: unknown) {
        console.warn("[useThrottledCallback] callback failed:", err instanceof Error ? err.message : String(err));
      }
    };
    if (timerRef.current) return; // a trailing run is already scheduled
    const waitMs = lastRunAtRef.current + intervalMs - Date.now();
    if (waitMs <= 0) {
      run();
    } else {
      timerRef.current = setTimeout(run, waitMs);
    }
  }, [intervalMs]);
};
