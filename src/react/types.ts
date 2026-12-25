import type { EqualityConfig, Readable, ReadableOptions } from "embra";
import type { ReactNode } from "react";

/**
 * Unwraps the value type if `T` is a {@link Readable}, otherwise returns `T` as-is.
 *
 * @category React
 */
export type UnwrapReadable<T> = T extends Readable<infer V> ? V : T;

/**
 * Options for {@link useValue}.
 *
 * @category React
 */
export interface UseValueOptions {
  /**
   * Deliver updates synchronously after the current batch instead of in a microtask.
   * Defaults to `true`.
   */
  sync?: boolean;
}

/**
 * Options for {@link useComputedValue}.
 *
 * @category React
 */
export interface UseComputedValueOptions<T> extends ReadableOptions<T>, UseValueOptions {}

/**
 * Options for {@link useDerivedValue}.
 *
 * @category React
 */
export interface UseDerivedValueOptions<T> extends ReadableOptions<T>, UseValueOptions {}

/**
 * Props for {@link Reactive}.
 *
 * @category React
 */
export interface ReactiveProps {
  /** Render function tracked reactively, or a {@link Readable} of `ReactNode`. */
  children: (() => ReactNode) | Readable<ReactNode>;
  /**
   * Deliver updates synchronously after the current batch instead of in a microtask.
   * Defaults to `true`.
   */
  sync?: boolean;
  /** Equality configuration for change detection. Defaults to `SameValueZero`. */
  equal?: EqualityConfig<ReactNode>;
  /** Optional debug label for the internal computed node. */
  name?: string;
}
