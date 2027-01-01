import { notSameValueZero } from "../../base/utils";
import { LinkFlags, NodeFlags } from "../constants";
import {
  flushSync,
  type Link,
  propagate,
  publishWatch,
  type Source,
  subscribeSource,
  ValueNode,
  type WatchNode,
} from "../node";
import { batch } from "../reactivity";
import { checkDevMutation, runtime } from "../runtime";
import type { Cleanup, EffectContext, Owned, Readable, Subscriber, Writable } from "../types";

export enum CollectionFlags {
  None = 0,
  Disposed = 1 << 0,
  KindList = 1 << 1,
  KindMap = 1 << 2,
  KindSet = 1 << 3,
}

export enum CollectionSubFlags {
  None = 0,
  Batch = 1 << 0,
}

// Only collection subscriptions attach to these internal sources. Each callback
// owns its pending items. The source value signals the final disposal flush.
export interface BatchChannel<T = any> extends ValueNode<boolean> {
  subHead_: BatchLink<T> | null;
}

interface BatchLink<T> extends Link {
  subNext_: BatchLink<T> | null;
  observer_: WatchNode & { callback_: Subscriber<boolean> & { items_: T[] | null; index_: number } };
}

export interface ReactiveCollection {
  flags_: CollectionFlags;
  source_: Owned<Writable> | null;
  $: Readable;
  cleanup_: BatchChannel | null;
  changed_?: BatchChannel | null;
  keys_?: Map<any, ValueNode> | null;
  __dev_disposed_at?: Error;
}

// Private sentinel for absent keys (distinct from any user value).
export const MISSING = /* @__PURE__ */ Symbol();

const SYNC_SUB = { sync: true, immediate: false } as const;
const NO_EQUAL = { equal: false } as const;

function createInternalValueNode<T>(value: T): ValueNode<T> {
  const node = new ValueNode(value, NO_EQUAL);
  if (__DEV__) {
    node.flags_ |= NodeFlags.Internal;
  }
  return node;
}

export function subscribeCollection(
  collection: ReactiveCollection,
  flags: CollectionSubFlags,
  fn: (value: any) => void,
): Cleanup {
  if (__DEV__) {
    checkDevMutation("effect registration");
  }
  if (collection.flags_ & CollectionFlags.Disposed) {
    return runtime.NOOP_;
  }
  const channel =
    flags & CollectionSubFlags.Batch
      ? (collection.cleanup_ ??= createInternalValueNode(false) as BatchChannel)
      : (collection.changed_ ??= createInternalValueNode(false) as BatchChannel);

  function deliver(this: EffectContext, closing: boolean) {
    const items = deliver.items_!;
    try {
      if (flags & CollectionSubFlags.Batch) {
        // Consume before invoking user code. A nested flush can cancel or
        // drain the unconsumed tail, preserving removal order.
        let failure: { error: unknown } | undefined;
        while (deliver.index_ < items.length && !((this as WatchNode).flags_ & NodeFlags.Disposed)) {
          try {
            fn.call(this, items[deliver.index_++]);
          } catch (error) {
            failure ??= { error };
          }
        }
        if (failure) throw failure.error;
      } else {
        // A borrowed key array stays stable even if the callback flushes.
        deliver.items_ = null;
        fn.call(this, items);
      }
    } finally {
      if (closing) {
        this.dispose();
      } else {
        deliver.index_ = 0;
        // Pop retains the backing store for the next small batch.
        while (items.length) items.pop();
        deliver.items_ ??= items;
      }
    }
  }
  deliver.index_ = 0;
  deliver.items_ = [] as any[] | null;
  return subscribeSource(channel, deliver, SYNC_SUB, false);
}

export function hasChannelListeners(channel: BatchChannel | null | undefined): channel is BatchChannel {
  return channel != null && channel.subHead_ !== null;
}

export function queueChannel<T>(channel: BatchChannel<T> | null, value: T): void {
  for (let link = channel?.subHead_; link; link = link.subNext_) {
    const listener = link.observer_.callback_;
    const items = (listener.items_ ??= []);
    if (items.length === listener.index_ || notSameValueZero(items[items.length - 1], value)) items.push(value);
  }
}

export function queueAllChannel<T>(channel: BatchChannel<T> | null, values: Iterable<T>): void {
  if (hasChannelListeners(channel)) {
    for (const value of values) {
      for (let link = channel.subHead_; link; link = link.subNext_) {
        (link.observer_.callback_.items_ ??= []).push(value);
      }
    }
  }
}

export function cancelDisposal<T>(channel: BatchChannel<T> | null, value: T): boolean {
  let pending = false;
  for (let link = channel?.subHead_; link; link = link.subNext_) {
    const listener = link.observer_.callback_;
    const items = listener.items_!;
    let index = listener.index_;
    while (index < items.length && notSameValueZero(items[index], value)) index++;
    if (index < items.length) {
      items.copyWithin(index, index + 1);
      items.pop();
    }
    if (items.length > listener.index_) pending = true;
  }
  return pending;
}

export function cancelDisposals<T>(channel: BatchChannel<T> | null, values: Iterable<T>): void {
  if (hasChannelListeners(channel)) {
    for (const value of values) {
      if (!cancelDisposal(channel, value)) break;
    }
  }
}

function disposeCollectionNode(collection: ReactiveCollection, node: ValueNode): void {
  if (__DEV__ && collection.__dev_disposed_at) {
    node.__dev_disposed_at = collection.__dev_disposed_at;
  }
  node.dispose();
}

export function createCollectionSource<T extends ReactiveCollection>(collection: T): Owned<Writable<T>> {
  const source = createInternalValueNode(collection);
  if (__DEV__) {
    (runtime.__dev_collectionBySource ??= new WeakMap()).set(source, collection);
  }
  if (collection.flags_ & CollectionFlags.Disposed) {
    disposeCollectionNode(collection, source as ValueNode<T>);
  }
  return source;
}

export function trackCollection(collection: ReactiveCollection): void {
  if (runtime.currentObserver_ !== null && !(collection.flags_ & CollectionFlags.Disposed)) {
    collection.$.get();
  }
}

export function trackKey<K>(collection: ReactiveCollection, key: K, value: any): void {
  if (!(collection.flags_ & CollectionFlags.Disposed)) {
    const observer = runtime.currentObserver_!;
    const last = (collection.source_ as ValueNode | null)?.subHead_?.subPrev_ as Link | undefined;
    if (
      last &&
      last.observer_ === observer &&
      (last.flags_ & LinkFlags.TrackPhase) === (observer.flags_ & NodeFlags.TrackPhase)
    ) {
      return;
    }
    const map = (collection.keys_ ??= new Map());
    let node = map.get(key);
    if (!node) {
      node = new ValueNode(value);
      node.flags_ = NodeFlags.KindEphemeral;
      if (__DEV__) {
        node.flags_ |= NodeFlags.Internal;
        (runtime.__dev_collectionBySource ??= new WeakMap()).set(node, collection);
      }
      (node as unknown as WatchNode).callback_ = () => {
        map.delete(key);
        if (!map.size) {
          collection.keys_ = null;
        }
      };
      map.set(key, node);
    }
    node.get();
  }
}

function setKeyNode(node: ValueNode, value: any, dirty: Source[] | undefined): void {
  if (__DEV__ && dirty !== undefined) {
    const prev = node.value_;
    node.set(value);
    if (notSameValueZero(prev, value)) {
      dirty.push(node);
    }
  } else {
    node.set(value);
  }
}

export function notifyCollectionKey(collection: ReactiveCollection, key: any, value?: any): void {
  const keys = collection.keys_;
  const target = key === MISSING ? keys : keys?.get(key);
  if (target) {
    notifyTrackedKey(collection, target, value);
  } else {
    notifyCollection(collection);
  }
}

// Keep the batch closure off writes without a matching key subscriber.
function notifyTrackedKey(collection: ReactiveCollection, target: ValueNode | Map<any, ValueNode>, value: any): void {
  batch(() => {
    const dirty: Source[] | undefined = __DEV__ && runtime.__dev_spy ? [] : undefined;
    if (target === collection.keys_) {
      for (const node of target.values()) {
        setKeyNode(node, MISSING, dirty);
      }
    } else {
      setKeyNode(target as ValueNode, value, dirty);
    }
    notifyCollection(collection, dirty);
  });
}

function publishChannel(channel: BatchChannel | null | undefined): void {
  for (let link = channel?.subHead_; link; link = link.subNext_) {
    const sub = link.observer_;
    const fn = sub.callback_;
    if (fn.items_ && fn.items_.length > fn.index_) publishWatch(link, sub.flags_);
  }
}

export function notifyCollection(collection: ReactiveCollection, dirtyKeys?: Source[]): void {
  if (__DEV__) {
    const prevDirty = runtime.__dev_dirtyKeys;
    runtime.__dev_dirtyKeys = dirtyKeys;
    try {
      runtime.__dev_spy?.({
        type: "set",
        node: collection,
        prevValue: collection,
        nextValue: collection,
        changed: true,
      });
    } finally {
      runtime.__dev_dirtyKeys = prevDirty;
    }
  }
  const { cleanup_, changed_, source_ } = collection;
  publishChannel(cleanup_);
  publishChannel(changed_);
  if (source_ !== null) propagate(source_ as ValueNode);
  flushSync();
}

export function checkCollectionWrite(collection: ReactiveCollection): void {
  if (collection.flags_ & CollectionFlags.Disposed) {
    if (collection.__dev_disposed_at) {
      console.error(`${collection.constructor.name.replace(/Impl$/, "")} disposed at:`, collection.__dev_disposed_at);
    }
    const err = new Error("disposed");
    runtime.__dev_devtoolsHook?.onError?.(collection, err);
    throw err;
  }
  checkDevMutation("write");
}

export function disposeCollection<V>(collection: ReactiveCollection, values: Iterable<V>): void {
  if (!(collection.flags_ & CollectionFlags.Disposed)) {
    if (__DEV__) {
      checkDevMutation("dispose");
    }
    collection.flags_ |= CollectionFlags.Disposed;
    if (__DEV__) {
      collection.__dev_disposed_at = new Error();
      runtime.__dev_spy?.({ type: "dispose", node: collection });
    }
    if (collection.source_ !== null) {
      disposeCollectionNode(collection, collection.source_ as ValueNode);
    }
    const keys = collection.keys_;
    if (keys) {
      collection.keys_ = null;
      for (const node of keys.values()) {
        disposeCollectionNode(collection, node);
      }
    }
    const changed = collection.changed_;
    if (changed != null) {
      collection.changed_ = null;
      disposeCollectionNode(collection, changed);
    }
    const cleanup = collection.cleanup_;
    if (cleanup !== null) {
      collection.cleanup_ = null;
      queueAllChannel(cleanup, values);
      // Leave cleanup undisposed so batched disposal still flushes; deliver(true) detaches listeners.
      if (__DEV__) cleanup.__dev_disposed_at = collection.__dev_disposed_at;
      cleanup.set(true);
    }
  }
}
