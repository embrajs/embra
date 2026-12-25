/** @internal */
export function isFn(v: unknown): v is (...args: any[]) => any {
  return typeof v === "function";
}

/** @internal */
export function isObject(v: unknown): v is Record<PropertyKey, any> {
  return typeof v === "object" && v !== null;
}

/** @internal */
export function notSameValueZero(a: unknown, b: unknown): boolean {
  return a !== b && (a === a || b === b);
}

/**
 * Shallowly compares two arrays element-by-element using `Object.is`.
 * Useful as an {@link ReadableOptions.equal | equal} comparator for array-valued nodes.
 *
 * @category Utilities
 */
export function arrayShallowEqual(previous: unknown, next: unknown): boolean {
  if (Object.is(previous, next)) {
    return true;
  }
  if (!Array.isArray(previous) || !Array.isArray(next)) {
    return false;
  }
  const length = previous.length;
  if (length !== next.length) {
    return false;
  }
  for (let i = 0; i < length; i++) {
    if (!Object.is(previous[i], next[i])) {
      return false;
    }
  }
  return true;
}
