import { derived, isReadable, type Readable, type ReadableValue } from "embra";
import { useMemo } from "react";
import type { UnwrapReadable, UseDerivedValueOptions } from "./types";
import { useValue } from "./useValue";

/**
 * Returns a value derived from `source` and subscribes the component to updates
 * (`sync: true` by default). To include changing props, pass them in the source list.
 *
 * @category React
 */
export function useDerivedValue<T, R>(
  source: Readable<T>,
  compute: (value: T) => R,
  options?: UseDerivedValueOptions<R>,
): R;
/**
 * Derives a value from an optional source. `compute` receives `null` or `undefined` as supplied.
 *
 * @category React
 */
export function useDerivedValue<T extends Readable | null | undefined, R>(
  source: T,
  compute: (value: ReadableValue<T>) => R,
  options?: UseDerivedValueOptions<R>,
): R;
/**
 * Returns a value derived from a fixed-length list of signals and plain values.
 * The component subscribes to the listed signals (`sync: true` by default).
 * List changing props alongside signals. React compares entries with `Object.is`
 * and applies changes during render. `compute` receives all values in order.
 *
 * @example
 * ```tsx
 * import type { Readable } from "embra";
 * import { useDerivedValue } from "embra/react";
 *
 * function Total({ quantity$, price }: { quantity$: Readable<number>; price: number }) {
 *   const total = useDerivedValue([quantity$, price], (quantity, unitPrice) => quantity * unitPrice);
 *   return <output>{total}</output>;
 * }
 * ```
 *
 * @category React
 */
export function useDerivedValue<const T extends readonly unknown[], R>(
  sources: T,
  compute: (...values: { [K in keyof T]: UnwrapReadable<T[K]> }) => R,
  options?: UseDerivedValueOptions<R>,
): R;
export function useDerivedValue<R>(
  sources: Readable | null | undefined | readonly unknown[],
  compute: (...values: any[]) => R,
  options?: UseDerivedValueOptions<R>,
): R {
  const deps: unknown[] = [options?.name, options?.equal];
  if (Array.isArray(sources)) deps.push(...sources);
  else deps.push(sources);

  const node = useMemo(() => {
    if (!Array.isArray(sources) || sources.every(isReadable)) {
      return derived(sources as any, compute, options);
    }

    // Null placeholders preserve the argument order for plain inputs.
    const signals = sources.map((input) => (isReadable(input) ? input : null));
    return derived(
      signals,
      (...values) => {
        for (let i = 0; i < values.length; i++) {
          if (signals[i] === null) values[i] = sources[i];
        }
        return compute(...values);
      },
      options,
    );
  }, deps);
  return useValue(node, options);
}
