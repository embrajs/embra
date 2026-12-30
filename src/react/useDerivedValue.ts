import { derived, type Readable, type ReadableValue, type ReadableValues } from "embra";
import { useMemo } from "react";
import type { UseDerivedValueOptions } from "./types";
import { useValue } from "./useValue";

/**
 * Derives a value from `source` and subscribes the component to updates (`sync: true` by default).
 * Inline callbacks always see the current render's props.
 *
 * @example
 * ```tsx
 * import type { Readable } from "embra";
 * import { useDerivedValue } from "embra/react";
 *
 * function Total({ quantity$, price }: { quantity$: Readable<number>; price: number }) {
 *   const total = useDerivedValue(quantity$, (quantity) => quantity * price);
 *   return <output>{total}</output>;
 * }
 * ```
 *
 * @category React
 */
export function useDerivedValue<T, R>(
  source: Readable<T>,
  compute: (value: T) => R,
  options?: UseDerivedValueOptions<R>,
): R;
/**
 * Derives a value from an optional source (`sync: true` by default).
 * Passes `null` or `undefined` through to `compute` without subscribing.
 *
 * @category React
 */
export function useDerivedValue<T extends Readable | null | undefined, R>(
  source: T,
  compute: (value: ReadableValue<T>) => R,
  options?: UseDerivedValueOptions<R>,
): R;
/**
 * Derives a value from a fixed-length list of signals and subscribes the component to updates
 * (`sync: true` by default). React compares `sources` by position, as with `useEffect` dependencies.
 * Passes `null` and `undefined` entries through to `compute` without subscribing.
 *
 * @category React
 */
export function useDerivedValue<const T extends readonly (Readable | null | undefined)[], R>(
  sources: T,
  compute: (...values: ReadableValues<T>) => R,
  options?: UseDerivedValueOptions<R>,
): R;
export function useDerivedValue<R>(
  sources: Readable | null | undefined | readonly (Readable | null | undefined)[],
  compute: (...values: any[]) => R,
  options?: UseDerivedValueOptions<R>,
): R {
  const name = options?.name;
  const equal = options?.equal;
  const sync = options?.sync ?? true;

  const node = useMemo(
    () => derived(sources as any, compute, { name, equal }),
    Array.isArray(sources) ? [compute, name, equal, ...sources] : [compute, name, equal, sources],
  );
  return useValue(node, { sync });
}
