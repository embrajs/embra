import { type EffectContext, type WatchEffect, type WatchOptions, watch } from "embra";
import { type DependencyList, useEffect } from "react";
import { useCallbackRef } from "./utils";

/**
 * Runs a {@link watch} in `useEffect` and disposes it on unmount (`sync: false` by default).
 * Signal reads drive reruns using the latest committed callback. Only a change to `sync` restarts the watch.
 *
 * @category React
 */
export function useWatch(effect: WatchEffect, options?: WatchOptions): void;
/**
 * Runs a {@link watch} in `useEffect` and disposes it on unmount (`sync: false` by default).
 * Signal value changes rerun the watch with the latest committed callback.
 *
 * List React dependencies in a fixed-length `deps` array as you would with `useEffect`, including
 * signals and collections passed as props. Embra automatically tracks their value changes.
 * Omit stable locals such as {@link useWritable} and module stores.
 *
 * A change to any dependency or `sync` restarts the watch.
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
  const effectRef = useCallbackRef(effect, inputs);

  useEffect(() => {
    return watch(
      function (this: EffectContext) {
        return effectRef.current.call(this);
      },
      { sync },
    );
  }, inputs);
}
