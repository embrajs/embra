import { isFn, isObject } from "../base/utils";
import { type DevScopeMeta, getDevRegistry, isTrackedEffect, resolveDevScope } from "../disposable/dev";
import type { BaseScope, Disposer, IDisposable, ScopeKind } from "../disposable/types";

/**
 * Snapshot of a disposal scope and its live child scopes.
 *
 * @category Debug
 */
export interface ScopeSnapshot {
  readonly name: string | undefined;
  readonly kind: ScopeKind | "unknown";
  readonly disposed: boolean;
  readonly size: number;
  readonly children: readonly ScopeSnapshot[];
  readonly createdAt?: string;
  readonly disposedAt?: string;
}

/**
 * Snapshot of an unowned active reactive effect (`watch()` or `source.subscribe()`) reported by {@link trackLeaks}.
 *
 * @category Debug
 */
export interface EffectLeakSnapshot {
  readonly name: string | undefined;
  readonly kind: "watch" | "subscribe";
  readonly disposed: boolean;
  readonly createdAt?: string;
  readonly disposedAt?: string;
}

/**
 * Root leak entry reported by {@link trackLeaks}: either a leaked {@link ScopeSnapshot} tree
 * or an unowned active {@link EffectLeakSnapshot}.
 *
 * @category Debug
 */
export type LeakSnapshot = ScopeSnapshot | EffectLeakSnapshot;

/**
 * Options for {@link trackLeaks}.
 *
 * @category Debug
 */
export interface LeakTrackerOptions {
  /**
   * Scopes whose ownership subtrees (including transitively owned child scopes and effects)
   * are excluded from leak reports.
   */
  readonly exclude?: Iterable<BaseScope | IDisposable | Disposer>;
}

/**
 * Result returned by {@link trackLeaks} when invoked with a callback.
 *
 * @category Debug
 */
export interface LeakReport<T> {
  readonly result: T;
  /** Root-level leaked scope trees and unowned active effects created during tracking. */
  readonly leaks: readonly LeakSnapshot[];
  /** Total number of undisposed scopes and unowned active effects created during tracking. */
  readonly total: number;
  readonly text: string;
}

/**
 * Stateful leak tracker returned by {@link trackLeaks} when invoked without a callback
 * (for async tests, `beforeEach` / `afterEach` hooks, or live harness sessions).
 *
 * @category Debug
 */
export interface LeakTracker {
  /** Whether this tracker is currently recording new resources (`false` after `stop()` or in production builds). */
  readonly active: boolean;
  /** Root-level snapshots of scopes and unowned effects created since tracking began that are still alive. */
  leaks(): LeakSnapshot[];
  /** Total number of undisposed scopes and unowned active effects recorded since tracking began. */
  readonly size: number;
  /** Plain-text tree summary of currently leaked resources. */
  format(): string;
  /** Stop tracking new scopes and effects. */
  stop(): void;
}

function isBaseScope(target: unknown): target is BaseScope {
  return (
    isObject(target) &&
    typeof (target as BaseScope).disposed === "boolean" &&
    typeof (target as BaseScope).size === "number" &&
    "signal" in target
  );
}

/** @internal */
export function isLeakSnapshot(target: unknown): target is LeakSnapshot {
  if (!isObject(target) || typeof (target as LeakSnapshot).disposed !== "boolean") {
    return false;
  }
  if (typeof (target as ScopeSnapshot).size === "number" && Array.isArray((target as ScopeSnapshot).children)) {
    return "kind" in target;
  }
  const kind = (target as EffectLeakSnapshot).kind;
  return (kind === "watch" || kind === "subscribe") && !("deps" in target);
}

function inspectScopeNode(target: BaseScope, visited?: Set<object>): ScopeSnapshot {
  const meta = getDevRegistry().meta.get(target);
  if (meta) {
    const children: ScopeSnapshot[] = [];
    const seen = visited ?? new Set<object>();
    seen.add(target);
    for (const child of meta.children) {
      if (!seen.has(child)) {
        children.push(inspectScopeNode(child as BaseScope, seen));
      }
    }
    return {
      name: meta.name,
      kind: meta.kind as ScopeKind,
      disposed: target.disposed,
      size: target.size,
      children,
      createdAt: meta.createdAt,
      ...(meta.disposedAt !== undefined ? { disposedAt: meta.disposedAt } : {}),
    };
  }
  return {
    name: undefined,
    kind: "unknown",
    disposed: target.disposed,
    size: target.size,
    children: [],
  };
}

/** @internal */
export function inspectScope(target: unknown): ScopeSnapshot | null {
  const resolved = resolveDevScope(target);
  if (resolved !== undefined) {
    return inspectScopeNode(resolved as BaseScope);
  }
  return isBaseScope(target) ? inspectScopeNode(target) : null;
}

function formatLine(node: LeakSnapshot): string {
  const label = node.name ? `${node.name} (${node.kind})` : node.kind;
  const status = node.disposed ? "disposed" : "alive";
  return "size" in node ? `${label} [${status}, size=${node.size}]` : `${label} [${status}]`;
}

function renderLines(node: LeakSnapshot, prefix: string, isLast: boolean, isRoot: boolean, lines: string[]): void {
  if (isRoot) {
    lines.push(formatLine(node));
  } else {
    lines.push(`${prefix}${isLast ? "└── " : "├── "}${formatLine(node)}`);
  }
  if ("children" in node) {
    const childPrefix = isRoot ? "" : `${prefix}${isLast ? "    " : "│   "}`;
    for (let i = 0; i < node.children.length; i++) {
      renderLines(node.children[i], childPrefix, i === node.children.length - 1, false, lines);
    }
  }
}

/** @internal */
export function formatScopeTree(snapshot: LeakSnapshot): string {
  const lines: string[] = [];
  renderLines(snapshot, "", true, true, lines);
  return lines.join("\n");
}

function renderLeakLines(node: LeakSnapshot, prefix: string, isLast: boolean, lines: string[]): void {
  lines.push(`${prefix}${isLast ? "└── " : "├── "}${formatLine(node)}`);
  const childPrefix = `${prefix}${isLast ? "    " : "│   "}`;
  const children = "children" in node ? node.children : undefined;
  if (node.createdAt) {
    lines.push(
      `${childPrefix}${children && children.length > 0 ? "│   " : "    "}${node.createdAt.split("\n")[0].trim()}`,
    );
  }
  if (children) {
    for (let i = 0; i < children.length; i++) {
      renderLeakLines(children[i], childPrefix, i === children.length - 1, lines);
    }
  }
}

function formatLeaks(roots: readonly LeakSnapshot[], total: number): string {
  if (total === 0) {
    return "No leaks.";
  }
  const header =
    roots.length === total
      ? `Leaked ${total} ${total === 1 ? "resource" : "resources"}:`
      : `Leaked ${roots.length} ${roots.length === 1 ? "root" : "roots"} (${total} resources total):`;
  const lines = [header];
  for (let i = 0; i < roots.length; i++) {
    renderLeakLines(roots[i], "", i === roots.length - 1, lines);
  }
  return lines.join("\n");
}

function hasActiveParent(meta: DevScopeMeta, active: Set<object>): boolean {
  for (const parent of meta.parents) {
    if (active.has(parent)) {
      return true;
    }
  }
  return false;
}

function isExcluded(
  item: object,
  excluded: Set<object>,
  metaMap: WeakMap<object, DevScopeMeta>,
  visited?: Set<object>,
): boolean {
  if (excluded.has(item)) return true;
  const meta = metaMap.get(item) as DevScopeMeta;
  if (meta.parents.size === 0) return false;
  const seen = visited ?? new Set<object>();
  seen.add(item);
  for (const parent of meta.parents) {
    if (!seen.has(parent) && isExcluded(parent, excluded, metaMap, seen)) {
      return true;
    }
  }
  return false;
}

function getEffectiveActive(
  active: Set<object>,
  excluded: Set<object> | undefined,
  metaMap: WeakMap<object, DevScopeMeta>,
): Set<object> {
  if (excluded === undefined) {
    return active;
  }
  const effective = new Set<object>();
  for (const item of active) {
    if (!isExcluded(item, excluded, metaMap)) {
      effective.add(item);
    }
  }
  return effective;
}

function markReachable(
  node: object,
  active: Set<object>,
  metaMap: WeakMap<object, DevScopeMeta>,
  covered: Set<object>,
): void {
  if (covered.has(node)) return;
  covered.add(node);
  for (const child of (metaMap.get(node) as DevScopeMeta).children) {
    if (active.has(child)) {
      markReachable(child, active, metaMap, covered);
    }
  }
}

function pruneDisposed(active: Set<object>, metaMap: WeakMap<object, DevScopeMeta>): void {
  for (const item of active) {
    const meta = metaMap.get(item) as DevScopeMeta;
    if ((item as BaseScope).disposed || meta.disposedAt !== undefined) {
      active.delete(item);
    }
  }
}

function countActiveLeaks(active: Set<object>, excluded: Set<object> | undefined): number {
  if (active.size === 0) return 0;
  const { meta: metaMap } = getDevRegistry();
  pruneDisposed(active, metaMap);
  const live = getEffectiveActive(active, excluded, metaMap);
  let count = 0;
  for (const item of live) {
    const meta = metaMap.get(item) as DevScopeMeta;
    if (!isTrackedEffect(meta.kind) || !hasActiveParent(meta, live)) {
      count++;
    }
  }
  return count;
}

function collectLeaks(active: Set<object>, excluded: Set<object> | undefined): LeakSnapshot[] {
  if (active.size === 0) return [];
  const { meta: metaMap } = getDevRegistry();
  pruneDisposed(active, metaMap);
  const live = getEffectiveActive(active, excluded, metaMap);
  if (live.size === 0) return [];
  const roots: object[] = [];
  const covered = new Set<object>();

  for (const item of live) {
    const meta = metaMap.get(item) as DevScopeMeta;
    if (isTrackedEffect(meta.kind)) {
      if (!hasActiveParent(meta, live)) {
        roots.push(item);
      }
      covered.add(item);
    } else if (!hasActiveParent(meta, live)) {
      roots.push(item);
      markReachable(item, live, metaMap, covered);
    }
  }

  if (covered.size < live.size) {
    for (const item of live) {
      if (!covered.has(item)) {
        roots.push(item);
        markReachable(item, live, metaMap, covered);
      }
    }
  }

  return roots.map((item): LeakSnapshot => {
    const meta = metaMap.get(item) as DevScopeMeta;
    return isTrackedEffect(meta.kind)
      ? {
          name: meta.name,
          kind: meta.kind as "watch" | "subscribe",
          disposed: false,
          createdAt: meta.createdAt,
        }
      : inspectScopeNode(item as BaseScope);
  });
}

const PROD_LEAK_TRACKER: LeakTracker = {
  active: false,
  leaks: () => [],
  size: 0,
  format: () => "No leaks.",
  stop: () => {},
};

function createLeakTrackerInternal(options?: LeakTrackerOptions): LeakTracker {
  if (__DEV__) {
    let excluded: Set<object> | undefined;
    if (options?.exclude) {
      for (const target of options.exclude) {
        const resolved = resolveDevScope(target);
        if (resolved !== undefined) {
          (excluded ??= new Set()).add(resolved);
        }
      }
    }

    const active = new Set<object>();
    const { leakTrackers } = getDevRegistry();
    leakTrackers.add(active);
    let unsub: (() => void) | undefined = () => {
      leakTrackers.delete(active);
    };

    const stop = (): void => {
      if (unsub) {
        const fn = unsub;
        unsub = undefined;
        fn();
      }
    };

    const leaks = (): LeakSnapshot[] => collectLeaks(active, excluded);

    return {
      get active(): boolean {
        return unsub !== undefined;
      },
      leaks,
      get size(): number {
        return countActiveLeaks(active, excluded);
      },
      format: () => formatLeaks(leaks(), countActiveLeaks(active, excluded)),
      stop,
    };
  }
  return PROD_LEAK_TRACKER;
}

/**
 * Creates a stateful {@link LeakTracker} that records scopes and active effects created until
 * {@link LeakTracker.stop} is called and reports any that remain undisposed.
 * Resources owned transitively by scopes in `options.exclude` are excluded from leak reports.
 * Returns an inactive no-op tracker (`active === false`) in production builds.
 *
 * @category Debug
 */
export function trackLeaks(options?: LeakTrackerOptions): LeakTracker;
/**
 * Executes a function that never returns while tracking leaks, stopping the tracker when `fn` throws.
 *
 * @category Debug
 */
export function trackLeaks(fn: () => never, options?: LeakTrackerOptions): never;
/**
 * Executes an async function `fn` and resolves with a {@link LeakReport} of any scopes or
 * unowned active effects created during execution that were not disposed.
 * Stops tracking and rethrows if `fn` throws or rejects.
 *
 * @category Debug
 */
export function trackLeaks<T>(fn: () => PromiseLike<T>, options?: LeakTrackerOptions): Promise<LeakReport<Awaited<T>>>;
/**
 * Executes `fn` (sync or async) and reports any scopes or unowned active effects created
 * during execution that were not disposed. Stops tracking and rethrows on failure.
 *
 * @category Debug
 */
export function trackLeaks<T>(
  fn: () => T,
  options?: LeakTrackerOptions,
): [T] extends [never]
  ? never
  : 0 extends 1 & T
    ? LeakReport<any>
    : T extends PromiseLike<any>
      ? Promise<LeakReport<Awaited<T>>>
      : LeakReport<T>;
export function trackLeaks<T>(
  fnOrOptions?: (() => T) | LeakTrackerOptions,
  maybeOptions?: LeakTrackerOptions,
): LeakTracker | LeakReport<T> | Promise<LeakReport<Awaited<T>>> {
  if (!isFn(fnOrOptions)) {
    return createLeakTrackerInternal(fnOrOptions);
  }
  const fn = fnOrOptions;
  if (__DEV__) {
    const tracker = createLeakTrackerInternal(maybeOptions);
    const buildReport = <R>(result: R): LeakReport<R> => {
      tracker.stop();
      const leaks = tracker.leaks();
      const total = tracker.size;
      return {
        result,
        leaks,
        total,
        text: formatLeaks(leaks, total),
      };
    };
    try {
      const value = fn();
      const then = isObject(value) || isFn(value) ? (value as { then?: unknown }).then : undefined;
      if (isFn(then)) {
        return new Promise<Awaited<T>>((resolve, reject) => {
          then.call(value, resolve, reject);
        }).then(
          (resolved) => buildReport(resolved),
          (err) => {
            tracker.stop();
            throw err;
          },
        );
      }
      return buildReport(value);
    } catch (err) {
      tracker.stop();
      throw err;
    }
  }
  const value = fn();
  const then = isObject(value) || isFn(value) ? (value as { then?: unknown }).then : undefined;
  if (isFn(then)) {
    return new Promise<Awaited<T>>((resolve, reject) => {
      then.call(value, resolve, reject);
    }).then((resolved) => ({
      result: resolved,
      leaks: [],
      total: 0,
      text: "No leaks.",
    }));
  }
  return {
    result: value,
    leaks: [],
    total: 0,
    text: "No leaks.",
  };
}
