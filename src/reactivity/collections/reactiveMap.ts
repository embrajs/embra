import { notSameValueZero } from "../../base/utils";
import type { ValueNode } from "../node";
import { batch } from "../reactivity";
import { runtime } from "../runtime";
import type { Cleanup, Owned, Readable, Writable } from "../types";
import {
  type BatchChannel,
  CollectionFlags,
  CollectionSubFlags,
  cancelDisposal,
  cancelDisposals,
  checkCollectionWrite,
  createCollectionSource,
  disposeCollection,
  hasChannelListeners,
  MISSING,
  notifyCollectionKey,
  queueAllChannel,
  queueChannel,
  type ReactiveCollection,
  subscribeCollection,
  trackCollection,
  trackKey,
} from "./utils";

/**
 * ReadonlyReactiveMap is a readonly interface for {@link ReactiveMap}.
 *
 * @category ReactiveMap
 */
export interface ReadonlyReactiveMap<K, V> extends Iterable<[K, V]> {
  /**
   * A {@link Readable} that emits the Map itself whenever it changes.
   *
   * @group Readable
   */
  readonly $: Readable<ReadonlyReactiveMap<K, V>>;
  /** Number of entries in the map. */
  readonly size: number;
  /** Returns the value at `key`, or `undefined` if the key is absent. */
  get(key: K): V | undefined;
  /** Returns whether the map contains `key`. */
  has(key: K): boolean;
  /** Iterates over keys in insertion order. */
  keys(): MapIterator<K>;
  /** Iterates over values in insertion order. */
  values(): MapIterator<V>;
  /** Iterates over key-value pairs in insertion order. */
  entries(): MapIterator<[K, V]>;
  /** Iterates over the same pairs as `entries()`. */
  [Symbol.iterator](): MapIterator<[K, V]>;
  /** Calls `callbackfn` once per entry in insertion order. */
  forEach(callbackfn: (value: V, key: K, map: this) => void, thisArg?: unknown): void;
  /**
   * Subscribe synchronously to dirty keys modified in the current batch.
   * May contain duplicate keys; deduplicate with a Set if needed.
   * Only changes after registration are included, even within a batch.
   * The array is borrowed for the duration of the callback. Copy it to retain it.
   * Failed notifications are not replayed in later batches.
   * Callbacks must not mutate the source map itself.
   *
   * @group Events
   */
  onChanged(fn: (keys: readonly K[]) => void): Cleanup;
  /**
   * Subscribe synchronously to values removed, overwritten, cleared, or disposed.
   * Only removals after registration are included, even within a batch.
   * Re-adding a value cancels its pending removal until this listener receives it.
   * If a callback throws, delivery continues for remaining values and listeners.
   * The flush rethrows the first error without retrying failed deliveries.
   * Callbacks must not mutate the source map itself.
   *
   * @group Events
   */
  onDisposeValue(fn: (value: V) => void): Cleanup;
}

/**
 * A reactive map with value ownership. Only the operations declared here are supported.
 * Inside `computed` or `watch`, `get` and `has` track a single key.
 * Reading `size` or iterating tracks the whole map.
 *
 * @category ReactiveMap
 */
export interface ReactiveMap<K, V> extends ReadonlyReactiveMap<K, V> {
  /** Adds or updates the entry at `key` and returns this map. */
  set(key: K, value: V): this;
  /** Removes the entry at `key` and returns whether it existed. */
  delete(key: K): boolean;
  /** Removes all entries. */
  clear(): void;
  /** Moves an entry from `key` to `newKey` without disposing its value. */
  rename(key: K, newKey: K): void;
  /** Replaces all entries. Values kept in the new contents are not disposed. */
  replace(entries: Iterable<readonly [K, V]>): this;
}

class ReactiveMapImpl<K, V> extends Map<K, V> implements ReactiveMap<K, V>, ReactiveCollection {
  public flags_: CollectionFlags;
  public source_: Owned<Writable<any>> | null;
  public cleanup_: BatchChannel<V> | null;
  public changed_: BatchChannel<K> | null;
  public keys_: Map<K, ValueNode> | null;
  public __dev_disposed_at?: Error;

  public constructor(entries?: Iterable<readonly [K, V]> | null) {
    super();
    this.flags_ = CollectionFlags.KindMap;
    this.source_ = null;
    this.cleanup_ = null;
    this.changed_ = null;
    this.keys_ = null;
    if (entries) {
      for (const [key, value] of entries) {
        super.set(key, value);
      }
    }
  }

  public get $(): Readable<ReadonlyReactiveMap<K, V>> {
    return (this.source_ ??= createCollectionSource(this));
  }

  public onChanged(fn: (keys: readonly K[]) => void): Cleanup {
    return subscribeCollection(this, CollectionSubFlags.None, fn);
  }

  public onDisposeValue(fn: (value: V) => void): Cleanup {
    return subscribeCollection(this, CollectionSubFlags.Batch, fn);
  }

  public dispose(): void {
    disposeCollection(this, super.values());
  }

  public override get size(): number {
    trackCollection(this);
    return super.size;
  }

  public override get(key: K): V | undefined {
    const value = super.get(key);
    if (runtime.currentObserver_ !== null) {
      trackKey(this, key, value !== undefined || super.has(key) ? value : MISSING);
    }
    return value;
  }

  public override has(key: K): boolean {
    const exists = super.has(key);
    if (runtime.currentObserver_ !== null) {
      trackKey(this, key, exists ? super.get(key) : MISSING);
    }
    return exists;
  }

  public override keys(): MapIterator<K> {
    trackCollection(this);
    return super.keys();
  }

  public override values(): MapIterator<V> {
    trackCollection(this);
    return super.values();
  }

  public override entries(): MapIterator<[K, V]> {
    trackCollection(this);
    return super.entries();
  }

  public override [Symbol.iterator](): MapIterator<[K, V]> {
    trackCollection(this);
    return super[Symbol.iterator]();
  }

  public override forEach(callbackfn: (value: V, key: K, map: this) => void, thisArg?: unknown): void {
    trackCollection(this);
    // Native forEach passes this exact receiver as the third argument.
    super.forEach(callbackfn as Parameters<Map<K, V>["forEach"]>[0], thisArg);
  }

  public override set(key: K, value: V): this {
    if (__DEV__) {
      checkCollectionWrite(this);
    }
    const oldValue = super.get(key);
    if (oldValue !== undefined || super.has(key)) {
      if (!notSameValueZero(oldValue, value)) {
        return this;
      }
      queueChannel(this.cleanup_, oldValue!);
    }
    super.set(key, value);
    cancelDisposal(this.cleanup_, value);
    queueChannel(this.changed_, key);
    notifyCollectionKey(this, key, value);
    return this;
  }

  public override delete(key: K): boolean {
    if (__DEV__) {
      checkCollectionWrite(this);
    }
    const oldValue = hasChannelListeners(this.cleanup_) ? super.get(key) : undefined;
    if (super.delete(key)) {
      queueChannel(this.cleanup_, oldValue!);
      queueChannel(this.changed_, key);
      notifyCollectionKey(this, key, MISSING);
      return true;
    }
    return false;
  }

  public override clear(): void {
    if (__DEV__) {
      checkCollectionWrite(this);
    }
    if (super.size > 0) {
      queueAllChannel(this.cleanup_, super.values());
      queueAllChannel(this.changed_, super.keys());
      super.clear();
      notifyCollectionKey(this, MISSING);
    }
  }

  public rename(key: K, newKey: K): void {
    if (__DEV__) {
      checkCollectionWrite(this);
    }
    if (notSameValueZero(key, newKey) && super.has(key)) {
      batch(() => {
        const value = super.get(key)!;
        this.delete(key);
        this.set(newKey, value);
        cancelDisposal(this.cleanup_, value);
      });
    }
  }

  public replace(entries: Iterable<readonly [K, V]>): this {
    if (__DEV__) {
      checkCollectionWrite(this);
    }
    batch(() => {
      const keys = super.size > 0 ? ([] as K[]) : null;
      for (const [key, value] of entries) {
        keys?.push(key);
        this.set(key, value);
      }
      if (keys !== null) {
        let index = 0;
        for (const key of super.keys()) {
          if (index < keys.length && keys[index] === key) {
            index++;
          } else if (!keys.includes(key)) {
            this.delete(key);
          }
        }
      }
      cancelDisposals(this.cleanup_, super.values());
    });
    return this;
  }
}

/**
 * Creates a new {@link Owned} {@link ReactiveMap}.
 *
 * @category ReactiveMap
 */
export function reactiveMap<K, V>(entries?: Iterable<readonly [K, V]> | null): Owned<ReactiveMap<K, V>> {
  return new ReactiveMapImpl(entries);
}
