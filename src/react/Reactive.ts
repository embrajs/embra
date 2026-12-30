import { computed } from "embra";
import { type ReactNode, useMemo } from "react";
import type { ReactiveProps } from "./types";
import { useValue } from "./useValue";

/**
 * Subscribes a region of JSX to a {@link index.Readable | Readable} or the signals read by a
 * render function. Signal updates re-render just this region (`sync: true` by default).
 *
 * @category React
 */
export function Reactive({ children, sync, equal, name }: ReactiveProps): ReactNode {
  const isFn = typeof children === "function";
  const node = useMemo(() => (isFn ? computed(children, { name, equal }) : children), [isFn, children, name, equal]);
  return useValue(node, { sync });
}
