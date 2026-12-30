import { getGlobalBucket } from "../base/global";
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

export const runtime: Runtime = /* @__PURE__ */ (() =>
  (getGlobalBucket().runtime_ ??= {
    NOOP_: DETACHED_DISPOSER,
    currentObserver_: null,
    syncQueue_: { flags_: QueueFlags.None, items_: [], head_: 0, tail_: 0 },
    asyncQueue_: { flags_: QueueFlags.None, items_: [], head_: 0, tail_: 0 },
  }) as Runtime)();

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
