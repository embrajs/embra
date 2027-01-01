import { type EffectContext, type WatchEffect, type WatchOptions, watch } from "embra";
import { type DependencyList, useEffect, useMemo } from "react";
import { markDevReactManaged } from "../disposable/dev";
import { useIsomorphicLayoutEffect } from "./utils";

/**
 * Starts a {@link watch} after mount and disposes it on unmount. Signal changes rerun
 * the latest committed callback in a microtask by default. Changing `sync` restarts the watch.
 *
 * @category React
 */
export function useWatch(effect: WatchEffect, options?: WatchOptions): void;
/**
 * Starts a {@link watch} after mount and disposes it on unmount. Signal changes rerun
 * the latest committed callback in a microtask by default.
 *
 * List React inputs that should restart the watch in a fixed-length `deps` array.
 * Changing an entry or `sync` restarts the watch with the current values.
 *
 * @example
 * ```ts
 * import type { Readable } from "embra";
 * import { useWatch } from "embra/react";
 *
 * function usePageTitle(title: string, unread$: Readable<number>) {
 *   useWatch(() => {
 *     document.title = `${title} (${unread$.get()})`;
 *   }, [title, unread$]);
 * }
 * ```
 *
 * @category React
 */
export function useWatch(effect: WatchEffect, deps: DependencyList, options?: WatchOptions): void;
export function useWatch(
  effect: WatchEffect,
  depsOrOptions?: DependencyList | WatchOptions,
  options?: WatchOptions,
): void {
  const hasDeps = Array.isArray(depsOrOptions);
  const sync = (hasDeps ? options : (depsOrOptions as WatchOptions | undefined))?.sync;

  const inputs = hasDeps ? [sync, ...depsOrOptions] : [sync];
  const effectRef = useMemo(() => ({ current: effect }), inputs);
  useIsomorphicLayoutEffect(() => {
    effectRef.current = effect;
  });

  useEffect(() => {
    const stop = watch(
      function (this: EffectContext) {
        return effectRef.current.call(this);
      },
      { sync },
    );
    if (__DEV__) {
      markDevReactManaged(stop);
    }
    return stop;
  }, inputs);
}
