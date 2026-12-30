import type { ValueNode } from "../node";
import { batch } from "../reactivity";
import { runtime } from "../runtime";
import type { Cleanup, Owned, Readable, Writable } from "../types";
import {
  type BatchChannel,
  CollectionFlags,
  CollectionSubFlags,
  cancelDisposal,
  checkCollectionWrite,
  createCollectionSource,
  disposeCollection,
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
 * ReadonlyReactiveSet is a readonly interface for {@link ReactiveSet}.
 *
 * @category ReactiveSet
 */
export interface ReadonlyReactiveSet<V> extends Iterable<V> {
  /**
   * A {@link Readable} that emits the Set itself whenever it changes.
   *
   * @group Readable
   */
  readonly $: Readable<ReadonlyReactiveSet<V>>;
  /** Number of values in the set. */
  readonly size: number;
  /** Returns whether the set contains `value`. */
  has(value: V): boolean;
  /** Iterates over the same values as `values()`. */
  keys(): SetIterator<V>;
  /** Iterates over values in insertion order. */
  values(): SetIterator<V>;
  /** Iterates over `[value, value]` pairs in insertion order. */
  entries(): SetIterator<[V, V]>;
  /** Iterates over the same values as `values()`. */
  [Symbol.iterator](): SetIterator<V>;
  /** Calls `callbackfn` once per value in insertion order. */
  forEach(callbackfn: (value: V, value2: V, set: this) => void, thisArg?: unknown): void;
  /**
   * Subscribe synchronously to values added or deleted in the current batch.
   * May contain duplicate values; deduplicate with a Set if needed.
   * Only changes after registration are included, even within a batch.
   * The array is borrowed for the duration of the callback. Copy it to retain it.
   * Failed notifications are not replayed in later batches.
   * Callbacks must not mutate the source set itself.
   *
   * @group Events
   */
  onChanged(fn: (values: readonly V[]) => void): Cleanup;
  /**
   * Subscribe synchronously to values deleted, cleared, or disposed.
   * Only removals after registration are included, even within a batch.
   * Re-adding a value cancels its pending removal until this listener receives it.
   * If a callback throws, delivery continues for remaining values and listeners.
   * The flush rethrows the first error without retrying failed deliveries.
   * Callbacks must not mutate the source set itself.
   *
   * @group Events
   */
  onDisposeValue(fn: (value: V) => void): Cleanup;
}

/**
 * A reactive set with value ownership. Only the operations declared here are supported.
 * Inside `computed` or `watch`, `has` tracks a single value.
 * Reading `size` or iterating tracks the whole set.
 *
 * @category ReactiveSet
 */
export interface ReactiveSet<V> extends ReadonlyReactiveSet<V> {
  /** Adds `value` if absent and returns this set. */
  add(value: V): this;
  /** Removes `value` and returns whether it existed. */
  delete(value: V): boolean;
  /** Removes all values. */
  clear(): void;
  /** Replaces all values. Values kept in the new contents are not disposed. */
  replace(values: Iterable<V>): this;
}

class ReactiveSetImpl<V> extends Set<V> implements ReactiveSet<V>, ReactiveCollection {
  public flags_: CollectionFlags;
  public source_: Owned<Writable<any>> | null;
  public cleanup_: BatchChannel<V> | null;
  public changed_: BatchChannel<V> | null;
  public keys_: Map<V, ValueNode> | null;
  public __dev_disposed_at?: Error;

  public constructor(values?: Iterable<V> | null) {
    super();
    this.flags_ = CollectionFlags.KindSet;
    this.source_ = null;
    this.cleanup_ = null;
    this.changed_ = null;
    this.keys_ = null;
    if (values) {
      for (const value of values) {
        super.add(value);
      }
    }
  }

  public get $(): Readable<ReadonlyReactiveSet<V>> {
    return (this.source_ ??= createCollectionSource(this));
  }

  public onChanged(fn: (values: readonly V[]) => void): Cleanup {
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

  public override has(value: V): boolean {
    const exists = super.has(value);
    if (runtime.currentObserver_ !== null) {
      trackKey(this, value, exists ? true : MISSING);
    }
    return exists;
  }

  public override keys(): SetIterator<V> {
    trackCollection(this);
    return super.keys();
  }

  public override values(): SetIterator<V> {
    trackCollection(this);
    return super.values();
  }

  public override entries(): SetIterator<[V, V]> {
    trackCollection(this);
    return super.entries();
  }

  public override [Symbol.iterator](): SetIterator<V> {
    trackCollection(this);
    return super[Symbol.iterator]();
  }

  public override forEach(callbackfn: (value: V, value2: V, set: this) => void, thisArg?: unknown): void {
    trackCollection(this);
    // Native forEach passes this exact receiver as the third argument.
    super.forEach(callbackfn as Parameters<Set<V>["forEach"]>[0], thisArg);
  }

  public override add(value: V): this {
    if (__DEV__) {
      checkCollectionWrite(this);
    }
    if (!super.has(value)) {
      super.add(value);
      cancelDisposal(this.cleanup_, value);
      queueChannel(this.changed_, value);
      notifyCollectionKey(this, value, true);
    }
    return this;
  }

  public override delete(value: V): boolean {
    if (__DEV__) {
      checkCollectionWrite(this);
    }
    if (super.delete(value)) {
      queueChannel(this.cleanup_, value);
      queueChannel(this.changed_, value);
      notifyCollectionKey(this, value, MISSING);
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
      queueAllChannel(this.changed_, super.values());
      super.clear();
      notifyCollectionKey(this, MISSING);
    }
  }

  public replace(values: Iterable<V>): this {
    if (__DEV__) {
      checkCollectionWrite(this);
    }
    batch(() => {
      const list = super.size > 0 ? ([] as V[]) : null;
      for (const value of values) {
        list?.push(value);
        this.add(value);
      }
      if (list !== null) {
        let index = 0;
        for (const value of super.values()) {
          if (index < list.length && list[index] === value) {
            index++;
          } else if (!list.includes(value)) {
            this.delete(value);
          }
        }
      }
    });
    return this;
  }
}

/**
 * Creates a new {@link Owned} {@link ReactiveSet}.
 *
 * @category ReactiveSet
 */
export function reactiveSet<V>(values?: Iterable<V> | null): Owned<ReactiveSet<V>> {
  return new ReactiveSetImpl(values);
}
