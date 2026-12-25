import { isObject } from "../base/utils";
import { type DevScopeMeta, getDevRegistry, isTrackedEffect, resolveDevScope } from "../disposable/dev";
import type { BaseScope, ScopeKind } from "../disposable/types";

/**
 * Snapshot of a disposal scope (or leaked active effect) and its live child scopes.
 *
 * @category Debug
 */
export interface ScopeSnapshot {
  readonly name: string | undefined;
  readonly kind: ScopeKind | "watch" | "subscribe" | "unknown";
  readonly disposed: boolean;
  readonly size: number;
  readonly children: ScopeSnapshot[];
  readonly createdAt?: string;
  readonly disposedAt?: string;
}

/**
 * Result returned by {@link trackLeaks}.
 *
 * @category Debug
 */
export interface LeakReport<T> {
  readonly result: T;
  /** Root-level leaked scope trees and unowned active effects created during tracking. */
  readonly leaks: ScopeSnapshot[];
  /** Total number of undisposed scopes and unowned active effects created during tracking. */
  readonly total: number;
  readonly text: string;
}

/**
 * Stateful leak tracker for async tests or `beforeEach` / `afterEach` hooks.
 *
 * @category Debug
 */
export interface LeakTracker {
  /** Root-level snapshots of scopes and unowned effects created since tracking began that are still alive. */
  leaks(): ScopeSnapshot[];
  /** Total number of undisposed scopes and unowned active effects recorded since tracking began. */
  readonly size: number;
  /** Plain-text tree summary of currently leaked resources. */
  format(): string;
  /** Stop tracking new scopes and effects. */
  stop(): void;
}

/** @internal */
export function isBaseScope(target: unknown): target is BaseScope {
  return (
    isObject(target) &&
    typeof (target as BaseScope).disposed === "boolean" &&
    typeof (target as BaseScope).size === "number" &&
    "signal" in target
  );
}

/** @internal */
export function isScopeSnapshot(target: unknown): target is ScopeSnapshot {
  return (
    isObject(target) &&
    "kind" in target &&
    typeof (target as ScopeSnapshot).disposed === "boolean" &&
    typeof (target as ScopeSnapshot).size === "number" &&
    Array.isArray((target as ScopeSnapshot).children)
  );
}

function inspectScopeNode(target: BaseScope, visited?: Set<object>): ScopeSnapshot {
  if (__DEV__) {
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
        kind: meta.kind,
        disposed: target.disposed,
        size: target.size,
        children,
        createdAt: meta.createdAt,
        ...(meta.disposedAt !== undefined ? { disposedAt: meta.disposedAt } : {}),
      };
    }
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
  if (__DEV__) {
    const resolved = resolveDevScope(target);
    if (resolved !== undefined) {
      const meta = getDevRegistry().meta.get(resolved) as DevScopeMeta;
      if (!isTrackedEffect(meta.kind)) {
        return inspectScopeNode(resolved as BaseScope);
      }
      return null;
    }
  }
  return isBaseScope(target) ? inspectScopeNode(target) : null;
}

function formatLine(node: ScopeSnapshot): string {
  const label = node.name ? `${node.name} (${node.kind})` : node.kind;
  const status = node.disposed ? "disposed" : "alive";
  return node.kind === "watch" || node.kind === "subscribe"
    ? `${label} [${status}]`
    : `${label} [${status}, size=${node.size}]`;
}

function renderLines(node: ScopeSnapshot, prefix: string, isLast: boolean, isRoot: boolean, lines: string[]): void {
  if (isRoot) {
    lines.push(formatLine(node));
  } else {
    lines.push(`${prefix}${isLast ? "└── " : "├── "}${formatLine(node)}`);
  }
  const childPrefix = isRoot ? "" : `${prefix}${isLast ? "    " : "│   "}`;
  for (let i = 0; i < node.children.length; i++) {
    renderLines(node.children[i], childPrefix, i === node.children.length - 1, false, lines);
  }
}

/** @internal */
export function formatScopeTree(snapshot: ScopeSnapshot): string {
  const lines: string[] = [];
  renderLines(snapshot, "", true, true, lines);
  return lines.join("\n");
}

function renderLeakLines(node: ScopeSnapshot, prefix: string, isLast: boolean, lines: string[]): void {
  lines.push(`${prefix}${isLast ? "└── " : "├── "}${formatLine(node)}`);
  const childPrefix = `${prefix}${isLast ? "    " : "│   "}`;
  if (node.createdAt) {
    lines.push(`${childPrefix}${node.children.length > 0 ? "│   " : "    "}${node.createdAt.split("\n")[0].trim()}`);
  }
  for (let i = 0; i < node.children.length; i++) {
    renderLeakLines(node.children[i], childPrefix, i === node.children.length - 1, lines);
  }
}

function formatLeaks(roots: ScopeSnapshot[], total: number): string {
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

function countActiveLeaks(active: Set<object>): number {
  if (active.size === 0) return 0;
  const { meta: metaMap } = getDevRegistry();
  pruneDisposed(active, metaMap);
  let count = 0;
  for (const item of active) {
    const meta = metaMap.get(item) as DevScopeMeta;
    if (!isTrackedEffect(meta.kind) || !hasActiveParent(meta, active)) {
      count++;
    }
  }
  return count;
}

function collectLeaks(active: Set<object>): ScopeSnapshot[] {
  if (active.size === 0) return [];
  const { meta: metaMap } = getDevRegistry();
  pruneDisposed(active, metaMap);
  if (active.size === 0) return [];
  const roots: object[] = [];
  const covered = new Set<object>();

  for (const item of active) {
    const meta = metaMap.get(item) as DevScopeMeta;
    if (isTrackedEffect(meta.kind)) {
      if (!hasActiveParent(meta, active)) {
        roots.push(item);
      }
      covered.add(item);
    } else if (!hasActiveParent(meta, active)) {
      roots.push(item);
      markReachable(item, active, metaMap, covered);
    }
  }

  if (covered.size < active.size) {
    for (const item of active) {
      if (!covered.has(item)) {
        roots.push(item);
        markReachable(item, active, metaMap, covered);
      }
    }
  }

  return roots.map((item) => {
    const meta = metaMap.get(item) as DevScopeMeta;
    return isTrackedEffect(meta.kind)
      ? {
          name: meta.name,
          kind: meta.kind,
          disposed: false,
          size: 0,
          children: [],
          createdAt: meta.createdAt,
        }
      : inspectScopeNode(item as BaseScope);
  });
}

const PROD_LEAK_TRACKER: LeakTracker = {
  leaks: () => [],
  size: 0,
  format: () => "No leaks.",
  stop: () => {},
};

/**
 * Create a leak tracker that records all scopes and active effects created until
 * {@link LeakTracker.stop} is called and reports any that remain undisposed.
 * No-op in production builds.
 *
 * @category Debug
 */
export function createLeakTracker(): LeakTracker {
  if (__DEV__) {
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

    const leaks = (): ScopeSnapshot[] => collectLeaks(active);

    return {
      leaks,
      get size(): number {
        return countActiveLeaks(active);
      },
      format: () => formatLeaks(leaks(), countActiveLeaks(active)),
      stop,
    };
  }
  return PROD_LEAK_TRACKER;
}

/**
 * Execute `fn` and report any scopes or unowned active effects created during execution
 * that were not disposed.
 *
 * @category Debug
 */
export function trackLeaks<T>(fn: () => T): LeakReport<T> {
  if (__DEV__) {
    const tracker = createLeakTracker();
    let result: T;
    try {
      result = fn();
    } finally {
      tracker.stop();
    }
    const leaks = tracker.leaks();
    const total = tracker.size;
    return {
      result,
      leaks,
      total,
      text: formatLeaks(leaks, total),
    };
  }
  return {
    result: fn(),
    leaks: [],
    total: 0,
    text: "No leaks.",
  };
}
