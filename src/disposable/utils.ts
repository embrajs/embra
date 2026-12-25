import type { DisposableLike, Disposer, IDisposable } from "./types";

/**
 * Shared protocol symbol for early disposal detachment.
 * Slot values on a detachable resource:
 * `false` (alive, 0 scopes) | `DetachListener` (1 scope, or `DetachSet` for 2+ scopes) | `true` (disposed).
 * @internal
 */
export const SYM_ON_DISPOSE: unique symbol = /* @__PURE__ */ Symbol.for("embra/detach") as never;

/** @internal */
export interface DetachListener {
  _detach(host: unknown): void;
}

/** @internal */
export type DetachHost = { [SYM_ON_DISPOSE]?: boolean | DetachListener };

class DetachSet extends Set<DetachListener> implements DetachListener {
  _detach(host: unknown): void {
    for (const s of this) {
      s._detach(host);
    }
  }
}

/** @internal */
export const isHost = (value: unknown, host: unknown): boolean =>
  value === host || (value as { dispose?: unknown }).dispose === host;

/** @internal */
export function resolveDetachHost(value: unknown): DetachHost | true | undefined {
  const host = (
    (value as DetachHost)[SYM_ON_DISPOSE] !== undefined ? value : (value as { dispose?: DetachHost }).dispose
  ) as DetachHost | undefined;
  const slot = host?.[SYM_ON_DISPOSE];
  if (slot !== undefined) {
    return slot === true ? true : host;
  }
}

/** @internal */
export function attachDetach(host: DetachHost, listener: DetachListener): void {
  const cur = host[SYM_ON_DISPOSE];
  if (!cur) {
    host[SYM_ON_DISPOSE] = listener;
  } else if (cur !== listener) {
    if ((cur as { dispose?: unknown }).dispose) {
      host[SYM_ON_DISPOSE] = new DetachSet([cur as DetachListener, listener]);
    } else {
      (cur as DetachSet).add(listener);
    }
  }
}

/** @internal */
export function unsubDetach(host: DetachHost, listener: DetachListener): void {
  const cur = host[SYM_ON_DISPOSE];
  if (cur === listener) {
    host[SYM_ON_DISPOSE] = false;
  } else {
    (cur as DetachSet).delete(listener);
    if (!(cur as DetachSet).size) {
      host[SYM_ON_DISPOSE] = false;
    }
  }
}

/** @internal */
export const isFn = (v: unknown): v is (...args: any[]) => any => typeof v === "function";

/**
 * Check whether a value is a {@link DisposableLike} (a function, a TC39 `Disposable`, or an {@link IDisposable}).
 *
 * @category Lifecycle
 */
export function isDisposable(value: unknown): value is DisposableLike {
  // Keep `isFn(value?.dispose)` last so when native `Symbol.dispose` is undefined,
  // non-disposable inputs still return strict `false` instead of `undefined` without accessing `value["undefined"]`.
  return (
    isFn(value) ||
    (Symbol.dispose && isFn((value as Disposable)?.[Symbol.dispose])) ||
    isFn((value as IDisposable)?.dispose)
  );
}

/**
 * Dispose a {@link DisposableLike} value. No-op for `null` or `undefined`.
 * Errors thrown during disposal are propagated rather than swallowed.
 *
 * @category Lifecycle
 */
export function dispose(value: unknown): void {
  if (value) {
    // Prefer `.dispose()` over `isFn` so callable resources with `.dispose()` aren't accidentally invoked,
    // and `isFn` over `[Symbol.dispose]` so test mocks attaching `[Symbol.dispose]` (e.g. `vi.fn()`) still run.
    if (isFn((value as IDisposable).dispose)) {
      (value as IDisposable).dispose();
    } else if (isFn(value)) {
      (value as Disposer)();
    } else if (Symbol.dispose && isFn((value as Disposable)[Symbol.dispose])) {
      (value as Disposable)[Symbol.dispose]();
    }
  }
}

/**
 * Internal entry stored in disposal scopes.
 * @internal
 */
export interface ScopeEntry {
  /** Managed resource or disposer function. */
  v: unknown;
  /** Optional custom cleanup callback from `adopt()`. */
  f?: (value: any) => void;
}

/**
 * Run a single entry's cleanup function.
 * @internal
 */
export const disposeEntry = (entry: ScopeEntry): void => (entry.f ?? dispose)(entry.v);

/**
 * Throw collected disposal errors: rethrows a single error directly, or an `AggregateError` for multiple errors.
 * @internal
 */
export function throwErrors(errors: unknown[] | undefined): void {
  if (errors) {
    throw errors.length === 1 ? errors[0] : new AggregateError(errors);
  }
}

/**
 * Shared factory helper for iterable-or-options scope constructors.
 * @internal
 */
export function createIterableScope<T extends { useAll(v: Iterable<DisposableLike | null | undefined>): void }>(
  Ctor: new (options?: { name?: string }) => T,
  itemsOrOptions?: Iterable<DisposableLike | null | undefined> | { name?: string },
  maybeOptions?: { name?: string },
): T {
  const isIter = isFn((itemsOrOptions as Iterable<unknown> | undefined)?.[Symbol.iterator]);
  const s = new Ctor(isIter ? maybeOptions : (itemsOrOptions as { name?: string } | undefined));
  if (isIter) {
    s.useAll(itemsOrOptions as Iterable<DisposableLike | null | undefined>);
  }
  return s;
}
