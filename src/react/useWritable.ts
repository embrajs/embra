import { type Writable, type WritableOptions, writable } from "embra";
import { useState } from "react";

/**
 * Creates a component-local {@link Writable}. The first render sets its initial value
 * and options. Later renders return the same signal.
 *
 * @category React
 */
export function useWritable<T>(initialValue: T, options?: WritableOptions<T>): Writable<T> {
  const [node] = useState(() => writable(initialValue, options));
  return node;
}
