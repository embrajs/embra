declare global {
  interface EmbraTypeSymbols {
    readonly CONTRACT: unique symbol;
    readonly DYNAMIC_ROOT: unique symbol;
  }
}

export const CONTRACT_VERSION = "v1";
export type CONTRACT_VERSION = typeof CONTRACT_VERSION;

/**
 * Shared contract symbol used both as the brand key on {@link Readable} prototypes
 * and as the single root key on `globalThis` (`globalThis[CONTRACT_SYMBOL][CONTRACT_VERSION]`).
 */
export const CONTRACT_SYMBOL: EmbraTypeSymbols["CONTRACT"] = /* @__PURE__ */ Symbol.for(
  "embra",
) as EmbraTypeSymbols["CONTRACT"];

/**
 * Shared protocol symbol stamped on detachable cleanup callbacks for zero-closure
 * reverse scope detachment (`false | DetachListener | true`).
 * @internal
 */
export const DETACH_SYMBOL: unique symbol = /* @__PURE__ */ Symbol.for("embra/detach") as never;

/**
 * Single versioned shared state bucket stored at `globalThis[CONTRACT_SYMBOL][CONTRACT_VERSION]`.
 * @internal
 */
export interface EmbraGlobalBucket {
  runtime_?: unknown;
  __dev_scope?: unknown;
  __dev_dom?: unknown;
  __dev_devtools?: unknown;
}

interface EmbraGlobalRoot {
  [CONTRACT_SYMBOL]?: Record<string, EmbraGlobalBucket | undefined>;
}

/** @internal */
export function getGlobalBucket(): EmbraGlobalBucket {
  return (((globalThis as EmbraGlobalRoot)[CONTRACT_SYMBOL] ??= {})[CONTRACT_VERSION] ??= {});
}
