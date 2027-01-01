import { CONTRACT_SYMBOL, CONTRACT_VERSION, getGlobalBucket } from "../base/global";
import { isObject } from "../base/utils";
import { DETACHED_DISPOSER } from "../disposable/detach";
import type { Observer, Source, WatchNode } from "./node";

export type QueueItem = Source | WatchNode;

export enum QueueFlags {
  None = 0,
  Running = 1 << 0,
}

interface RuntimeQueue {
  /** Running while a batch/flush is active, or an asynchronous flush is scheduled. */
  flags_: QueueFlags;
  items_: (QueueItem | undefined)[];
  head_: number;
  tail_: number;
}

export type DevSpyEvent =
  | { type: "batch-start" }
  | { type: "batch-end"; error?: unknown }
  | { type: "flush-start"; async: boolean }
  | { type: "flush-end"; async: boolean; error?: unknown }
  | { type: "set"; node: unknown; prevValue: unknown; nextValue: unknown; changed: boolean }
  | { type: "compute-start"; node: unknown }
  | { type: "compute-end"; node: unknown; nextValue: unknown; changed: boolean; error?: unknown }
  | { type: "effect-start"; node: unknown }
  | { type: "effect-end"; node: unknown; error?: unknown }
  | { type: "subscribe"; node: unknown; value: unknown; sync: boolean; count: number }
  | { type: "dispose"; node: unknown };

/**
 * Privileged lazy hook callbacks consumed by `@embra/devtools` in development builds.
 * @internal
 */
export interface DevtoolsHook {
  onSyncFlushStart?: () => void;
  onSyncFlushEnd?: (error?: unknown) => void;
  onSubscribeStart?: (source: unknown, subscriber: unknown, value: unknown, sync: boolean) => void;
  onSubscribeEnd?: (subscriber: unknown, error?: unknown) => void;
  onError?: (node: unknown, error: unknown) => void;
}

/**
 * Unmangled dev-only bridge stored at `globalThis[CONTRACT_SYMBOL][CONTRACT_VERSION].__dev_devtools`.
 * @internal
 */
export interface DevtoolsBridge {
  getSubscribers(target: unknown): unknown[];
  getNodeId(node: object): number;
  setHook(hook: DevtoolsHook | null): void;
}

export interface Runtime {
  NOOP_: () => void;
  currentObserver_: Observer | null;
  syncQueue_: RuntimeQueue;
  asyncQueue_: RuntimeQueue;
  /** Development-only guard for mutations during computation; omitted from production evaluation. */
  __dev_currentComputation?: number;
  /** Development-only observer snapshot for `inspect()` during untracked spy dispatch. */
  __dev_spyObserver?: Observer | null;
  /** Development-only spy hook; omitted from production evaluation. */
  __dev_spy?: (event: DevSpyEvent) => void;
  /** Development-only spy handlers shared across module copies; omitted from production evaluation. */
  __dev_spies?: Set<(event: DevSpyEvent) => void>;
  /** Development-only lazy hook for `@embra/devtools`; omitted from production evaluation. */
  __dev_devtoolsHook?: DevtoolsHook | null;
  /** Development-only stable monotonic node IDs shared across module copies. */
  __dev_nodeIds?: WeakMap<object, number>;
  /** Development-only monotonic counter for node IDs. */
  __dev_nextNodeId?: number;
  /** Development-only mapping from internal collection `source_` to its collection instance. */
  __dev_collectionBySource?: WeakMap<object, object>;
  /** Development-only key signal nodes dirtied by the current collection mutation. */
  __dev_dirtyKeys?: Source[];
  /** Development-only monotonic epoch bumped when pending spy causes are invalidated. */
  __dev_causeEpoch?: number;
}

function collectAllSourceSubs(source: Source, out: unknown[]): void {
  for (let link = source.subHead_; link !== null; link = link.subNext_) {
    const observer = link.observer_;
    if (!out.includes(observer)) {
      out.push(observer);
    }
  }
}

function createDevtoolsBridge(rt: Runtime): DevtoolsBridge {
  return {
    getSubscribers(target: unknown): unknown[] {
      if (!isObject(target)) return [];
      let node: any = target;
      if (node[CONTRACT_SYMBOL] === CONTRACT_VERSION) {
        node = node.lens_ ?? node;
        node = rt.__dev_collectionBySource?.get(node) ?? node;
      }
      const out: unknown[] = [];
      if (node[CONTRACT_SYMBOL] === CONTRACT_VERSION) {
        collectAllSourceSubs(node as Source, out);
      } else if ("source_" in node && "cleanup_" in node) {
        if (node.source_ !== null) {
          collectAllSourceSubs(node.source_ as Source, out);
        }
        if (node.keys_) {
          for (const keyNode of (node.keys_ as Map<unknown, Source>).values()) {
            collectAllSourceSubs(keyNode, out);
          }
        }
      }
      return out;
    },
    getNodeId: getDevNodeId,
    setHook(hook: DevtoolsHook | null): void {
      rt.__dev_devtoolsHook = hook;
    },
  };
}

export const runtime: Runtime = /* @__PURE__ */ (() => {
  const bucket = getGlobalBucket();
  const rt = (bucket.runtime_ ??= {
    NOOP_: DETACHED_DISPOSER,
    currentObserver_: null,
    syncQueue_: { flags_: QueueFlags.None, items_: [], head_: 0, tail_: 0 },
    asyncQueue_: { flags_: QueueFlags.None, items_: [], head_: 0, tail_: 0 },
  }) as Runtime;
  if (__DEV__) {
    bucket.__dev_devtools ??= createDevtoolsBridge(rt);
  }
  return rt;
})();

/** @internal */
export function checkDevMutation(action: "write" | "dispose" | "flush" | "effect registration"): void {
  if (runtime.__dev_currentComputation) {
    throw new Error(`${action} during computation`);
  }
}

/** @internal */
export function getDevNodeId(node: object): number {
  const ids = (runtime.__dev_nodeIds ??= new WeakMap());
  let id = ids.get(node);
  if (id === undefined) {
    id = (runtime.__dev_nextNodeId ?? 0) + 1;
    runtime.__dev_nextNodeId = id;
    ids.set(node, id);
  }
  return id;
}

/** @internal */
export function clearDevCauses(): void {
  runtime.__dev_causeEpoch = (runtime.__dev_causeEpoch ?? 0) + 1;
}
