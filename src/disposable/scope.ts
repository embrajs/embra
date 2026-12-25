import { assertAlive, flushScope, ScopeBase } from "./core";
import { isHost, registerDetach } from "./detach";
import { clearDevChildren, linkDevValue, registerDevScope } from "./dev";
import type { DisposableLike, OwnedScope, ScopeOptions } from "./types";
import { createIterableScope, dispose } from "./utils";

interface ArrayScopeState extends ScopeBase {
  items_: DisposableLike[] | null;
}

function drainArray(s: ArrayScopeState): unknown[] | undefined {
  const items = s.items_;
  s.items_ = null;
  if (items) {
    if (__DEV__) {
      clearDevChildren(s);
    }
    let errors: unknown[] | undefined;
    for (let i = items.length - 1; i >= 0; i--) {
      try {
        dispose(items[i]);
      } catch (err) {
        (errors ??= []).push(err);
      }
    }
    return errors;
  }
}

/**
 * Abstract base class for creating custom {@link Scope} subclasses with additional methods or state.
 *
 * @category Lifecycle
 */
export type AbstractScope = OwnedScope;

/**
 * Abstract base class for creating custom {@link Scope} subclasses with additional methods or state.
 *
 * @category Lifecycle
 */
export const AbstractScope: abstract new (options?: ScopeOptions) => OwnedScope = class
  extends ScopeBase
  implements OwnedScope, ArrayScopeState
{
  items_: DisposableLike[] | null = null;

  constructor(options?: ScopeOptions) {
    super(drainArray);
    if (__DEV__) {
      const isFactory = new.target === AbstractScope;
      registerDevScope(this, "scope", options?.name, isFactory ? scope : new.target, isFactory ? 6 : 5);
    }
  }

  get size(): number {
    return this.items_?.length ?? 0;
  }

  use<T extends DisposableLike | null | undefined>(value: T): T {
    assertAlive(this);
    if (value != null && registerDetach(value, this)) {
      (this.items_ ??= []).push(value);
      if (__DEV__) {
        linkDevValue(this, value);
      }
    }
    return value;
  }

  detach_(host: unknown): void {
    const items = this.items_;
    if (items) {
      for (let i = items.length - 1; i >= 0; i--) {
        if (isHost(items[i], host)) {
          items.splice(i, 1);
        }
      }
    }
  }

  useAll(items: Iterable<DisposableLike | null | undefined>): void {
    assertAlive(this);
    for (const item of items) {
      this.use(item);
    }
  }

  adopt<T>(value: T, onDispose: (value: T) => void): T {
    assertAlive(this);
    (this.items_ ??= []).push(() => onDispose(value));
    return value;
  }

  flush(): void {
    flushScope(this, drainArray);
  }
};

/**
 * Create an ordered (LIFO) disposal scope.
 *
 * @category Lifecycle
 */
export function scope(options?: ScopeOptions): OwnedScope;
/**
 * Create an ordered (LIFO) disposal scope pre-populated with disposable items.
 *
 * @category Lifecycle
 */
export function scope(items: Iterable<DisposableLike | null | undefined>, options?: ScopeOptions): OwnedScope;
export function scope(
  itemsOrOptions?: Iterable<DisposableLike | null | undefined> | ScopeOptions,
  maybeOptions?: ScopeOptions,
): OwnedScope {
  return createIterableScope(
    AbstractScope as unknown as new (
      options?: ScopeOptions,
    ) => OwnedScope,
    itemsOrOptions,
    maybeOptions,
  );
}
