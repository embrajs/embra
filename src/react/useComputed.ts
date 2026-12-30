import { computed, type Readable, type ReadableOptions } from "embra";
import { type DependencyList, useMemo } from "react";
import { useCallbackRef } from "./utils";

/**
 * Returns a lazy {@link Readable} that tracks the signals and collection keys read by `compute`.
 * Uses the latest committed callback on each recomputation without recreating the signal while
 * `name` and `equal` stay the same.
 *
 * Use {@link useDerived} for fixed sources, pass `deps` when React inputs should recreate the node,
 * or use {@link useComputedValue} to render a value directly in this component.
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
 * Returns a lazy {@link Readable} that tracks the signals and collection keys read by `compute`.
 * Uses the latest committed callback on each recomputation.
 *
 * List React dependencies in a fixed-length `deps` array as you would with `useEffect`, including
 * signals and collections passed as props. Embra automatically tracks their value changes.
 * Omit stable locals such as {@link useWritable} and module stores.
 *
 * A change to any dependency, `name`, or `equal` creates a new signal.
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
  depsOrOptions?: DependencyList | ReadableOptions<T>,
  options?: ReadableOptions<T>,
): Readable<T> {
  const hasDeps = Array.isArray(depsOrOptions);
  const opts = hasDeps ? options : (depsOrOptions as ReadableOptions<T> | undefined);
  const name = opts?.name;
  const equal = opts?.equal;

  const deps = hasDeps ? [name, equal, ...depsOrOptions] : [name, equal];
  const computeRef = useCallbackRef(compute, deps);

  return useMemo(() => computed(() => computeRef.current(), { name, equal }), deps);
}
