import { derived, type Readable, type ReadableOptions, type ReadableValue, type ReadableValues } from "embra";
import { useMemo } from "react";
import { useCallbackRef } from "./utils";

/**
 * Returns a lazy {@link Readable} derived from `source` with a pure calculation.
 * Uses the latest committed callback on each recomputation without recreating the signal while
 * `source`, `name`, and `equal` stay the same.
 *
 * Use {@link useDerivedValue} when React props should update the rendered value directly.
 *
 * @example
 * ```ts
 * import type { Readable } from "embra";
 * import { useDerived } from "embra/react";
 *
 * function useLength(text$: Readable<string>) {
 *   return useDerived(text$, (text) => text.length);
 * }
 * ```
 *
 * @category React
 */
export function useDerived<T, R>(
  source: Readable<T>,
  compute: (value: T) => R,
  options?: ReadableOptions<R>,
): Readable<R>;
/**
 * Returns a lazy {@link Readable} from an optional source.
 * Passes `null` or `undefined` through to `compute` without subscribing.
 *
 * @category React
 */
export function useDerived<T extends Readable | null | undefined, R>(
  source: T,
  compute: (value: ReadableValue<T>) => R,
  options?: ReadableOptions<R>,
): Readable<R>;
/**
 * Returns a lazy {@link Readable} derived from a fixed-length list of signals.
 * React compares `sources` by position, as with `useEffect` dependencies.
 * Passes `null` and `undefined` entries through to `compute` without subscribing.
 *
 * @example
 * ```ts
 * import type { Readable } from "embra";
 * import { useDerived } from "embra/react";
 *
 * function useTotal(quantity$: Readable<number>, price$: Readable<number>) {
 *   return useDerived([quantity$, price$], (quantity, price) => quantity * price);
 * }
 * ```
 *
 * @category React
 */
export function useDerived<const T extends readonly (Readable | null | undefined)[], R>(
  sources: T,
  compute: (...values: ReadableValues<T>) => R,
  options?: ReadableOptions<R>,
): Readable<R>;
export function useDerived<R>(
  sources: Readable | null | undefined | readonly (Readable | null | undefined)[],
  compute: (...values: any[]) => R,
  options?: ReadableOptions<R>,
): Readable<R> {
  const name = options?.name;
  const equal = options?.equal;

  const deps = Array.isArray(sources) ? [name, equal, ...sources] : [name, equal, sources];
  const computeRef = useCallbackRef(compute, deps);

  return useMemo(
    () => derived(sources as any, (...values: any[]) => computeRef.current(...values), { name, equal }),
    deps,
  );
}
