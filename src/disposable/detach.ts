import { DETACH_SYMBOL } from "../base/global";
import { aliasDevDispose } from "./dev";
import type { Disposer } from "./types";

/** @internal */
export interface DetachListener {
  detach_(host: unknown): void;
}

/** @internal */
export type DetachHost = { [DETACH_SYMBOL]?: boolean | DetachListener };

class DetachSet extends Set<DetachListener> implements DetachListener {
  detach_(host: unknown): void {
    for (const s of this) {
      s.detach_(host);
    }
  }
}

/** @internal */
export const isHost = (value: unknown, host: unknown): boolean =>
  value === host || (value as { dispose?: unknown }).dispose === host;

/** @internal */
export function resolveDetachHost(value: unknown): DetachHost | true | undefined {
  const host = (
    (value as DetachHost)[DETACH_SYMBOL] !== undefined ? value : (value as { dispose?: DetachHost }).dispose
  ) as DetachHost | undefined;
  const slot = host?.[DETACH_SYMBOL];
  if (slot !== undefined) {
    return slot === true ? true : host;
  }
}

/**
 * Attach `listener` to `value`'s detach host if detachable.
 * Returns `0` if `value` is already detached (caller should skip storing it),
 * `1` if registered freshly (or not detachable), or `2` if `listener` was already
 * attached to `value`'s detach host (duplicate host within the same scope).
 * @internal
 */
export function registerDetach(value: unknown, listener: DetachListener): 0 | 1 | 2 {
  const host = resolveDetachHost(value);
  if (host === true) {
    return 0;
  }
  if (host) {
    const cur = host[DETACH_SYMBOL];
    if (!cur) {
      host[DETACH_SYMBOL] = listener;
    } else if (cur === listener) {
      return 2;
    } else if ((cur as { dispose?: unknown }).dispose) {
      host[DETACH_SYMBOL] = new DetachSet([cur as DetachListener, listener]);
    } else {
      const set = cur as DetachSet;
      if (set.has(listener)) {
        return 2;
      }
      set.add(listener);
    }
  }
  return 1;
}

/** @internal */
export function unsubDetach(host: DetachHost, listener: DetachListener): void {
  const cur = host[DETACH_SYMBOL];
  if (cur === listener) {
    host[DETACH_SYMBOL] = false;
  } else {
    (cur as DetachSet).delete(listener);
    if (!(cur as DetachSet).size) {
      host[DETACH_SYMBOL] = false;
    }
  }
}

/**
 * Shared, pre-detached no-op {@link Disposer} sentinel.
 *
 * Calling it does nothing, and registering it with any scope (`scope`, `scopeSet`, `scopeMap`,
 * `scopeOne`) skips storing it without retaining scope references (while still flushing any
 * previous entry on `scopeOne` / `scopeMap`).
 *
 * Use this in no-op early-return branches of functions whose signature returns a non-null
 * `Disposer` (prefer returning `undefined` when optional). Do not assign it as `.dispose` on a
 * live object registered in `scopeOne` / `scopeMap` / `scopeSet` — scopes inspect `.dispose` and
 * would skip storing that object; use a plain `() => {}` for a live object with no teardown.
 *
 * @category Lifecycle
 */
export const DETACHED_DISPOSER: Disposer = /* @__PURE__ */ (() => {
  const fn: Disposer = () => {};
  (fn as unknown as DetachHost)[DETACH_SYMBOL] = true;
  return fn;
})();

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
  (fn as unknown as DetachHost)[DETACH_SYMBOL] = false;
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
  const d = (target as unknown as DetachHost)[DETACH_SYMBOL];
  if (__DEV__ && d === undefined) {
    throw new Error("detach() target was not marked with detachable().");
  }
  if (d === true) {
    return false;
  }
  (target as unknown as DetachHost)[DETACH_SYMBOL] = true;
  if (d) {
    d.detach_(target);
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
