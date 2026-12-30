import { isFn } from "../base/utils";
import { registerDevScope } from "../disposable/dev";
import { CONTRACT_SYMBOL, CONTRACT_VERSION, NodeFlags } from "./constants";
import {
  batch,
  ComputedNode,
  flush,
  Lens,
  readSource,
  runBatch,
  runEffect,
  type Source,
  untrack,
  ValueNode,
  WatchNode,
} from "./node";
import { checkDevMutation, runtime } from "./runtime";

import type {
  Cleanup,
  EffectContext,
  Owned,
  Readable,
  ReadableOptions,
  Setter,
  WatchEffect,
  Writable,
  WritableOptions,
} from "./types";

export type { ReadableOptions, WritableOptions };
export { batch, flush, untrack };

/**
 * Extracts the value type from a {@link Readable}, or preserves `null` / `undefined`.
 *
 * @category Utilities
 */
export type ReadableValue<T> = T extends Readable<infer V> ? V : T extends null | undefined ? T : never;

/**
 * Maps a tuple or array of {@link Readable}s (or `null` / `undefined` entries) to their corresponding value types.
 *
 * @category Utilities
 */
export type ReadableValues<T extends readonly (Readable | null | undefined)[]> = {
  [K in keyof T]: ReadableValue<T[K]>;
};

/**
 * Returns `true` if `value` is a {@link Readable} (including {@link Writable}).
 *
 * @category Utilities
 */
export function isReadable<T>(value: Readable<T> | null | undefined): value is Readable<T>;
/**
 * Returns `true` if `value` is a {@link Readable} (including {@link Writable}).
 *
 * @category Utilities
 */
export function isReadable<T = any>(value: unknown): value is Readable<T>;
export function isReadable(value: unknown): value is Readable {
  return (value as Readable | undefined)?.[CONTRACT_SYMBOL] === CONTRACT_VERSION;
}

/**
 * Returns `true` if `value` is a {@link Writable}.
 *
 * @category Utilities
 */
export function isWritable<T, S = T>(value: Readable<T> | null | undefined): value is Writable<T, S>;
/**
 * Returns `true` if `value` is a {@link Writable}.
 *
 * @category Utilities
 */
export function isWritable<T = any, S = T>(value: unknown): value is Writable<T, S>;
export function isWritable(value: unknown): value is Writable {
  return isReadable(value) && isFn((value as Writable).set);
}

/**
 * Returns a lightweight {@link Writable} view over `source` with a custom
 * {@link Writable.set | set} method, without mutating `source` or adding a node
 * to the reactive dependency graph.
 *
 * Accepts any {@link Readable} (including an existing {@link Writable}, {@link computed},
 * or {@link derived}), whether {@link Owned} or borrowed. The setter may accept a different
 * input type `S` from the read type `T`.
 *
 * @example
 * ```ts
 * const celsius$ = writable(0);
 * const fahrenheit$ = withSetter(
 *   derived(celsius$, (c) => (c * 9) / 5 + 32),
 *   (f: number) => celsius$.set(((f - 32) * 5) / 9),
 * );
 *
 * const volume$ = writable(50);
 * const safeVolume$ = withSetter(volume$, (v: number | string) => {
 *   volume$.set(Math.min(100, Math.max(0, Number(v))));
 * });
 * ```
 *
 * @category Primitives
 */
export function withSetter<T, S = T>(source: Readable<T>, setter: Setter<S>): Writable<T, S> {
  return new Lens(((source as Lens<T>).lens_ ?? source) as Source<T>, setter);
}

/**
 * Creates an {@link Owned} {@link Writable} reactive value initialized to `value`.
 *
 * @category Primitives
 */
export function writable<T = any>(value: T, config?: WritableOptions<T>): Owned<Writable<T>> {
  return new ValueNode(value, config);
}

/**
 * Computes lazily and caches within the current synchronous turn while dynamically
 * tracking any {@link Readable} or reactive collection reads during evaluation.
 *
 * Prefer {@link derived} when dependencies are fixed; use `computed` for conditional
 * or dynamic dependencies (such as short-circuit branches, nested {@link Readable}s,
 * or per-key reactive collection queries).
 *
 * Unobserved nodes disconnect in a microtask and recompute on the next read.
 * Keep `compute` and `equal` pure. Perform writes, effect registration, disposal
 * and explicit flushing outside these callbacks.
 *
 * Only successful values are published. A failed computation or equality check
 * leaves the previous value intact and retries on the next read. A throwing
 * `get()` still counts as a dependency. Inputs the run never reached are dropped.
 *
 * Dependencies may be checked before `compute` runs. Catching a dependency's
 * exception inside `compute` cannot reliably drive a fallback. Represent expected
 * failures as values where they arise so downstream observers can react to them.
 *
 * @category Primitives
 */
export function computed<T>(compute: () => T, options?: ReadableOptions<T>): Owned<Readable<T>> {
  const node = new ComputedNode(compute, options);
  if (__DEV__ && options?.name === undefined && compute.name) {
    node.name = compute.name;
  }
  return node;
}

function unwrapDep(dep: Readable | null | undefined): Source | null | undefined {
  return dep != null ? ((dep as Lens).lens_ ?? (dep as Source)) : dep;
}

function readDep(dep: Source | null | undefined): any {
  return dep != null ? (runtime.currentObserver_ !== null ? dep.get() : readSource(dep)) : dep;
}

function derived1<R>(s0: Source | null | undefined, compute: (v0: any) => R): () => R {
  return () => {
    const v0 = readDep(s0);
    runtime.currentObserver_ = null;
    return compute(v0);
  };
}

function derived2<R>(
  s0: Source | null | undefined,
  s1: Source | null | undefined,
  compute: (v0: any, v1: any) => R,
): () => R {
  return () => {
    const v0 = readDep(s0);
    const v1 = readDep(s1);
    runtime.currentObserver_ = null;
    return compute(v0, v1);
  };
}

function derivedN<R>(deps: (Source | null | undefined)[], compute: (...values: any[]) => R): () => R {
  return () => {
    const values = [];
    for (let i = 0; i < deps.length; i++) {
      values.push(readDep(deps[i]));
    }
    runtime.currentObserver_ = null;
    return compute(...values);
  };
}

/**
 * Creates a lazy derived {@link Readable} from an explicitly declared dependency.
 *
 * Prefer `derived` over {@link computed} whenever dependencies are fixed: it avoids
 * dynamic tracking overhead on updates and isolates `compute` from accidental reads.
 * Pass a reactive collection's `$` readable when depending on whole-collection updates.
 * `null` and `undefined` sources pass through as `null` / `undefined` without subscribing.
 * Caches within the current synchronous turn. Unobserved nodes disconnect in a microtask.
 * Like {@link computed}, this publishes only successful values and retries failures
 * on the next read. The same purity rules apply to `compute` and `equal`.
 *
 * @category Primitives
 */
export function derived<T, R>(
  source: Readable<T>,
  compute: (value: T) => R,
  options?: ReadableOptions<R>,
): Owned<Readable<R>>;
/**
 * Creates a lazy derived {@link Readable} from an explicitly declared {@link Readable}, `null`, or `undefined` dependency.
 * `null` and `undefined` sources pass through as `null` / `undefined` without subscribing.
 * The same purity and error rules as {@link computed} apply.
 *
 * @category Primitives
 */
export function derived<T extends Readable | null | undefined, R>(
  source: T,
  compute: (value: ReadableValue<T>) => R,
  options?: ReadableOptions<R>,
): Owned<Readable<R>>;
/**
 * Creates a lazy derived {@link Readable} from explicitly declared dependencies.
 * Prefer `derived` over {@link computed} when dependencies are fixed.
 * Pass a reactive collection's `$` readable when depending on whole-collection updates.
 * `null` and `undefined` entries pass through as `null` / `undefined` without subscribing.
 * The same purity and error rules as {@link computed} apply.
 *
 * @category Primitives
 */
export function derived<const T extends readonly (Readable | null | undefined)[], R>(
  sources: T,
  compute: (...values: ReadableValues<T>) => R,
  options?: ReadableOptions<R>,
): Owned<Readable<R>>;
export function derived<R>(
  sources: Readable | null | undefined | readonly (Readable | null | undefined)[],
  compute: (...values: any[]) => R,
  options?: ReadableOptions<R>,
): Owned<Readable<R>> {
  const isArray = Array.isArray(sources);
  const fn =
    !isArray || sources.length === 1
      ? derived1(unwrapDep(isArray ? sources[0] : sources), compute)
      : sources.length === 2
        ? derived2(unwrapDep(sources[0]), unwrapDep(sources[1]), compute)
        : derivedN(sources.map(unwrapDep), compute);
  const node = new ComputedNode(fn, options);
  node.flags_ |= NodeFlags.DepsStatic;
  if (__DEV__) {
    if (options?.name === undefined && compute.name) {
      node.name = compute.name;
    }
    const rawDeps = isArray ? sources : [sources];
    node.__dev_staticDeps = rawDeps.map(unwrapDep).filter((d): d is Source => d != null);
  }
  return node;
}

export type { WatchEffect };

/**
 * Scheduling options for {@link watch}.
 *
 * @category Effects & Scheduling
 */
export interface WatchOptions {
  /** Run synchronously after the current batch instead of in a microtask. Defaults to `false`. */
  sync?: boolean;
}

/**
 * Runs immediately, then in synchronous batches or asynchronous microtasks.
 * Register effects outside computation and equality callbacks.
 * Effects check their latest inputs at their turn; reads remain live.
 * A single publication reruns the effect without comparing its input again.
 * When multiple publications occur, the effect compares the latest value with
 * its observed value and skips the callback and cleanup if its inputs are equal.
 * If cleanup or a callback throws, the flush continues and rethrows the first
 * error at the end. Each registered cleanup runs at most once.
 * An effect that fails during registration is disposed.
 *
 * The returned cleanup function participates in reverse scope detachment and automatically
 * detaches from containing scopes if disposed early or via `this.dispose()`.
 *
 * @category Effects & Scheduling
 */
export function watch(effect: WatchEffect, options?: WatchOptions): Cleanup {
  const node = new WatchNode(effect, options?.sync ? NodeFlags.None : NodeFlags.QueueModeAsync);
  if (__DEV__) {
    registerDevScope(node, "watch", effect.name || undefined, watch, 4);
  }
  runBatch(() => runEffect(node), node);
  return node.dispose;
}

/**
 * Options for {@link until}.
 *
 * @category Effects & Scheduling
 */
export interface UntilOptions extends WatchOptions {
  /** Optional `AbortSignal` to cancel waiting and reject with `signal.reason`. */
  signal?: AbortSignal;
}

/**
 * Waits until `source` resolves to a truthy value and resolves with that value.
 *
 * Pass a {@link Readable} directly to wait for a single source to become truthy,
 * or pass a predicate function to track arbitrary reactive reads via {@link watch}.
 * If a {@link Readable} source is disposed before resolving, its subscription is released
 * while the promise stays pending until `signal` aborts.
 *
 * @example
 * ```ts
 * const user = writable<User | null>(null);
 * const loaded = await until(user);
 *
 * const controller = new AbortController();
 * await until(() => count.value >= 3, { signal: controller.signal });
 * ```
 *
 * @category Effects & Scheduling
 */
export function until<T>(
  source: Readable<T>,
  options?: UntilOptions,
): Promise<Exclude<T, false | 0 | 0n | "" | null | undefined>>;
/**
 * Waits until `predicate()` returns a truthy value and resolves with that value.
 * Tracks reactive reads inside `predicate` via {@link watch}.
 *
 * @category Effects & Scheduling
 */
export function until<T>(
  predicate: () => T,
  options?: UntilOptions,
): Promise<Exclude<T, false | 0 | 0n | "" | null | undefined>>;
/**
 * Waits until a {@link Readable} or predicate produces a truthy value and resolves with that value.
 *
 * @category Effects & Scheduling
 */
export function until<T extends Readable | (() => any)>(
  source: T,
  options?: UntilOptions,
): Promise<
  Exclude<T extends Readable<infer V> ? V : T extends () => infer V ? V : never, false | 0 | 0n | "" | null | undefined>
>;
export function until<T>(
  source: Readable<T> | (() => T),
  options?: UntilOptions,
): Promise<Exclude<T, false | 0 | 0n | "" | null | undefined>> {
  return new Promise((resolve, reject) => {
    if (__DEV__) {
      checkDevMutation("effect registration");
    }
    const signal = options?.signal;
    if (signal?.aborted) {
      return reject(signal.reason);
    }

    let stop: Cleanup | undefined;
    const onAbort = () => {
      stop?.();
      reject(signal!.reason);
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    try {
      function check(this: EffectContext, value?: T) {
        try {
          if (isFn(source)) value = source();
          if (!value) return;
          resolve(value as Exclude<T, false | 0 | 0n | "" | null | undefined>);
        } catch (error) {
          reject(error);
        }
        signal?.removeEventListener("abort", onAbort);
        this.dispose();
      }
      stop = isFn(source) ? watch(check, options) : source.subscribe(check, { sync: options?.sync });
    } catch (error) {
      // Registration can fail while flushing writes from the initial check.
      signal?.removeEventListener("abort", onAbort);
      throw error;
    }

    if (signal?.aborted) {
      stop();
    }
  });
}
