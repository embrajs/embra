import { arrayShallowEqual, computed, type Readable, type ReadableOptions, writable } from "embra";
import { type DependencyList, useMemo } from "react";
import { useIsomorphicLayoutEffect } from "./utils";

const EMPTY_DEPS: DependencyList = [];

/**
 * Returns a lazy {@link Readable} that tracks the signals and collection keys read by `compute`.
 * Each recomputation uses the latest committed callback. Pass `deps` to trigger updates from
 * React inputs, or use {@link useComputedValue} to render the result in this component.
 *
 * @example
 * ```ts
 * import { useComputed, useWritable } from "embra/react";
 *
 * function usePreview() {
 *   const text$ = useWritable("");
 *   const visible$ = useWritable(false);
 *   const preview$ = useComputed(() => (visible$.get() ? text$.get() : ""));
 *   return { text$, visible$, preview$ };
 * }
 * ```
 *
 * @category React
 */
export function useComputed<T>(compute: () => T, options?: ReadableOptions<T>): Readable<T>;
/**
 * Returns a lazy {@link Readable} that tracks signal reads and React inputs.
 * List changing props and state in a fixed-length `deps` array, including any signal
 * or collection instances supplied by the parent.
 *
 * Entries are compared with `Object.is`. Changes update the same signal in a layout effect
 * using the latest committed callback. Changing `name` or `equal` creates a new signal.
 *
 * @example
 * ```ts
 * import type { ReadonlyReactiveMap } from "embra";
 * import { useComputed } from "embra/react";
 *
 * function useStockSignal(stock: ReadonlyReactiveMap<string, number>, sku: string) {
 *   return useComputed(() => stock.get(sku) ?? 0, [stock, sku]);
 * }
 * ```
 *
 * @category React
 */
export function useComputed<T>(compute: () => T, deps: DependencyList, options?: ReadableOptions<T>): Readable<T>;
export function useComputed<T>(
  compute: () => T,
  deps?: DependencyList | ReadableOptions<T>,
  options?: ReadableOptions<T>,
): Readable<T> {
  if (!Array.isArray(deps)) {
    options = deps as ReadableOptions<T> | undefined;
    deps = EMPTY_DEPS;
  }

  const binding = useMemo(() => {
    const inputs$ = deps.length ? writable(deps, { equal: arrayShallowEqual }) : null;
    const state = { compute_: compute, source_: inputs$, value_: null as any };
    state.value_ = computed((): T => {
      inputs$?.get();
      return state.compute_();
    }, options);
    return state;
  }, [options?.name, options?.equal, !!deps.length]);

  useIsomorphicLayoutEffect(() => {
    binding.compute_ = compute;
    binding.source_?.set(deps);
  });

  return binding.value_;
}
