import { isFn } from "../base/utils";
import type { DisposableLike, Disposer, IDisposable } from "./types";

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
