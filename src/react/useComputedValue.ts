import { computed } from "embra";
import { useMemo } from "react";
import type { UseComputedValueOptions } from "./types";
import { useValue } from "./useValue";

/**
 * Evaluates `compute` in a dynamic {@link computed} node and subscribes the component to updates
 * (`sync: true` by default). Tracks any signals or collection keys read by `compute`; inline
 * callbacks always see the current render's props. Use {@link useDerivedValue} for fixed sources.
 *
 * @example
 * ```ts
 * import type { ReadonlyReactiveMap } from "embra";
 * import { useComputedValue } from "embra/react";
 *
 * function useStock(stock: ReadonlyReactiveMap<string, number>, sku: string) {
 *   return useComputedValue(() => stock.get(sku) ?? 0);
 * }
 * ```
 *
 * @category React
 */
export function useComputedValue<T>(compute: () => T, options?: UseComputedValueOptions<T>): T {
  const name = options?.name;
  const equal = options?.equal;
  const sync = options?.sync ?? true;

  const node = useMemo(() => computed(compute, { name, equal }), [compute, name, equal]);
  return useValue(node, { sync });
}
