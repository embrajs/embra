import { isReadable } from "embra";
import { useDebugValue, useMemo, useSyncExternalStore } from "react";
import { markDevReactManaged } from "../disposable/dev";
import type { UnwrapReadable, UseValueOptions } from "./types";

interface Snapshot<T> {
  value: T;
}

const NOOP = (): undefined => undefined;
const EMPTY_STORE = { subscribe: () => NOOP, getSnapshot: NOOP };

/**
 * Reads a {@link index.Readable | Readable} and subscribes the component to its updates.
 * Plain values pass through unchanged. Updates are synchronous by default for controlled inputs.
 *
 * @category React
 */
export function useValue<T>(source: T, options?: UseValueOptions): UnwrapReadable<T> {
  const sync = options?.sync ?? true;
  const readable = isReadable(source) ? source : null;

  const store = useMemo(() => {
    if (readable === null) {
      return EMPTY_STORE;
    }
    let snapshot: Snapshot<unknown> | null = null;
    const getSnapshot = (): Snapshot<unknown> => {
      const next = readable.get();
      if (snapshot === null || !Object.is(next, snapshot.value)) {
        snapshot = { value: next };
      }
      return snapshot;
    };
    return {
      subscribe(onStoreChange: () => void) {
        const stop = readable.subscribe(
          (value) => {
            snapshot = { value };
            onStoreChange();
          },
          { sync, immediate: false },
        );
        if (__DEV__) {
          markDevReactManaged(stop);
        }
        return stop;
      },
      getSnapshot,
    };
  }, [readable, sync]);

  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);

  const value = (snapshot ? snapshot.value : source) as UnwrapReadable<T>;
  useDebugValue(value);
  return value;
}
