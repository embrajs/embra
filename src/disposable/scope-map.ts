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
import type { DisposableLike, OwnedScope, ScopeMap, ScopeOptions } from "./types";
import type { ScopeEntry } from "./utils";

class ScopeMapImpl<K> extends ScopeBase implements OwnedScope<ScopeMap<K>>, MapScopeState<K> {
  items_: Map<K, ScopeEntry> | null = null;
  dup_ = false;

  constructor(options?: ScopeOptions) {
    super(drainMap);
    if (__DEV__) {
      registerDevScope(this, "scopeMap", options?.name, scopeMap, 5);
    }
  }

  get size(): number {
    return this.items_?.size ?? 0;
  }

  use<T extends DisposableLike | null | undefined>(key: K, value: T): T {
    assertAlive(this);
    if (value == null) {
      flushMapKey(this, key);
      return value;
    }
    const existing = this.items_?.get(key);
    if (!existing || existing.f || existing.v !== value) {
      if (existing) {
        flushMapKey(this, key);
        assertAlive(this);
      }
      setMapEntry(this, key, { v: value });
    }
    return value;
  }

  adopt<T>(key: K, value: T, onDispose: (value: T) => void): T {
    assertAlive(this); // Abort listeners run before the scope drains its entries.
    flushMapKey(this, key);
    assertAlive(this); // The previous entry's cleanup can dispose the scope.
    (this.items_ ??= new Map()).set(key, { v: value, f: onDispose });
    return value;
  }

  get(key: K): unknown {
    return this.items_?.get(key)?.v;
  }

  has(key: K): boolean {
    return !!this.items_?.has(key);
  }

  keys(): IterableIterator<K> {
    return ((this.items_ ?? ([] as K[])) as unknown as Map<K, unknown>).keys();
  }

  remove(key: K): unknown {
    return removeMapEntry(this, key)?.v;
  }

  flush(): void;
  flush(key: K): void;
  flush(key?: K): void {
    if (arguments.length > 0) {
      flushMapKey(this, key as K);
    } else {
      flushScope(this, drainMap);
    }
  }

  detach_(host: unknown): void {
    detachMap(this, host);
  }
}

/**
 * Create a keyed refreshable disposal scope. Replacing an existing key disposes its previous resource first.
 *
 * @category Lifecycle
 */
export function scopeMap<K = unknown>(options?: ScopeOptions): OwnedScope<ScopeMap<K>> {
  return new ScopeMapImpl<K>(options);
}
