/**
 * A function that cleans up a resource when called.
 *
 * @category Lifecycle
 */
export type Disposer = () => void;

/**
 * An object with a `dispose()` method.
 *
 * @category Lifecycle
 */
export interface IDisposable {
  dispose(): void;
}

/**
 * Any value that can be disposed: a cleanup function, a TC39 `Disposable`, or an {@link IDisposable}.
 *
 * @category Lifecycle
 */
export type DisposableLike = Disposer | Disposable | IDisposable;

/**
 * Options for creating a disposal scope.
 *
 * @category Lifecycle
 */
export interface ScopeOptions {
  /**
   * Optional human-readable label for diagnostics and `embra/debug`.
   * When omitted in development builds, inferred from the enclosing class, function, or method when available.
   * Ignored in production builds.
   */
  name?: string;
}

/**
 * Kind identifier for disposal scopes.
 *
 * @category Lifecycle
 */
export type ScopeKind = "scope" | "scopeSet" | "scopeMap" | "scopeOne";

/**
 * Common read-only lifecycle interface shared by all disposal scopes.
 *
 * @category Lifecycle
 */
export interface BaseScope {
  /**
   * Whether this scope has been disposed.
   */
  readonly disposed: boolean;

  /**
   * Number of resources currently managed by this scope.
   */
  readonly size: number;

  /**
   * `AbortSignal` that aborts when this scope is disposed.
   */
  readonly signal: AbortSignal;
}

/**
 * Lifecycle ownership controls (`dispose` and full `flush`) for a disposal scope.
 *
 * Creators of {@link scope}, {@link scopeSet}, and {@link scopeMap} receive an `OwnedScope`.
 * Passing a scope across boundaries as {@link Scope}, {@link ScopeSet}, or {@link ScopeMap}
 * hides disposal and bulk clearing at the type level with zero runtime wrapper overhead.
 *
 * @category Lifecycle
 */
export type OwnedScope<T extends BaseScope = Scope> = T & {
  /**
   * Dispose all managed resources and permanently close this scope.
   * Safe to pass detached (does not depend on `this`) and participates in reverse scope
   * detachment (automatically removes this scope from containing parent scopes when disposed early).
   */
  dispose(this: void): void;

  /**
   * Dispose and clear all currently managed resources without closing this scope.
   */
  flush(): void;
};

/**
 * An ordered (LIFO) disposal scope.
 *
 * Passing a scope as `Scope` hides `dispose()` and `flush()` at the type level.
 * See {@link OwnedScope} for the owned view returned by {@link scope}.
 *
 * @category Lifecycle
 */
export interface Scope extends BaseScope {
  /**
   * Register a disposable resource (or `null` / `undefined` as a no-op) and return it.
   */
  use<T extends DisposableLike | null | undefined>(value: T): T;

  /**
   * Register multiple disposable resources from an iterable (ignoring `null` / `undefined` entries).
   */
  useAll(items: Iterable<DisposableLike | null | undefined>): void;

  /**
   * Register a non-disposable value with an explicit cleanup callback and return the value.
   */
  adopt<T>(value: T, onDispose: (value: T) => void): T;
}

/**
 * A deduplicated disposal scope keyed by resource reference.
 *
 * Passing a scope as `ScopeSet` hides `dispose()` and full `flush()` at the type level
 * while preserving targeted `flush(value)`. See {@link OwnedScope} for the owned view returned by {@link scopeSet}.
 *
 * @category Lifecycle
 */
export interface ScopeSet extends Scope {
  /**
   * Check whether a resource is currently managed by this scope.
   */
  has(value: unknown): boolean;

  /**
   * Remove a resource from this scope without disposing it.
   * @returns `true` if the resource was present and removed.
   */
  remove(value: unknown): boolean;

  /**
   * Dispose and remove a specific resource.
   */
  flush(value: unknown): void;
}

/**
 * A keyed refreshable disposal scope. Replacing an existing key disposes its previous resource first.
 *
 * Passing a scope as `ScopeMap` hides `dispose()` and full `flush()` at the type level
 * while preserving targeted `flush(key)`. See {@link OwnedScope} for the owned view returned by {@link scopeMap}.
 *
 * @category Lifecycle
 */
export interface ScopeMap<K = unknown> extends BaseScope {
  /**
   * Register a disposable resource under `key` (disposing any previous entry at `key`) and return it.
   * Passing `null` or `undefined` flushes `key` without storing a new entry.
   * The replaced entry's disposer must not re-entrantly write to the same `key`.
   */
  use<T extends DisposableLike | null | undefined>(key: K, value: T): T;

  /**
   * Register a non-disposable value under `key` with an explicit cleanup callback
   * (disposing any previous entry at `key`) and return the value.
   * The replaced entry's disposer must not re-entrantly write to the same `key`.
   */
  adopt<T>(key: K, value: T, onDispose: (value: T) => void): T;

  /**
   * Get the resource currently stored under `key`, if any.
   */
  get(key: K): unknown;

  /**
   * Check whether `key` currently has a managed resource.
   */
  has(key: K): boolean;

  /**
   * Return an iterator of all active keys.
   */
  keys(): IterableIterator<K>;

  /**
   * Remove the resource at `key` without disposing it.
   * @returns The removed resource, or `undefined` if `key` was not present.
   */
  remove(key: K): unknown;

  /**
   * Dispose and remove the resource at `key`.
   */
  flush(key: K): void;
}

/**
 * A single-slot refreshable disposal scope. Setting a new resource disposes the previous one first.
 *
 * Always owned: includes `dispose()` and `flush()` directly.
 *
 * @category Lifecycle
 */
export interface ScopeOne<T = unknown> extends OwnedScope<BaseScope> {
  /**
   * `1` if a resource is currently held, otherwise `0`.
   */
  readonly size: 0 | 1;

  /**
   * The currently managed resource, or `undefined` if empty.
   */
  readonly current: T | undefined;

  /**
   * Replace the current slot with a disposable resource (disposing the previous one first) and return it.
   * Passing `null` or `undefined` flushes the slot.
   * The replaced entry's disposer must not re-entrantly write to this slot.
   */
  use<V extends (T & DisposableLike) | null | undefined>(value: V): V;

  /**
   * Replace the current slot with a non-disposable value and explicit cleanup callback
   * (disposing the previous one first) and return the value.
   * The replaced entry's disposer must not re-entrantly write to this slot.
   */
  adopt<V extends T>(value: V, onDispose: (value: V) => void): V;

  /**
   * Check whether `value` is the currently held resource (using `Object.is`).
   */
  is(value: unknown): boolean;

  /**
   * Remove the current resource without disposing it.
   * @returns The removed resource, or `undefined` if the slot was empty.
   */
  remove(): T | undefined;
}
