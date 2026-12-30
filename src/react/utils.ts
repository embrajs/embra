import { type DependencyList, useEffect, useLayoutEffect, useMemo } from "react";

const useIsomorphicLayoutEffect = typeof document !== "undefined" ? useLayoutEffect : useEffect;

// A new node can read its callback during render. Existing nodes only see committed updates.
export function useCallbackRef<T>(callback: T, deps: DependencyList): { current: T } {
  const ref = useMemo(() => ({ current: callback }), deps);
  useIsomorphicLayoutEffect(() => {
    ref.current = callback;
  });
  return ref;
}
