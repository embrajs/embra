import {
  arrayShallowEqual,
  derived,
  isReadable,
  type Readable,
  type ReadableOptions,
  type ReadableValue,
  writable,
} from "embra";
import { useMemo } from "react";
import type { UnwrapReadable } from "./types";
import { useIsomorphicLayoutEffect } from "./utils";

/**
 * Returns a lazy {@link Readable} derived from `source` using the latest committed callback.
 * Changing `source`, `name`, or `equal` creates a new signal.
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
 * Derives a signal from an optional source. `compute` receives `null` or `undefined` as supplied.
 *
 * @category React
 */
export function useDerived<T extends Readable | null | undefined, R>(
  source: T,
  compute: (value: ReadableValue<T>) => R,
  options?: ReadableOptions<R>,
): Readable<R>;
/**
 * Returns a lazy {@link Readable} from a fixed-length list of signals and plain values.
 * List changing props alongside signals. `compute` receives their values in order.
 *
 * Plain inputs are compared with `Object.is`. Changes update the same signal together
 * in a layout effect. Replacing a signal, switching between a signal and a plain input,
 * or changing `name` or `equal` creates a new signal.
 *
 * Use {@link useDerivedValue} to render the result in this component.
 *
 * @example
 * ```ts
 * import type { Readable } from "embra";
 * import { useDerived } from "embra/react";
 *
 * function useTotal(quantity$: Readable<number>, price: number) {
 *   return useDerived([quantity$, price], (quantity, unitPrice) => quantity * unitPrice);
 * }
 * ```
 *
 * @category React
 */
export function useDerived<const T extends readonly unknown[], R>(
  sources: T,
  compute: (...values: { [K in keyof T]: UnwrapReadable<T[K]> }) => R,
  options?: ReadableOptions<R>,
): Readable<R>;
export function useDerived<R>(
  sources: Readable | null | undefined | readonly unknown[],
  compute: (...values: any[]) => R,
  options?: ReadableOptions<R>,
): Readable<R> {
  const tuple = Array.isArray(sources);
  const keys: unknown[] = tuple ? sources.map(signalKey) : [sources];
  keys.push(options?.name, options?.equal);

  const binding = useMemo(() => {
    const signals = tuple ? sources.filter(isReadable) : [sources as Readable | null | undefined];
    const inputs$ = tuple && signals.length < sources.length ? writable(sources, { equal: arrayShallowEqual }) : null;
    if (inputs$) signals.push(inputs$);

    const state = { compute_: compute, source_: inputs$, value_: null as any };
    state.value_ = derived(
      signals,
      (...values: any[]): R => {
        if (inputs$) {
          const inputs = values.pop();
          // Work backwards to preserve signal values until they reach their argument positions.
          for (let i = inputs.length - 1, j = values.length; i >= 0; i--) {
            values[i] = keys[i] ? values[--j] : inputs[i];
          }
        }
        return state.compute_(...values);
      },
      options,
    );
    return state;
  }, keys);

  useIsomorphicLayoutEffect(() => {
    binding.compute_ = compute;
    if (tuple) binding.source_?.set(sources);
  });

  return binding.value_;
}

function signalKey(input: unknown) {
  return isReadable(input) ? input : false;
}
