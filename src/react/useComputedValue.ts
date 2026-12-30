import { computed } from "embra";
import { type DependencyList, useMemo } from "react";
import type { UseComputedValueOptions } from "./types";
import { useValue } from "./useValue";

/**
 * Returns `compute()` and subscribes the component to the signals and collection keys
 * it reads (`sync: true` by default).
 *
 * List changing React inputs in a fixed-length `deps` array, including signals and
 * collections passed as props. Pass `[]` for stable local signals and module stores.
 * React compares entries with `Object.is` and applies changes during render.
 *
 * @example
 * ```ts
 * import type { ReadonlyReactiveMap } from "embra";
 * import { useComputedValue } from "embra/react";
 *
 * function useStock(stock: ReadonlyReactiveMap<string, number>, sku: string) {
 *   return useComputedValue(() => stock.get(sku) ?? 0, [stock, sku]);
 * }
 * ```
 *
 * @category React
 */
export function useComputedValue<T>(compute: () => T, deps: DependencyList, options?: UseComputedValueOptions<T>): T {
  const node = useMemo(() => computed(compute, options), [options?.name, options?.equal, ...deps]);
  return useValue(node, options);
}
