import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage } from "../api/client";

export type ResourceState<T> =
  | { status: "loading"; data: T | null; error: null }
  | { status: "error"; data: T | null; error: string }
  | { status: "ready"; data: T; error: null };

/**
 * Loads data for one UI region and exposes the four states the screen draws
 * (loading, empty is decided by the caller, error, full). Keeps stale data
 * visible while a refresh is in flight.
 */
export function useResource<T>(
  load: (signal: AbortSignal) => Promise<T>,
  deps: readonly unknown[],
): ResourceState<T> & { reload: () => void; setData: (updater: (prev: T | null) => T) => void } {
  const [state, setState] = useState<ResourceState<T>>({ status: "loading", data: null, error: null });
  const [tick, setTick] = useState(0);
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    const ctrl = new AbortController();
    setState((s) => ({ status: "loading", data: s.data, error: null }));
    loadRef
      .current(ctrl.signal)
      .then((data) => {
        if (!ctrl.signal.aborted) setState({ status: "ready", data, error: null });
      })
      .catch((err: unknown) => {
        if (ctrl.signal.aborted) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        setState((s) => ({ status: "error", data: s.data, error: errorMessage(err) }));
      });
    return () => ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  const setData = useCallback((updater: (prev: T | null) => T) => {
    setState((s) => ({ status: "ready", data: updater(s.data), error: null }));
  }, []);

  return { ...state, reload, setData };
}
