import { aliasDevDispose } from "./dev";
import type { Disposer } from "./types";
import { type DetachHost, SYM_ON_DISPOSE } from "./utils";

/**
 * Mark a cleanup callback in place so it participates in reverse scope detachment
 * without allocating a wrapper closure. Pair with {@link detach} inside the callback.
 *
 * @example
 * ```ts
 * function listen(target: EventTarget, type: string, listener: EventListener): Disposer {
 *   target.addEventListener(type, listener);
 *   return detachable(function stop() {
 *     if (detach(stop)) {
 *       target.removeEventListener(type, listener);
 *     }
 *   });
 * }
 * ```
 *
 * @category Lifecycle
 */
export function detachable<T extends Disposer>(fn: T): T {
  (fn as unknown as DetachHost)[SYM_ON_DISPOSE] = false;
  return fn;
}

/**
 * Mark a {@link detachable} callback as disposed and detach it from any containing scopes.
 *
 * Returns `true` on the first call (caller may proceed with cleanup) and `false` if already
 * detached/disposed. In development builds, throws if `target` was not marked with {@link detachable}.
 *
 * @category Lifecycle
 */
export function detach(target: Disposer): boolean {
  const d = (target as unknown as DetachHost)[SYM_ON_DISPOSE];
  if (__DEV__ && d === undefined) {
    throw new Error("detach() target was not marked with detachable().");
  }
  if (d === true) {
    return false;
  }
  (target as unknown as DetachHost)[SYM_ON_DISPOSE] = true;
  if (d) {
    d._detach(target);
  }
  return true;
}

/**
 * Wrap an external cleanup callback into an idempotent {@link Disposer} that automatically
 * detaches from any containing scopes when invoked early and releases its callback reference.
 *
 * @category Lifecycle
 */
export function toDetachable(onDispose: Disposer): Disposer {
  const fn = detachable(function stop(): void {
    if (detach(stop)) {
      const d = onDispose;
      (onDispose as Disposer | null) = null;
      d();
    }
  });

  if (__DEV__) {
    aliasDevDispose(fn, onDispose);
  }

  return fn;
}
