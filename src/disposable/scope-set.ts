import {
  assertAlive,
  detachMap,
  drainMap,
  flushMapKey,
  flushScope,
  type MapScopeState,
  removeMapEntry,
  ScopeBase,
  setMapEntry,
} from "./core";
import { registerDevScope } from "./dev";
import type { DisposableLike, OwnedScope, ScopeOptions, ScopeSet } from "./types";
import { createIterableScope, type ScopeEntry } from "./utils";

class ScopeSetImpl extends ScopeBase implements OwnedScope<ScopeSet>, MapScopeState<unknown> {
  items_: Map<unknown, ScopeEntry> | null = null;
  dup_ = false;

  constructor(options?: ScopeOptions) {
    super(drainMap);
    if (__DEV__) {
      registerDevScope(this, "scopeSet", options?.name, scopeSet, 6);
    }
  }

  get size(): number {
    return this.items_?.size ?? 0;
  }

  use<T extends DisposableLike | null | undefined>(value: T): T {
    assertAlive(this);
    if (value != null && !this.has(value)) {
      setMapEntry(this, value, { v: value });
    }
    return value;
  }

  useAll(items: Iterable<DisposableLike | null | undefined>): void {
    assertAlive(this);
    for (const item of items) {
      this.use(item);
    }
  }

  adopt<T>(value: T, onDispose: (value: T) => void): T {
    assertAlive(this);
    if (!this.has(value)) {
      (this.items_ ??= new Map()).set(value, { v: value, f: onDispose });
    }
    return value;
  }

  has(value: unknown): boolean {
    return !!this.items_?.has(value);
  }

  remove(value: unknown): boolean {
    return !!removeMapEntry(this, value);
  }

  flush(): void;
  flush(value: unknown): void;
  flush(value?: unknown): void {
    if (arguments.length > 0) {
      flushMapKey(this, value);
    } else {
      flushScope(this, drainMap);
    }
  }

  detach_(host: unknown): void {
    const items = this.items_;
    if (items) {
      const entry = this.dup_ ? undefined : items.get(host);
      if (entry && !entry.f) {
        items.delete(host);
      } else {
        detachMap(this, host);
      }
    }
  }
}

/**
 * Create a deduplicated disposal scope keyed by resource reference.
 *
 * @category Lifecycle
 */
export function scopeSet(options?: ScopeOptions): OwnedScope<ScopeSet>;
/**
 * Create a deduplicated disposal scope pre-populated with disposable items.
 *
 * @category Lifecycle
 */
export function scopeSet(
  items: Iterable<DisposableLike | null | undefined>,
  options?: ScopeOptions,
): OwnedScope<ScopeSet>;
export function scopeSet(
  itemsOrOptions?: Iterable<DisposableLike | null | undefined> | ScopeOptions,
  maybeOptions?: ScopeOptions,
): OwnedScope<ScopeSet> {
  return createIterableScope(ScopeSetImpl, itemsOrOptions, maybeOptions);
}
