import {
  type DetachHost,
  type DetachListener,
  detach,
  detachable,
  isHost,
  registerDetach,
  resolveDetachHost,
  unsubDetach,
} from "./detach";
import { clearDevChildren, getDevDisposedMessage, linkDevValue, markDevDisposed, unlinkDevValue } from "./dev";
import type { IDisposable } from "./types";
import { disposeEntry, type ScopeEntry, throwErrors } from "./utils";

/**
 * Minimal base class for all disposal scopes (shared public getters & `instanceof` identity).
 * Wrapped in a pure IIFE so importing only `dispose` / `isDisposable` tree-shakes `ScopeBase` away.
 * @internal
 */
export interface ScopeBase extends IDisposable {
  disposed: boolean;
  ctrl_: AbortController | null;
  readonly signal: AbortSignal;
  dispose(this: void): void;
}

/** @internal */
export const ScopeBase: new (drain: (s: any) => unknown[] | undefined) => ScopeBase = /* @__PURE__ */ (() => {
  class Base implements ScopeBase {
    disposed = false;
    ctrl_: AbortController | null = null;
    readonly dispose: (this: void) => void;

    constructor(drain: (s: any) => unknown[] | undefined) {
      this.dispose = detachable(() => {
        if (detach(this.dispose)) {
          this.disposed = true;
          if (__DEV__) {
            markDevDisposed(this, this.dispose);
          }
          this.ctrl_?.abort();
          throwErrors(drain(this));
        }
      });
    }

    get signal(): AbortSignal {
      return this.disposed
        ? (this.ctrl_?.signal ?? AbortSignal.abort())
        : (this.ctrl_ ??= new AbortController()).signal;
    }
  }
  return Base;
})();

/**
 * Shared state shape for Map-backed scopes (`ScopeSet` and `ScopeMap`).
 * @internal
 */
export interface MapScopeState<K> extends ScopeBase, DetachListener {
  items_: Map<K, ScopeEntry> | null;
  dup_: boolean;
}

/** @internal */
export function flushScope<S extends ScopeBase>(s: S, drain: (s: S) => unknown[] | undefined): void {
  if (!s.disposed) {
    throwErrors(drain(s));
  }
}

/** @internal */
export function assertAlive(s: ScopeBase): void {
  if (s.disposed) {
    throw new ReferenceError(__DEV__ ? getDevDisposedMessage(s) : "disposed");
  }
}

/** @internal */
export function removeMapEntry<K>(s: MapScopeState<K>, key: K): ScopeEntry | undefined {
  const items = s.items_;
  if (items) {
    const entry = items.get(key);
    if (entry) {
      items.delete(key);
      if (!entry.f) {
        const host = resolveDetachHost(entry.v);
        if (host) {
          if (s.dup_) {
            for (const e of items.values()) {
              if (!e.f && isHost(e.v, host)) {
                // The remaining registration owns both the detach hook and debug edge.
                return entry;
              }
            }
          }
          unsubDetach(host as DetachHost, s);
        }
      }
      if (__DEV__) {
        unlinkDevValue(s, entry, items);
      }
      return entry;
    }
  }
}

/** @internal */
export function flushMapKey<K>(s: MapScopeState<K>, key: K): void {
  const entry = removeMapEntry(s, key);
  if (entry) {
    disposeEntry(entry);
  }
}

/** @internal */
export function setMapEntry<K>(s: MapScopeState<K>, key: K, entry: ScopeEntry): void {
  const res = registerDetach(entry.v, s);
  if (res) {
    if (res === 2) {
      s.dup_ = true;
    }
    (s.items_ ??= new Map()).set(key, entry);
    if (__DEV__) {
      linkDevValue(s, entry.v);
    }
  }
}

/** @internal */
export function detachMap<K>(s: MapScopeState<K>, host: unknown): void {
  const items = s.items_;
  if (items) {
    for (const [k, entry] of items) {
      if (!entry.f && isHost(entry.v, host)) {
        items.delete(k);
      }
    }
  }
}

/** @internal */
export function drainMap<K>(s: MapScopeState<K>): unknown[] | undefined {
  const items = s.items_;
  s.items_ = null;
  s.dup_ = false;
  if (items) {
    if (__DEV__) {
      clearDevChildren(s);
    }
    let errors: unknown[] | undefined;
    for (const entry of items.values()) {
      try {
        disposeEntry(entry);
      } catch (err) {
        (errors ??= []).push(err);
      }
    }
    return errors;
  }
}
