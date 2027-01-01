import { getGlobalBucket } from "../base/global";
import { isFn } from "../base/utils";
import type { ScopeKind } from "./types";
import type { ScopeEntry } from "./utils";

/**
 * Resource kinds tracked by the dev scope and leak registry.
 * @internal
 */
export type DevResourceKind = ScopeKind | "watch" | "subscribe";

/**
 * Dev metadata attached to scopes and active effects when `__DEV__` is enabled.
 * @internal
 */
export interface DevScopeMeta {
  readonly kind: DevResourceKind;
  readonly name: string | undefined;
  readonly createdAt: string;
  readonly disposedAt: string | undefined;
  readonly children: Set<object>;
  readonly parents: Set<object>;
}

interface RawStack {
  readonly err: { stack?: string };
  readonly skip: number;
}

interface InternalDevScopeMeta extends DevScopeMeta {
  readonly ref: WeakRef<object>;
  disposedErr?: RawStack;
  mayHaveDuplicateParent?: boolean;
}

/**
 * Shared dev registry stored on `globalThis` so `embra` and `embra/debug`
 * share state across separate bundle entry points without polluting public exports.
 * @internal
 */
export interface DevRegistry {
  readonly meta: WeakMap<object, DevScopeMeta>;
  readonly byDispose: WeakMap<object, object>;
  readonly leakTrackers: Set<Set<object>>;
  readonly live: Set<WeakRef<object>>;
  readonly reactManaged: WeakSet<object>;
  onChange?: () => void;
  getOwned(target: unknown): unknown[];
}

function getOwned(target: unknown): unknown[] {
  const scope = resolveDevScope(target) ?? target;
  if (!scope || typeof scope !== "object") return [];
  const out: unknown[] = [];
  const push = (raw: unknown): void => {
    const resolved = resolveDevScope(raw) ?? raw;
    if (!out.includes(resolved)) {
      out.push(resolved);
    }
  };
  const s = scope as { items_?: unknown[] | Map<unknown, ScopeEntry> | null; entry_?: ScopeEntry | null };
  if (Array.isArray(s.items_)) {
    for (let i = 0; i < s.items_.length; i++) {
      push(s.items_[i]);
    }
  } else if (s.items_ instanceof Map) {
    for (const entry of s.items_.values()) {
      if (!entry.f) {
        push(entry.v);
      }
    }
  } else if (s.entry_ && !s.entry_.f) {
    push(s.entry_.v);
  }
  return out;
}

/** @internal */
export function getDevRegistry(): DevRegistry {
  return (getGlobalBucket().__dev_scope ??= {
    meta: new WeakMap(),
    byDispose: new WeakMap(),
    leakTrackers: new Set(),
    live: new Set(),
    reactManaged: new WeakSet(),
    getOwned,
  }) as DevRegistry;
}

/** @internal */
export function markDevReactManaged(target: unknown): void {
  const resolved = resolveDevScope(target);
  if (resolved) {
    getDevRegistry().reactManaged.add(resolved);
  }
}

type StackEntry = ((...args: any[]) => unknown) | (abstract new (...args: any[]) => unknown);

function captureRawStack(entryFn?: StackEntry, fallbackSkip = 4): RawStack {
  if (entryFn && isFn(Error.captureStackTrace)) {
    const err: { stack?: string } = {};
    Error.captureStackTrace(err, entryFn);
    return { err, skip: 1 };
  }
  return { err: new Error(), skip: fallbackSkip };
}

/** @internal */
export function formatErrorStack(err: { stack?: string }, skip: number): string {
  const lines = (err.stack as string).split("\n");
  const start = lines[0].startsWith("Error") ? skip : skip - 1;
  return lines.slice(start).join("\n");
}

function formatStack(raw: RawStack): string {
  return formatErrorStack(raw.err, raw.skip);
}

function inferNameFromStack(stack: string): string | undefined {
  const lines = stack.split("\n");
  const line = lines[0].includes("<instance_members_initializer>") ? lines[1] : lines[0];
  if (!line) return undefined;
  const v8 = /^\s*at (?:async )?(?:new )?([^\s(]+)(?: \[as [^\]]+\])? \(/.exec(line);
  if (v8) {
    return v8[1].includes("<") ? undefined : v8[1];
  }
  const jsc = /^([^\s@]+)@/.exec(line);
  if (jsc) {
    return jsc[1] === "anonymous" ? undefined : jsc[1];
  }
  return undefined;
}

/** @internal */
export function isTrackedEffect(kind: DevResourceKind): boolean {
  return kind === "watch" || kind === "subscribe";
}

/** @internal */
export function resolveDevScope(value: unknown): object | undefined {
  if (value == null) return undefined;
  const { meta, byDispose } = getDevRegistry();
  if (meta.has(value as object)) return value as object;
  if (isFn(value)) return byDispose.get(value);
  const dispose = (value as { dispose?: unknown }).dispose;
  return isFn(dispose) ? byDispose.get(dispose) : undefined;
}

/** @internal */
export function registerDevScope(
  scope: { dispose: () => void },
  kind: DevResourceKind,
  name?: string,
  entryFn?: StackEntry,
  fallbackSkip?: number,
): void {
  const registry = getDevRegistry();
  const { meta, byDispose, leakTrackers, live } = registry;
  const createdRaw = captureRawStack(entryFn, fallbackSkip);
  let resolvedName: string | undefined = name;
  let hasName = name !== undefined;
  let resolvedCreatedAt: string | undefined;
  let resolvedDisposedAt: string | undefined;
  const ref = new WeakRef(scope);

  const entry: InternalDevScopeMeta = {
    kind,
    ref,
    get name(): string | undefined {
      if (!hasName) {
        hasName = true;
        resolvedName = inferNameFromStack(entry.createdAt);
      }
      return resolvedName;
    },
    get createdAt(): string {
      return (resolvedCreatedAt ??= formatStack(createdRaw));
    },
    get disposedAt(): string | undefined {
      return entry.disposedErr ? (resolvedDisposedAt ??= formatStack(entry.disposedErr)) : undefined;
    },
    children: new Set(),
    parents: new Set(),
  };

  meta.set(scope, entry);
  byDispose.set(scope.dispose, scope);
  live.add(ref);
  for (const tracker of leakTrackers) {
    tracker.add(scope);
  }
  registry.onChange?.();
}

/** @internal */
export function aliasDevDispose(alias: () => void, target: () => void): void {
  const { byDispose } = getDevRegistry();
  const scope = byDispose.get(target);
  if (scope) {
    byDispose.set(alias, scope);
  }
}

/** @internal */
export function markDevDisposed(scope: object, disposeFn?: () => void): void {
  const registry = getDevRegistry();
  const { meta, leakTrackers, live } = registry;
  const entry = meta.get(scope) as InternalDevScopeMeta | undefined;
  if (entry) {
    entry.disposedErr = captureRawStack(disposeFn);
    live.delete(entry.ref);
    for (const parent of entry.parents) {
      (meta.get(parent) as DevScopeMeta).children.delete(scope);
    }
    entry.parents.clear();
  }
  for (const tracker of leakTrackers) {
    tracker.delete(scope);
  }
  registry.onChange?.();
}

/** @internal */
export function linkDevValue(parent: object, value: unknown): void {
  const child = resolveDevScope(value);
  if (child) {
    const registry = getDevRegistry();
    const { meta } = registry;
    const parentMeta = meta.get(parent);
    const childMeta = meta.get(child) as InternalDevScopeMeta | undefined;
    if (parentMeta && childMeta && childMeta.disposedErr === undefined) {
      if (!isTrackedEffect(childMeta.kind)) {
        parentMeta.children.add(child);
      }
      if (childMeta.parents.has(parent)) {
        childMeta.mayHaveDuplicateParent = true;
      } else {
        childMeta.parents.add(parent);
      }
      registry.onChange?.();
    }
  }
}

/** @internal */
export function unlinkDevValue(parent: object, entry: ScopeEntry, remaining?: ReadonlyMap<unknown, ScopeEntry>): void {
  if (!entry.f) {
    const child = resolveDevScope(entry.v);
    if (child) {
      const registry = getDevRegistry();
      const { meta } = registry;
      const childMeta = meta.get(child) as InternalDevScopeMeta;
      // Only duplicate registrations can leave another handle for this resource.
      if (remaining && childMeta.mayHaveDuplicateParent) {
        for (const other of remaining.values()) {
          if (!other.f && resolveDevScope(other.v) === child) return;
        }
        // Only other parents can still hold duplicates.
        childMeta.mayHaveDuplicateParent = childMeta.parents.size > 1;
      }
      const parentMeta = meta.get(parent);
      if (parentMeta) {
        parentMeta.children.delete(child);
        childMeta.parents.delete(parent);
        registry.onChange?.();
      }
    }
  }
}

/** @internal */
export function clearDevChildren(parent: object): void {
  const registry = getDevRegistry();
  const { meta } = registry;
  const parentMeta = meta.get(parent);
  if (parentMeta && parentMeta.children.size > 0) {
    for (const child of parentMeta.children) {
      (meta.get(child) as DevScopeMeta).parents.delete(parent);
    }
    parentMeta.children.clear();
    registry.onChange?.();
  }
}

/** @internal */
export function getDevDisposedMessage(scope: object): string {
  const entry = getDevRegistry().meta.get(scope);
  if (!entry) {
    return "disposed";
  }
  const label = entry.name ? `${entry.kind} "${entry.name}"` : entry.kind;
  return `Cannot use disposed ${label}.\nOriginally disposed at:\n${entry.disposedAt}`;
}
