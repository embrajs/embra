import { notSameValueZero } from "../base/utils";
import { detach, detachable } from "../disposable/detach";
import { markDevDisposed, registerDevScope } from "../disposable/dev";
import { appendSub, type IDepItem, type IDepList, type ISubItem, type ISubList, removeSub } from "./broadcast";
import { CONTRACT_SYMBOL, CONTRACT_VERSION, LinkFlags, NodeFlags } from "./constants";
import { checkDevMutation, clearDevCauses, QueueFlags, runtime } from "./runtime";
import type {
  Cleanup,
  EffectContext,
  Equality,
  NormalizedEquality,
  Readable,
  ReadableOptions,
  Setter,
  SubscribeOptions,
  Subscriber,
  WatchEffect,
  Writable,
} from "./types";

export type Source<T = any> = ValueNode<T> | ComputedNode<T>;
export type Observer = ComputedNode | WatchNode;

/**
 * Groups multiple writes into a single synchronous notification flush at the end
 * of the outermost batch. Nested batches defer flushing until the outer batch
 * completes. Writes take effect even when the body throws. Synchronous notifications
 * finish before the first error is rethrown. Async notifications stay scheduled.
 *
 * @category Effects & Scheduling
 */
export function batch<T>(fn: () => T): T {
  return runBatch(fn);
}

export function runBatch<T>(fn: () => T, initial?: WatchNode): T {
  const outer = !(runtime.syncQueue_.flags_ & QueueFlags.Running);
  if (outer) {
    runtime.syncQueue_.flags_ |= QueueFlags.Running;
    if (__DEV__) {
      runtime.__dev_spy?.({ type: "batch-start" });
    }
  }
  try {
    const result = fn();
    if (outer && runtime.syncQueue_.head_ < runtime.syncQueue_.tail_) {
      flushEffects(NodeFlags.None);
    }
    if (__DEV__) {
      if (outer) {
        runtime.__dev_spy?.({ type: "batch-end" });
      }
    }
    return result;
  } catch (error) {
    // A failed registration has no disposer to return. Detach it before draining its writes.
    try {
      initial?.dispose();
    } catch {
      // Cleanup can also throw after a successful registration and a failed flush.
    }
    if (outer) {
      try {
        flushEffects(NodeFlags.None);
      } catch {
        // Preserve the first error.
      }
      if (__DEV__) {
        runtime.__dev_spy?.({ type: "batch-end", error });
      }
    }
    throw error;
  } finally {
    if (outer) {
      runtime.syncQueue_.flags_ &= ~QueueFlags.Running;
    }
  }
}

export interface Link extends ISubItem, IDepItem {
  // Watch links use Published for a publication and PublishedMulti for two or more.
  flags_: LinkFlags;
  subNext_: Link | null;
  subPrev_: Link | null;
  depNext_: Link | null;
  source_: Source;
  observer_: Observer;
  // Only Watch inputs retain a consumed value; Computed inputs leave this null.
  value_: any;
}

function createLink(source: Source, observer: Observer): Link {
  return {
    flags_: LinkFlags.None,
    subNext_: null,
    subPrev_: null,
    depNext_: null,
    source_: source,
    observer_: observer,
    value_: null,
  };
}

function defineNode<T>(ctor: unknown, proto: Record<PropertyKey, any>, parent?: object): T {
  if (parent) {
    Object.setPrototypeOf(proto, parent);
  } else {
    proto[CONTRACT_SYMBOL] = CONTRACT_VERSION;
  }
  (ctor as any).prototype = proto;
  return ctor as T;
}

interface ValueNode<T = any> extends ISubList, Writable<T> {
  // Keep the shared Source fields in the same construction order as ComputedNode.
  flags_: NodeFlags;
  subHead_: Link | null;
  [CONTRACT_SYMBOL]: CONTRACT_VERSION;
  name: string;
  value_: T;
  equal_: NormalizedEquality<T>;
  __dev_disposed_at?: Error;
  value: T;
  get(): T;
  peek(): T;
  set(value: T): void;
  update(updater: (value: T) => T): void;
  dispose(): void;
  subscribe(callback: Subscriber, options?: SubscribeOptions): Cleanup;
  toJSON(key?: string): unknown;
  toString(): string;
  valueOf(): T;
}

interface ValueNodeConstructor {
  new <T = any>(value: T, options?: ReadableOptions<T>): ValueNode<T>;
  prototype: ValueNode;
}

interface ComputedNode<T = any> extends ISubList, IDepList, Readable<T> {
  // Keep the shared Source fields in the same construction order as ValueNode.
  flags_: NodeFlags;
  subHead_: Link | null;
  [CONTRACT_SYMBOL]: CONTRACT_VERSION;
  name: string;
  value_: T | undefined;
  readonly value: T;
  equal_: NormalizedEquality<T>;
  get(): T;
  peek(): T;
  depHead_: Link | null;
  // The confirmed tail during collection; the actual tail outside collection.
  depTail_: Link | null;
  compute_: ((...values: any[]) => T) | null;
  /** Development-only declared static dependencies for `derived()` nodes; cleared on dispose. */
  __dev_staticDeps?: Source[] | null;
  dispose(): void;
  subscribe(callback: Subscriber, options?: SubscribeOptions): Cleanup;
  toJSON(key?: string): unknown;
  toString(): string;
  valueOf(): T;
}

interface ComputedNodeConstructor {
  new <T = any>(compute: (...values: any[]) => T, options?: ReadableOptions<T>): ComputedNode<T>;
  prototype: ComputedNode;
}

const sourceProto = /* @__PURE__ */ (() =>
  ({
    [CONTRACT_SYMBOL]: CONTRACT_VERSION,

    get value(): any {
      return this.get();
    },

    get(): any {
      const observer = runtime.currentObserver_;
      if (this.flags_ & (NodeFlags.Dirty | NodeFlags.Pending | NodeFlags.Running)) {
        updateComputed(this as ComputedNode, trackDependency);
        if (observer === null && this.subHead_ === null) {
          scheduleDisconnect(this as ComputedNode);
        }
      }
      if (observer !== null && !(this.flags_ & NodeFlags.Disposed)) {
        trackDependency(this, observer);
      }
      return this.value_;
    },

    peek(): any {
      if (
        this.flags_ & NodeFlags.KindComputedNode &&
        this.flags_ & (NodeFlags.Dirty | NodeFlags.Pending | NodeFlags.Running)
      ) {
        updateComputed(this as ComputedNode);
        if (this.subHead_ === null) {
          scheduleDisconnect(this as ComputedNode);
        }
      }
      return this.value_;
    },

    toJSON(key?: string): unknown {
      const value = this.get() as { toJSON?: (key?: string) => unknown } | null | undefined;
      return value?.toJSON ? value.toJSON(key) : value;
    },

    toString(): string {
      return String(this.get());
    },

    valueOf(): any {
      return this.get();
    },

    subscribe(callback: Subscriber, options?: SubscribeOptions): Cleanup {
      return subscribeSource(this, callback, options, true);
    },

    dispose(): void {
      const prevFlags = this.flags_;
      if (!(prevFlags & NodeFlags.Disposed)) {
        if (__DEV__ && !(prevFlags & NodeFlags.Internal)) {
          checkDevMutation("dispose");
        }
        const isComputed = prevFlags & NodeFlags.KindComputedNode;
        this.flags_ = isComputed | NodeFlags.Disposed;

        if (__DEV__) {
          // Keep the cached value's initialization state and derived identity for inspect().
          this.flags_ |= prevFlags & (NodeFlags.Initialized | NodeFlags.DepsStatic);
          if (!isComputed) {
            (this as ValueNode).__dev_disposed_at ??= new Error();
          }
          if (!(prevFlags & NodeFlags.Internal)) {
            runtime.__dev_spy?.({ type: "dispose", node: this });
          }
        }

        if (isComputed) {
          (this as ComputedNode).depTail_ = null;
          trimDependencies(this as ComputedNode);
          (this as ComputedNode).compute_ = null;
          if (__DEV__) {
            (this as ComputedNode).__dev_staticDeps = null;
          }
        }

        let link = this.subHead_;
        this.subHead_ = null;
        while (link !== null) {
          const next = link.subNext_;
          link.subPrev_ = link.subNext_ = null;
          const observer = link.observer_;
          if (
            (observer.flags_ & (NodeFlags.KindSubscriberNode | NodeFlags.DepsStatic)) ===
            (NodeFlags.KindSubscriberNode | NodeFlags.DepsStatic)
          ) {
            (observer as WatchNode).dispose();
          }
          link = next;
        }
      }
    },
  }) satisfies ThisType<ValueNode | ComputedNode>)();

const ValueNode: ValueNodeConstructor = /* @__PURE__ */ defineNode(
  function ValueNode<T>(this: ValueNode<T>, value: T, options?: ReadableOptions<T>) {
    this.flags_ = NodeFlags.None;
    this.subHead_ = null;
    this.name = options?.name ?? "";
    this.value_ = value;
    this.equal_ = options?.equal ?? null;
  },
  {
    get value(): any {
      return this.get();
    },

    set value(value: any) {
      this.set(value);
    },

    get(): any {
      const observer = runtime.currentObserver_;
      if (observer !== null && !(this.flags_ & NodeFlags.Disposed)) {
        trackDependency(this, observer);
      }
      return this.value_;
    },

    set(value: any): void {
      if (__DEV__) {
        if (this.flags_ & NodeFlags.Disposed) {
          if (this.__dev_disposed_at) {
            console.error("ValueNode disposed at:", this.__dev_disposed_at);
          }
          const err = new Error("disposed");
          runtime.__dev_devtoolsHook?.onError?.(this, err);
          throw err;
        }
        checkDevMutation("write");
      }
      const equal = this.equal_;
      const prev = this.value_;
      if (equal === null ? notSameValueZero(prev, value) : equal === false || different(equal, prev, value)) {
        if (__DEV__) {
          const prevValue = this.value_;
          this.value_ = value;
          if (!(this.flags_ & NodeFlags.Internal)) {
            runtime.__dev_spy?.({ type: "set", node: this, prevValue, nextValue: value, changed: true });
          }
        } else {
          this.value_ = value;
        }
        if (this.subHead_ !== null) {
          propagate(this);
          flushSync();
        }
      } else {
        if (__DEV__) {
          if (!(this.flags_ & NodeFlags.Internal)) {
            runtime.__dev_spy?.({ type: "set", node: this, prevValue: this.value_, nextValue: value, changed: false });
          }
        }
      }
    },

    update(updater: (value: any) => any): void {
      this.set(updater(this.value_));
    },
  } satisfies ThisType<ValueNode>,
  sourceProto,
);

const ComputedNode: ComputedNodeConstructor = /* @__PURE__ */ defineNode(function ComputedNode<T>(
  this: ComputedNode<T>,
  compute: (...values: any[]) => T,
  options?: ReadableOptions<T>,
) {
  this.flags_ = NodeFlags.KindComputedNode | NodeFlags.Dirty;
  this.subHead_ = null;
  this.name = options?.name ?? "";
  this.value_ = undefined;
  this.equal_ = options?.equal ?? null;
  this.depHead_ = null;
  this.depTail_ = null;
  this.compute_ = compute;
}, sourceProto);

interface Lens<T = any, S = T> extends Writable<T, S> {
  [CONTRACT_SYMBOL]: CONTRACT_VERSION;
  lens_: Source<T>;
  value: T;
  get(): T;
  peek(): T;
  set: Setter<S>;
  update(updater: (value: T) => S): void;
  subscribe(callback: Subscriber<T>, options?: SubscribeOptions): Cleanup;
  toJSON(key?: string): unknown;
  toString(): string;
  valueOf(): T;
}

interface LensConstructor {
  new <T = any, S = T>(source: Source<T>, set: Setter<S>): Lens<T, S>;
  prototype: Lens;
}

const Lens: LensConstructor = /* @__PURE__ */ defineNode(
  function Lens<T, S>(this: Lens<T, S>, source: Source<T>, set: Setter<S>) {
    this.lens_ = source;
    this.set = set;
  },
  {
    get(): any {
      return this.lens_.get();
    },

    get value(): any {
      return this.lens_.get();
    },

    set value(value: any) {
      this.set(value);
    },

    peek(): any {
      return this.lens_.peek();
    },

    update(updater: (value: any) => any): void {
      this.set(updater(this.peek()));
    },

    toJSON(key?: string): unknown {
      const value = this.get() as { toJSON?: (key?: string) => unknown } | null | undefined;
      return value?.toJSON ? value.toJSON(key) : value;
    },

    toString(): string {
      return String(this.get());
    },

    valueOf(): any {
      return this.get();
    },

    subscribe(callback: Subscriber, options?: SubscribeOptions): Cleanup {
      return this.lens_.subscribe(callback, options);
    },
  } satisfies ThisType<Lens>,
);

declare class WatchNode implements IDepList, EffectContext {
  flags_: NodeFlags;
  depHead_: Link | null;
  depTail_: Link | null;
  cleanup_: Cleanup | null;
  callback_: (this: EffectContext, value?: any) => void | Cleanup;
  dispose: Cleanup;
  __dev_name?: string;
  constructor(callback: WatchEffect, flags: NodeFlags);
}

function WatchNode(this: WatchNode, callback: WatchEffect, flags: NodeFlags) {
  if (__DEV__) {
    checkDevMutation("effect registration");
    if (callback.name) {
      this.__dev_name = callback.name;
    }
  }
  this.flags_ = NodeFlags.KindSubscriberNode | NodeFlags.Connected | flags;
  this.depHead_ = null;
  this.depTail_ = null;
  this.cleanup_ = null;
  this.callback_ = callback;

  this.dispose = detachable((): void => {
    if (__DEV__ && !(this.flags_ & NodeFlags.Disposed)) {
      checkDevMutation("dispose");
    }
    if (detach(this.dispose)) {
      this.flags_ |= NodeFlags.Disposed;
      if (__DEV__) {
        if (!(this.flags_ & NodeFlags.Internal)) {
          markDevDisposed(this, this.dispose);
          runtime.__dev_spy?.({ type: "dispose", node: this });
        }
      }
      if (!(this.flags_ & NodeFlags.Running)) {
        finalizeEffectDisposal(this);
      }
    }
  });
}

function different(equal: Equality, previous: any, next: any): boolean {
  const previousObserver = runtime.currentObserver_;
  runtime.currentObserver_ = null;
  if (__DEV__) {
    runtime.__dev_currentComputation = (runtime.__dev_currentComputation! | 0) + 1;
  }
  try {
    return !equal(previous, next);
  } finally {
    runtime.currentObserver_ = previousObserver;
    if (__DEV__) {
      runtime.__dev_currentComputation!--;
    }
  }
}

const sleepQueue: ComputedNode[] = [];
let sleepScheduled = false;

function scheduleDisconnect(node: ComputedNode): void {
  if (!(node.flags_ & NodeFlags.QueuedDisconnect)) {
    node.flags_ |= NodeFlags.QueuedDisconnect;
    sleepQueue.push(node);
    if (!sleepScheduled) {
      sleepScheduled = true;
      queueMicrotask(flushSleepQueue);
    }
  }
}

function flushSleepQueue(): void {
  sleepScheduled = false;
  for (let i = 0; i < sleepQueue.length; i++) {
    const node = sleepQueue[i];
    node.flags_ &= ~NodeFlags.QueuedDisconnect;
    const deps = releaseUnusedSource(node);
    if (deps !== null) {
      unlinkDependencies(deps);
    }
  }
  sleepQueue.length = 0;
}

function releaseUnusedSource(source: Source): Link | null {
  const flags = source.flags_;
  if (source.subHead_ === null && !(flags & NodeFlags.Disposed)) {
    if (flags & NodeFlags.KindComputedNode) {
      (source as ComputedNode).flags_ = (flags | NodeFlags.Dirty) & ~NodeFlags.Connected;
      const deps = (source as ComputedNode).depHead_;
      (source as ComputedNode).depHead_ = (source as ComputedNode).depTail_ = null;
      return deps;
    }
    if (flags & NodeFlags.KindEphemeral) {
      (source as unknown as WatchNode).callback_();
    }
  }
  return null;
}

function unlinkDependencies(first: Link | null): void {
  let link = first;
  let stack: Link | null = null;
  // No user callbacks run here. Unlinked subNext pointers hold the local stack;
  // depNext remains intact for static inputs and resumes the next sibling.
  while (link !== null || stack !== null) {
    if (link === null) {
      const frame: Link = stack!;
      stack = frame.subNext_;
      frame.subNext_ = null;
      link = frame.depNext_;
      continue;
    }
    const next: Link | null = link.depNext_;
    const source = link.source_;
    if (link.subPrev_ !== null) {
      removeSub(source, link);
      const deps = releaseUnusedSource(source);
      if (deps !== null) {
        if (next !== null) {
          link.subNext_ = stack;
          stack = link;
        }
        link = deps;
        continue;
      }
    }
    link = next;
  }
}

function trackDependency(source: Source, observer: Observer): void {
  const tail = observer.depTail_;
  if (tail !== null && tail.source_ === source) {
    return;
  }
  const phase = observer.flags_ & NodeFlags.TrackPhase;
  let link = tail !== null ? tail.depNext_ : observer.depHead_;
  if (link === null || link.source_ !== source) {
    const last = source.subHead_ !== null ? (source.subHead_.subPrev_ as Link) : null;
    if (last !== null && last.observer_ === observer && (last.flags_ & LinkFlags.TrackPhase) === phase) {
      return;
    }
    const next = link;
    link = createLink(source, observer);
    link.depNext_ = next;
    if (tail !== null) {
      tail.depNext_ = link;
    } else {
      observer.depHead_ = link;
    }
    appendSub(source, link);
  }
  link.flags_ = phase;
  observer.depTail_ = link;
  if (observer.flags_ & NodeFlags.KindSubscriberNode) {
    link.value_ = source.value_;
  }
}

function trimDependencies(observer: Observer): void {
  const tail = observer.depTail_;
  const link = tail !== null ? tail.depNext_ : observer.depHead_;
  if (link === null) {
    return;
  }
  if (tail !== null) {
    tail.depNext_ = null;
  } else {
    observer.depHead_ = null;
  }
  unlinkDependencies(link);
}

function pushQueue(item: Source | WatchNode, flags: NodeFlags): void {
  const isAsync = !!(flags & NodeFlags.QueueModeAsync);
  const queue = isAsync ? runtime.asyncQueue_ : runtime.syncQueue_;
  queue.items_[queue.tail_++] = item;
  if (isAsync && !(queue.flags_ & QueueFlags.Running)) {
    queue.flags_ |= QueueFlags.Running;
    queueMicrotask(flushAsyncQueue);
  }
}

// A publication dirties direct consumers; descendants only need validation.
function queueSource(source: Source, mode: NodeFlags): void {
  const queued = mode & NodeFlags.QueueModeAsync ? NodeFlags.QueuedAsyncSource : NodeFlags.QueuedSyncSource;
  if (!(source.flags_ & queued)) {
    source.flags_ |= queued;
    pushQueue(source, mode);
  }
}

export function publishWatch(link: Link, flags: NodeFlags): void {
  link.flags_ |= link.flags_ & LinkFlags.Published ? LinkFlags.PublishedMulti : LinkFlags.Published;
  if (!(flags & (NodeFlags.Disposed | NodeFlags.QueuedSyncSource))) {
    const observer = link.observer_ as WatchNode;
    observer.flags_ = flags | NodeFlags.QueuedSyncSource;
    pushQueue(observer, flags);
  }
}

// A write confirms direct inputs. Descendants only need upstream validation.
export function propagate(source: ValueNode): void {
  for (let link = source.subHead_; link !== null; link = link.subNext_) {
    const observer = link.observer_;
    const flags = observer.flags_;
    if (flags & NodeFlags.KindComputedNode) {
      observer.flags_ = flags | NodeFlags.Pending | NodeFlags.Dirty;
      if (!(flags & NodeFlags.Pending)) {
        propagatePending(observer as ComputedNode);
      }
    } else {
      publishWatch(link, flags);
    }
  }
}

const pendingStack: Link[] = [];

function propagatePending(source: ComputedNode): void {
  let link: Link | null = source.subHead_;
  const base = pendingStack.length;
  while (true) {
    while (link !== null) {
      const observer = link.observer_;
      const flags = observer.flags_;
      if (flags & NodeFlags.KindComputedNode) {
        observer.flags_ = flags | NodeFlags.Pending;
        if (!(flags & NodeFlags.Pending)) {
          const subs = (observer as ComputedNode).subHead_;
          if (subs !== null) {
            if (link.subNext_ !== null) {
              pendingStack.push(link.subNext_);
            }
            source = observer as ComputedNode;
            link = subs;
            continue;
          }
        }
      } else if (!(flags & NodeFlags.Disposed)) {
        queueSource(source, flags);
      }
      link = link.subNext_;
    }
    if (pendingStack.length === base) {
      return;
    }
    link = pendingStack.pop()!;
    source = link.source_ as ComputedNode;
  }
}

export function readSource(source: Source): any {
  if (source.flags_ & (NodeFlags.Dirty | NodeFlags.Pending | NodeFlags.Running)) {
    if (source.flags_ & NodeFlags.KindComputedNode) {
      updateComputed(source as ComputedNode);
    } else {
      // A writable from an older v1 copy waits for a read before propagating again.
      source.flags_ &= ~(NodeFlags.Dirty | NodeFlags.LegacyWatchSingleWrite);
    }
  }
  return source.value_;
}

function updateComputed(node: ComputedNode, trackOnError?: typeof trackDependency): void {
  if (node.flags_ & NodeFlags.Running) {
    throw new Error("loop detected");
  }
  try {
    if (!(node.flags_ & NodeFlags.Dirty)) {
      for (let link = node.depHead_; link !== null; link = link.depNext_) {
        readSource(link.source_);
        if (node.flags_ & NodeFlags.Dirty) {
          break;
        }
      }
      if (!(node.flags_ & NodeFlags.Dirty)) {
        node.flags_ &= ~NodeFlags.Pending;
        return;
      }
    }
    recomputeComputed(node);
  } catch (error) {
    // Retry on read and let the next write propagate through failed ancestors.
    node.flags_ = (node.flags_ | NodeFlags.Dirty) & ~(NodeFlags.Pending | NodeFlags.Running);
    // Only get() tracks a failed read. Keeping the hook at the call site also
    // lets batch-only consumers drop the dependency collection code.
    if (trackOnError && runtime.currentObserver_) {
      trackOnError(node, runtime.currentObserver_);
    } else {
      unlinkDependencies(releaseUnusedSource(node));
    }
    throw error;
  }
}

function recomputeComputed(node: ComputedNode): void {
  const previousObserver = runtime.currentObserver_;
  // A derived node can reuse its inputs once it has completed a full collection.
  const track =
    (node.flags_ & (NodeFlags.DepsStatic | NodeFlags.Connected)) !== (NodeFlags.DepsStatic | NodeFlags.Connected);
  node.flags_ |= NodeFlags.Running;
  if (__DEV__) {
    runtime.__dev_currentComputation = (runtime.__dev_currentComputation! | 0) + 1;
    runtime.__dev_spy?.({ type: "compute-start", node });
  }
  try {
    if (track) {
      node.flags_ ^= NodeFlags.TrackPhase;
      node.depTail_ = null;
      runtime.currentObserver_ = node;
    } else {
      runtime.currentObserver_ = null;
    }
    const value = node.compute_!();
    // different() owns tracking isolation for custom equality callbacks.
    const equal = node.equal_;
    const prev = node.value_;
    if (
      equal === null
        ? notSameValueZero(prev, value)
        : equal === false || !(node.flags_ & NodeFlags.Initialized) || different(equal, prev, value)
    ) {
      node.value_ = value;
      if (__DEV__) {
        settleDevCompute(node, track, false);
        runtime.__dev_spy?.({ type: "compute-end", node, nextValue: value, changed: true });
      }
      for (let link = node.subHead_; link !== null; link = link.subNext_) {
        if (link.observer_.flags_ & NodeFlags.KindComputedNode) {
          link.observer_.flags_ |= NodeFlags.Dirty;
        } else {
          publishWatch(link, link.observer_.flags_);
        }
      }
    } else {
      if (__DEV__) {
        settleDevCompute(node, track, false);
        runtime.__dev_spy?.({ type: "compute-end", node, nextValue: node.value_, changed: false });
      }
    }
    node.flags_ =
      (node.flags_ | NodeFlags.Initialized | NodeFlags.Connected) &
      ~(NodeFlags.Dirty | NodeFlags.Pending | NodeFlags.Running);
  } catch (error) {
    if (__DEV__) {
      settleDevCompute(node, track, true);
      runtime.__dev_spy?.({ type: "compute-end", node, nextValue: node.value_, changed: false, error });
    }
    throw error;
  } finally {
    runtime.currentObserver_ = previousObserver;
    if (track) {
      trimDependencies(node);
    }
    if (__DEV__) {
      runtime.__dev_currentComputation!--;
    }
  }
}

function settleDevCompute(node: ComputedNode, track: boolean, failed: boolean): void {
  if (track) {
    trimDependencies(node);
  }
  node.flags_ = failed
    ? (node.flags_ | NodeFlags.Dirty) & ~(NodeFlags.Pending | NodeFlags.Running)
    : (node.flags_ | NodeFlags.Initialized | NodeFlags.Connected) &
      ~(NodeFlags.Dirty | NodeFlags.Pending | NodeFlags.Running);
}

function runEffectCleanup(effect: WatchNode): void {
  const cleanup = effect.cleanup_;
  if (cleanup !== null) {
    effect.cleanup_ = null;
    untrack(cleanup);
  }
}

function finalizeEffectDisposal(effect: WatchNode): void {
  effect.flags_ &= ~NodeFlags.Connected;
  effect.depTail_ = null;
  trimDependencies(effect);
  effect.callback_ = runtime.NOOP_;
  runEffectCleanup(effect);
}

export function subscribeSource(
  source: Source,
  callback: Subscriber,
  options: SubscribeOptions | undefined,
  registerDev: boolean,
): Cleanup {
  const node = new WatchNode(
    callback as unknown as WatchEffect,
    (options?.sync ? NodeFlags.None : NodeFlags.QueueModeAsync) | NodeFlags.DepsStatic,
  );
  if (__DEV__) {
    if (registerDev) {
      registerDevScope(node, "subscribe", callback.name || undefined, sourceProto.subscribe, 5);
    } else {
      node.flags_ |= NodeFlags.Internal;
    }
  }
  untrack(() =>
    runBatch(() => {
      const value = readSource(source);
      if (!(source.flags_ & NodeFlags.Disposed)) {
        const link = createLink(source, node);
        link.value_ = value;
        node.depHead_ = node.depTail_ = link;
        appendSub(source, link);
      }
      if (options?.immediate !== false) {
        node.flags_ |= NodeFlags.Running;
        try {
          if (__DEV__) {
            invokeDevSubscribe(source, node, value);
          } else {
            node.callback_(value);
          }
        } finally {
          node.flags_ &= ~NodeFlags.Running;
          if (node.flags_ & NodeFlags.Disposed) {
            finalizeEffectDisposal(node);
          }
        }
      }
      if (source.flags_ & NodeFlags.Disposed) {
        node.dispose();
      }
    }, node),
  );
  return node.dispose;
}

function invokeDevSubscribe(source: Source, effect: WatchNode, value: unknown): void {
  const isInternal = !!(effect.flags_ & NodeFlags.Internal);
  const hook = isInternal ? null : runtime.__dev_devtoolsHook;
  if (!isInternal) {
    emitDevSubscribe(source, effect, value);
    hook?.onSubscribeStart?.(
      runtime.__dev_collectionBySource?.get(source) ?? source,
      effect,
      value,
      !(effect.flags_ & NodeFlags.QueueModeAsync),
    );
  }
  try {
    effect.callback_(value);
    hook?.onSubscribeEnd?.(effect);
  } catch (error) {
    hook?.onSubscribeEnd?.(effect, error);
    throw error;
  }
}

function emitDevSubscribe(source: Source, effect: WatchNode, value: unknown): void {
  const isAsync = !!(effect.flags_ & NodeFlags.QueueModeAsync);
  runtime.__dev_spy?.({
    type: "subscribe",
    node: runtime.__dev_collectionBySource?.get(source) ?? source,
    value,
    sync: !isAsync,
    count: countMatchingSubscribers(source, isAsync),
  });
}

function countMatchingSubscribers(source: Source, async: boolean): number {
  let count = 0;
  for (let link = source.subHead_; link !== null; link = link.subNext_) {
    const flags = link.observer_.flags_;
    if (
      (flags & (NodeFlags.KindSubscriberNode | NodeFlags.DepsStatic)) ===
        (NodeFlags.KindSubscriberNode | NodeFlags.DepsStatic) &&
      !!(flags & NodeFlags.QueueModeAsync) === async
    ) {
      count++;
    }
  }
  return count;
}

export function runEffect(effect: WatchNode): void {
  const previousObserver = runtime.currentObserver_;
  runtime.currentObserver_ = null;
  effect.flags_ |= NodeFlags.Running;
  const isSub = !!(effect.flags_ & NodeFlags.DepsStatic);
  if (__DEV__) {
    if (!isSub) {
      runtime.__dev_spy?.({ type: "effect-start", node: effect });
    }
  }
  try {
    if (isSub) {
      const link = effect.depHead_!;
      link.flags_ = LinkFlags.None;
      const source = link.source_;
      const value = source.value_;
      link.value_ = value;
      if (__DEV__) {
        invokeDevSubscribe(source, effect, value);
      } else {
        effect.callback_(value);
      }
    } else {
      runEffectCleanup(effect);
      if (!(effect.flags_ & NodeFlags.Disposed)) {
        effect.flags_ ^= NodeFlags.TrackPhase;
        effect.depTail_ = null;
        runtime.currentObserver_ = effect;
        effect.cleanup_ = effect.callback_() || null;
      }
      if (__DEV__) {
        settleDevEffect(effect);
        runtime.__dev_spy?.({ type: "effect-end", node: effect });
      }
    }
  } catch (error) {
    if (__DEV__) {
      if (!isSub) {
        settleDevEffect(effect);
        runtime.__dev_spy?.({ type: "effect-end", node: effect, error });
      }
    }
    throw error;
  } finally {
    runtime.currentObserver_ = previousObserver;
    effect.flags_ &= ~NodeFlags.Running;
    if (effect.flags_ & NodeFlags.Disposed) {
      finalizeEffectDisposal(effect);
    } else if (!isSub) {
      trimDependencies(effect);
    }
  }
}

function settleDevEffect(effect: WatchNode): void {
  if (!(effect.flags_ & NodeFlags.Disposed)) {
    trimDependencies(effect);
  }
  effect.flags_ &= ~NodeFlags.Running;
}

function hasEffectChange(effect: WatchNode): boolean {
  for (let link = effect.depHead_; link !== null; link = link.depNext_) {
    const source = link.source_;
    if (!(source.flags_ & NodeFlags.Disposed)) {
      readSource(source);
      if (link.flags_ & LinkFlags.Published) {
        if (!(link.flags_ & LinkFlags.PublishedMulti)) {
          return true;
        }
        const equal = source.equal_;
        const prev = link.value_;
        const next = source.value_;
        if (equal === null ? notSameValueZero(prev, next) : equal === false || different(equal, prev, next)) {
          return true;
        }
        link.flags_ &= ~(LinkFlags.Published | LinkFlags.PublishedMulti);
        link.value_ = source.value_;
      }
    }
  }
  return false;
}

export function flushSync(): void {
  const queue = runtime.syncQueue_;
  if (!(queue.flags_ & QueueFlags.Running) && queue.head_ < queue.tail_) {
    if (__DEV__) {
      const hook = runtime.__dev_devtoolsHook;
      hook?.onSyncFlushStart?.();
      try {
        flushEffects(NodeFlags.None);
        hook?.onSyncFlushEnd?.();
      } catch (error) {
        hook?.onSyncFlushEnd?.(error);
        throw error;
      }
    } else {
      flushEffects(NodeFlags.None);
    }
  }
}

function flushEffects(mode: NodeFlags): void {
  // A callback can throw any value, including undefined.
  let failure: { error: unknown } | undefined;
  const previousObserver = runtime.currentObserver_;
  const wasSyncRunning = runtime.syncQueue_.flags_ & QueueFlags.Running;
  runtime.currentObserver_ = null;
  runtime.syncQueue_.flags_ |= QueueFlags.Running;
  try {
    while (
      runtime.syncQueue_.head_ < runtime.syncQueue_.tail_ ||
      (mode & NodeFlags.QueueModeAsync && runtime.asyncQueue_.head_ < runtime.asyncQueue_.tail_)
    ) {
      const queue = runtime.syncQueue_.head_ < runtime.syncQueue_.tail_ ? runtime.syncQueue_ : runtime.asyncQueue_;
      const isAsync = queue === runtime.asyncQueue_;
      // Finish the current async wave, then drain sync writes before the next wave.
      const limit = isAsync ? queue.tail_ : 0;
      for (let i = queue.head_; queue.head_ === i && i < (isAsync ? limit : queue.tail_); ) {
        const item = queue.items_[i]!;
        queue.items_[i] = undefined;
        queue.head_ = ++i;
        try {
          if (item.flags_ & NodeFlags.KindSubscriberNode) {
            item.flags_ &= ~NodeFlags.QueuedSyncSource;
            if (!(item.flags_ & NodeFlags.Disposed) && hasEffectChange(item as WatchNode)) {
              runEffect(item as WatchNode);
            }
          } else {
            item.flags_ &= ~(isAsync ? NodeFlags.QueuedAsyncSource : NodeFlags.QueuedSyncSource);
            if (!(item.flags_ & NodeFlags.Disposed)) {
              const source = item as Source;
              if (source.subHead_ !== null) {
                readSource(source);
              }
            }
          }
        } catch (error) {
          failure ??= { error };
        }
      }
      if (queue.head_ === queue.tail_) {
        queue.head_ = queue.tail_ = 0;
      }
    }
    if (__DEV__) {
      if (
        runtime.syncQueue_.head_ === runtime.syncQueue_.tail_ &&
        runtime.asyncQueue_.head_ === runtime.asyncQueue_.tail_
      ) {
        clearDevCauses();
      }
    }
    if (failure) {
      throw failure.error;
    }
  } finally {
    runtime.currentObserver_ = previousObserver;
    if (!wasSyncRunning) {
      runtime.syncQueue_.flags_ &= ~QueueFlags.Running;
    }
  }
}

function flushAsyncQueue(isAsync?: boolean): void {
  const async = isAsync !== false;
  try {
    if (
      runtime.syncQueue_.head_ === runtime.syncQueue_.tail_ &&
      runtime.asyncQueue_.head_ === runtime.asyncQueue_.tail_
    ) {
      return;
    }
    if (__DEV__) {
      runtime.__dev_spy?.({ type: "flush-start", async });
      try {
        flushEffects(NodeFlags.QueueModeAsync);
        runtime.__dev_spy?.({ type: "flush-end", async });
      } catch (error) {
        runtime.__dev_spy?.({ type: "flush-end", async, error });
        throw error;
      }
    } else {
      flushEffects(NodeFlags.QueueModeAsync);
    }
  } finally {
    if (async) {
      runtime.asyncQueue_.flags_ &= ~QueueFlags.Running;
    }
  }
}

/**
 * Synchronously flushes all pending synchronous and asynchronous notifications.
 * If any fail, rethrows the first error after draining both queues.
 *
 * @category Effects & Scheduling
 */
export function flush(): void {
  if (__DEV__) {
    checkDevMutation("flush");
  }
  flushAsyncQueue(false);
}

/**
 * Runs `fn` without tracking any {@link Readable} or reactive collection reads
 * as dependencies of the current {@link computed} or {@link watch}.
 *
 * @category Utilities
 */
export function untrack<T>(fn: () => T): T {
  const previousObserver = runtime.currentObserver_;
  runtime.currentObserver_ = null;
  try {
    return fn();
  } finally {
    runtime.currentObserver_ = previousObserver;
  }
}

export { ComputedNode, Lens, ValueNode, WatchNode };
