import { isFn, isObject } from "../base/utils";
import { formatErrorStack, getDevRegistry, resolveDevScope } from "../disposable/dev";
import type { BaseScope, IDisposable } from "../disposable/types";
import type { ReadonlyReactiveList } from "../reactivity/collections/reactiveList";
import type { ReadonlyReactiveMap } from "../reactivity/collections/reactiveMap";
import type { ReadonlyReactiveSet } from "../reactivity/collections/reactiveSet";
import { CollectionFlags } from "../reactivity/collections/utils";
import { NodeFlags } from "../reactivity/constants";
import type { ComputedNode, Lens, Observer, Source, ValueNode, WatchNode } from "../reactivity/node";
import { isReadable } from "../reactivity/reactivity";
import { getDevNodeId, runtime } from "../reactivity/runtime";
import type { Owned, Readable, Writable } from "../reactivity/types";
import { formatScopeTree, inspectScope, isLeakSnapshot, type LeakSnapshot, type ScopeSnapshot } from "./scope";

/**
 * Kind of reactive node or collection inspected by debug utilities.
 *
 * @category Debug
 */
export type NodeKind = "writable" | "computed" | "derived" | "lens" | "watch" | "subscribe" | "list" | "map" | "set";

/**
 * Read-only snapshot of a reactive node or collection without triggering evaluation or tracking.
 *
 * @category Debug
 */
export interface NodeSnapshot<TValue = any> {
  readonly kind: NodeKind;
  readonly name: string | undefined;
  readonly value: TValue;
  readonly initialized: boolean;
  readonly dirty: boolean;
  readonly pending: boolean;
  readonly running: boolean;
  readonly connected: boolean;
  readonly disposed: boolean;
  readonly disposedAt?: string;
  readonly deps: readonly unknown[];
  /** Declared static inputs for `derived()` nodes (retained while undisposed even when unobserved). */
  readonly staticDeps?: readonly unknown[];
  readonly subs: readonly unknown[];
  readonly syncSubscriberCount: number;
  readonly asyncSubscriberCount: number;
}

/** @inline */
type Snapshot<T, K extends NodeKind, Initialized extends boolean = true> = NodeSnapshot<T> & {
  readonly kind: K;
  readonly initialized: Initialized;
};

// A collection's $ may be widened to a partial interface, Iterable or unknown.
// Map.get and Set.has accept keys, so the reverse check must allow any input
// under strict function variance. Keep the resulting snapshot elements unknown.
/** @inline */
type ReadableInspection<T> =
  | Snapshot<T, "writable" | "computed" | "derived" | "lens">
  | Snapshot<undefined, "computed" | "derived" | "lens", false>
  | (T extends ReadonlyReactiveList<infer V>
      ? Snapshot<V[], "list">
      : ReadonlyReactiveList<never> extends T
        ? Snapshot<unknown[], "list">
        : never)
  | (T extends ReadonlyReactiveMap<infer K, infer V>
      ? Snapshot<Map<K, V>, "map">
      : ReadonlyReactiveMap<any, any> extends T
        ? Snapshot<Map<unknown, unknown>, "map">
        : never)
  | (T extends ReadonlyReactiveSet<infer V>
      ? Snapshot<Set<V>, "set">
      : ReadonlyReactiveSet<any> extends T
        ? Snapshot<Set<unknown>, "set">
        : never)
  | null;

interface InternalTreeNode {
  node: unknown;
  kind: NodeKind;
  value: unknown;
  dirty: boolean;
  pending: boolean;
  running: boolean;
  disposed: boolean;
  syncSubscriberCount: number;
  asyncSubscriberCount: number;
  cycle: boolean;
  children: InternalTreeNode[];
}

export interface ReactiveCollectionInternal {
  flags_: CollectionFlags;
  source_: ValueNode | null;
  cleanup_: unknown;
  items_?: unknown[];
  keys_?: Map<any, ValueNode> | null;
  __dev_disposed_at?: Error | null;
}

const COLLECTION_KIND_MASK = CollectionFlags.KindList | CollectionFlags.KindMap | CollectionFlags.KindSet;

/** @internal */
export function isReactiveCollection(target: unknown): target is ReactiveCollectionInternal {
  return (
    isObject(target) &&
    !isReadable(target) &&
    typeof (target as ReactiveCollectionInternal).flags_ === "number" &&
    Boolean((target as ReactiveCollectionInternal).flags_ & COLLECTION_KIND_MASK) &&
    "source_" in target &&
    "cleanup_" in target
  );
}

/** @internal */
export function isWatchNode(target: unknown): target is WatchNode {
  return (
    isObject(target) &&
    !isReadable(target) &&
    typeof (target as WatchNode).flags_ === "number" &&
    Boolean((target as WatchNode).flags_ & NodeFlags.KindSubscriberNode) &&
    "depHead_" in target &&
    "callback_" in target
  );
}

function unwrapSource(target: unknown): unknown {
  return isReadable(target) ? ((target as Lens).lens_ ?? target) : target;
}

/** @internal */
export function resolveReactiveTarget(target: unknown): object | null {
  if (isReadable(target)) {
    if ((target as Lens).lens_ === undefined) {
      return runtime.__dev_collectionBySource?.get(target) ?? target;
    }
    return target;
  }
  if (isWatchNode(target) || isReactiveCollection(target)) {
    return target;
  }
  const resolved = resolveDevScope(target);
  return isWatchNode(resolved) ? resolved : null;
}

/** @internal */
export function getNodeKind(target: unknown): NodeKind | null {
  if (isReadable(target)) {
    if ((target as Lens).lens_ !== undefined) {
      return "lens";
    }
    const node = target as Source;
    if (!(node.flags_ & NodeFlags.KindComputedNode)) {
      return "writable";
    }
    return node.flags_ & NodeFlags.DepsStatic ? "derived" : "computed";
  }
  if (isWatchNode(target)) {
    return (target as WatchNode).flags_ & NodeFlags.DepsStatic ? "subscribe" : "watch";
  }
  if (isReactiveCollection(target)) {
    const flags = target.flags_;
    return flags & CollectionFlags.KindMap ? "map" : flags & CollectionFlags.KindSet ? "set" : "list";
  }
  return null;
}

/** @internal */
export function getNodeName(target: unknown): string | undefined {
  if (isReadable(target)) {
    const source = ((target as Lens).lens_ ?? target) as Source;
    return source.name || undefined;
  }
  if (isWatchNode(target)) {
    return (target as WatchNode).__dev_name;
  }
  return undefined;
}

/** @internal */
export function canonicalizeNode(target: object): object {
  const unwrapped = unwrapSource(target) as object;
  return runtime.__dev_collectionBySource?.get(unwrapped) ?? unwrapped;
}

/** @internal */
export function formatNodeLabel(target: object): string {
  const kind = getNodeKind(target)!;
  const name = getNodeName(target);
  return name ? `${kind}(${name})` : `${kind}#${getDevNodeId(canonicalizeNode(target))}`;
}

function getCollectionSnapshot(collection: ReactiveCollectionInternal): unknown {
  const flags = collection.flags_;
  if (flags & CollectionFlags.KindMap) {
    return new Map(Map.prototype[Symbol.iterator].call(collection));
  }
  if (flags & CollectionFlags.KindSet) {
    return new Set(Set.prototype[Symbol.iterator].call(collection));
  }
  return collection.items_!.slice();
}

function collectObserverDeps(observer: Observer): unknown[] {
  const deps: unknown[] = [];
  for (let link = observer.depHead_; link !== null; link = link.depNext_) {
    const source = link.source_;
    const dep = runtime.__dev_collectionBySource?.get(source) ?? source;
    if (!deps.includes(dep)) {
      deps.push(dep);
    }
  }
  return deps;
}

function collectSourceSubs(source: Source, subs: Observer[] = []): Observer[] {
  for (let link = source.subHead_; link !== null; link = link.subNext_) {
    const observer = link.observer_;
    if (
      (observer.flags_ & (NodeFlags.KindSubscriberNode | NodeFlags.DepsStatic)) !==
        (NodeFlags.KindSubscriberNode | NodeFlags.DepsStatic) &&
      !subs.includes(observer)
    ) {
      subs.push(observer);
    }
  }
  return subs;
}

function collectCollectionSubs(collection: ReactiveCollectionInternal): Observer[] {
  const subs: Observer[] = [];
  if (collection.source_ !== null) {
    collectSourceSubs(collection.source_, subs);
  }
  if (collection.keys_) {
    for (const keyNode of collection.keys_.values()) {
      collectSourceSubs(keyNode, subs);
    }
  }
  return subs;
}

function countSubscribers(source: Source, async: boolean): number {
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

function inspectReactive(node: unknown): NodeSnapshot | null {
  const kind = getNodeKind(node);
  if (kind === null) {
    return null;
  }

  if (kind === "list" || kind === "map" || kind === "set") {
    const collection = node as ReactiveCollectionInternal;
    const source = collection.source_;
    const disposedAt = collection.__dev_disposed_at ? formatErrorStack(collection.__dev_disposed_at, 3) : undefined;
    const subs = collectCollectionSubs(collection);
    const syncSubscriberCount = source !== null ? countSubscribers(source, false) : 0;
    const asyncSubscriberCount = source !== null ? countSubscribers(source, true) : 0;
    return {
      kind,
      name: undefined,
      value: getCollectionSnapshot(collection),
      initialized: true,
      dirty: false,
      pending: false,
      running: false,
      connected: subs.length > 0 || syncSubscriberCount > 0 || asyncSubscriberCount > 0,
      disposed: !!(collection.flags_ & CollectionFlags.Disposed),
      ...(disposedAt !== undefined ? { disposedAt } : {}),
      deps: [],
      subs,
      syncSubscriberCount,
      asyncSubscriberCount,
    };
  }

  if (kind === "watch" || kind === "subscribe") {
    const watchNode = node as WatchNode;
    const disposedAt = getDevRegistry().meta.get(watchNode)?.disposedAt;
    return {
      kind,
      name: getNodeName(watchNode),
      value: undefined,
      initialized: true,
      dirty: false,
      pending: false,
      running: !!(watchNode.flags_ & NodeFlags.Running),
      connected: !!(watchNode.flags_ & NodeFlags.Connected),
      disposed: !!(watchNode.flags_ & NodeFlags.Disposed),
      ...(disposedAt !== undefined ? { disposedAt } : {}),
      deps: collectObserverDeps(watchNode),
      subs: [],
      syncSubscriberCount: 0,
      asyncSubscriberCount: 0,
    };
  }

  const source = ((node as Lens).lens_ ?? node) as Source;
  const flags = source.flags_;
  const isComputed = !!(flags & NodeFlags.KindComputedNode);
  const disposedAt =
    !isComputed && (source as ValueNode).__dev_disposed_at
      ? formatErrorStack((source as ValueNode).__dev_disposed_at!, 2)
      : undefined;
  const staticDeps =
    isComputed && (source as ComputedNode).__dev_staticDeps
      ? (source as ComputedNode).__dev_staticDeps!.map((d) => runtime.__dev_collectionBySource?.get(d) ?? d)
      : undefined;
  return {
    kind,
    name: getNodeName(source),
    value: source.value_,
    initialized: isComputed ? !!(flags & NodeFlags.Initialized) : true,
    dirty: !!(flags & NodeFlags.Dirty),
    pending: !!(flags & NodeFlags.Pending),
    running: !!(flags & NodeFlags.Running),
    connected: isComputed ? !!(flags & NodeFlags.Connected) : source.subHead_ !== null,
    disposed: !!(flags & NodeFlags.Disposed),
    ...(disposedAt !== undefined ? { disposedAt } : {}),
    deps: isComputed ? collectObserverDeps(source as ComputedNode) : [],
    ...(staticDeps !== undefined ? { staticDeps } : {}),
    subs: collectSourceSubs(source),
    syncSubscriberCount: countSubscribers(source, false),
    asyncSubscriberCount: countSubscribers(source, true),
  };
}

/**
 * Inspects a disposal scope, `View`, reactive node, reactive collection, or `watch()` / `subscribe()`
 * handle without triggering lazy evaluation or dependency tracking. When called with no arguments,
 * inspects the current observer. Only `computed` and `derived` observers have a cached value.
 * Always returns `null` in production builds.
 *
 * @category Debug
 */
export function inspect<TValue = any>():
  | Snapshot<TValue, "computed" | "derived">
  | Snapshot<undefined, "computed" | "derived", false>
  | Snapshot<undefined, "watch">
  | null;
/**
 * Returns `null` for `null` or `undefined` targets.
 *
 * @category Debug
 */
export function inspect(target: null | undefined): null;
/**
 * Captures a snapshot of a disposal scope and its live child scopes (`null` in production builds).
 *
 * @category Debug
 */
export function inspect(target: BaseScope): ScopeSnapshot | null;
/**
 * Inspects a {@link index.writable | writable} node with its current value.
 *
 * @category Debug
 */
export function inspect<TValue>(target: Owned<Writable<TValue>>): Snapshot<TValue, "writable"> | null;
/**
 * Inspects a {@link Readable} without triggering evaluation or tracking. Check `initialized` before
 * reading a lazy value. For `collection.$`, `kind` identifies the shallow array, Map or Set copy.
 * If the source type no longer identifies the collection, its keys and elements default to `unknown`.
 *
 * @category Debug
 */
export function inspect<TValue>(target: Readable<TValue>): ReadableInspection<TValue>;
/**
 * Inspects a {@link ReadonlyReactiveList} without triggering tracking.
 *
 * @category Debug
 */
export function inspect<TValue>(target: ReadonlyReactiveList<TValue>): Snapshot<TValue[], "list"> | null;
/**
 * Inspects a {@link ReadonlyReactiveMap} without triggering tracking.
 *
 * @category Debug
 */
export function inspect<K, V>(target: ReadonlyReactiveMap<K, V>): Snapshot<Map<K, V>, "map"> | null;
/**
 * Inspects a {@link ReadonlyReactiveSet} without triggering tracking.
 *
 * @category Debug
 */
export function inspect<TValue>(target: ReadonlyReactiveSet<TValue>): Snapshot<Set<TValue>, "set"> | null;
/**
 * Inspects a scope-backed {@link IDisposable} (such as a `View` or widget exposing `dispose`).
 *
 * @category Debug
 */
export function inspect(target: IDisposable): ScopeSnapshot | null;
/**
 * Inspects an arbitrary value (including `watch()` and `subscribe()` cleanup handles),
 * returning a {@link NodeSnapshot}, {@link ScopeSnapshot}, or `null`.
 *
 * @category Debug
 */
export function inspect(target: unknown): ScopeSnapshot | NodeSnapshot | null;
export function inspect(...args: unknown[]): ScopeSnapshot | NodeSnapshot | null {
  if (__DEV__) {
    if (args.length === 0) {
      return inspectReactive(runtime.currentObserver_ ?? runtime.__dev_spyObserver);
    }
    const target = args[0];
    const resolved = resolveReactiveTarget(target);
    if (resolved !== null) {
      return inspectReactive(resolved);
    }
    return inspectScope(target);
  }
  return null;
}

function buildTree(target: unknown, direction: "deps" | "subs", ancestors: Set<object>): InternalTreeNode | null {
  const resolved = resolveReactiveTarget(target);
  if (resolved === null) {
    return null;
  }
  const snap = inspectReactive(resolved)!;
  const canonical = canonicalizeNode(resolved);
  const isCycle = ancestors.has(canonical);
  const treeNode: InternalTreeNode = {
    node: resolved,
    kind: snap.kind,
    value: snap.value,
    dirty: snap.dirty,
    pending: snap.pending,
    running: snap.running,
    disposed: snap.disposed,
    syncSubscriberCount: snap.syncSubscriberCount,
    asyncSubscriberCount: snap.asyncSubscriberCount,
    cycle: isCycle,
    children: [],
  };
  if (isCycle) {
    return treeNode;
  }
  ancestors.add(canonical);
  const related = direction === "deps" ? snap.deps : snap.subs;
  for (const child of related) {
    treeNode.children.push(buildTree(child, direction, ancestors)!);
  }
  ancestors.delete(canonical);
  return treeNode;
}

/** @internal */
export function formatValueSummary(value: unknown): string {
  if (typeof value === "string") {
    return JSON.stringify(value);
  }
  if (isFn(value)) {
    return `[Function${value.name ? `: ${value.name}` : ""}]`;
  }
  if (isObject(value)) {
    if (Array.isArray(value)) {
      return `Array(${value.length})`;
    }
    if (isReactiveCollection(value) && value.flags_ & CollectionFlags.KindList) {
      return `Array(${value.items_!.length})`;
    }
    if (value instanceof Map) {
      return `Map(${value.size})`;
    }
    if (value instanceof Set) {
      return `Set(${value.size})`;
    }
    // Avoid serializing arbitrary objects, which invokes getters and toJSON on nested lazy signals.
    return Object.getPrototypeOf(value)?.constructor?.name || "Object";
  }
  return String(value);
}

function formatTreeNode(
  node: InternalTreeNode,
  prefix: string,
  isLast: boolean,
  isRoot: boolean,
  lines: string[],
): void {
  const tags: string[] = [];
  if (node.dirty) {
    tags.push("dirty");
  }
  if (node.pending) {
    tags.push("pending");
  }
  if (node.running) {
    tags.push("running");
  }
  if (node.disposed) {
    tags.push("disposed");
  }
  if (node.syncSubscriberCount > 0) {
    tags.push(`sync:${node.syncSubscriberCount}`);
  }
  if (node.asyncSubscriberCount > 0) {
    tags.push(`async:${node.asyncSubscriberCount}`);
  }
  if (node.cycle) {
    tags.push("cycle");
  }
  const label = formatNodeLabel(node.node as object);
  const valuePart = node.kind === "watch" || node.kind === "subscribe" ? "" : ` = ${formatValueSummary(node.value)}`;
  const tagPart = tags.length > 0 ? ` [${tags.join(", ")}]` : "";
  const connector = isRoot ? "" : isLast ? "└── " : "├── ";
  lines.push(`${prefix}${connector}${label}${valuePart}${tagPart}`);

  const childPrefix = isRoot ? "" : `${prefix}${isLast ? "    " : "│   "}`;
  for (let i = 0; i < node.children.length; i++) {
    formatTreeNode(node.children[i], childPrefix, i === node.children.length - 1, false, lines);
  }
}

/**
 * Formats a disposal scope or {@link LeakSnapshot} into a human-readable ASCII tree string.
 * Always returns `""` in production builds.
 *
 * @category Debug
 */
export function formatTree(target: BaseScope | LeakSnapshot): string;
/**
 * Formats a scope, `View`, reactive node/collection, or `watch()` / `subscribe()` handle
 * into a human-readable ASCII tree string (`direction` defaults to `"deps"` for reactive graphs).
 * Always returns `""` in production builds.
 *
 * @category Debug
 */
export function formatTree(target: unknown, direction?: "deps" | "subs"): string;
export function formatTree(target: unknown, direction: "deps" | "subs" = "deps"): string {
  if (__DEV__) {
    if (isLeakSnapshot(target)) {
      return formatScopeTree(target);
    }
    const tree = buildTree(target, direction, new Set());
    if (tree !== null) {
      const lines: string[] = [];
      formatTreeNode(tree, "", true, true, lines);
      return lines.join("\n");
    }
    const scopeSnap = inspectScope(target);
    return scopeSnap !== null ? formatScopeTree(scopeSnap) : "";
  }
  return "";
}
