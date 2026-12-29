import { isFn, isObject } from "../base/utils";
import { formatNodeLabel } from "./inspect";
import { type SpyCause, type SpyEvent, type SpyFilter, spy, warnDevOnly } from "./spy";

/**
 * Options for {@link record}.
 *
 * @category Debug
 */
export interface RecordOptions {
  /** Filter recorded events by node name, target reference, or predicate. */
  readonly filter?: SpyFilter;
  /** Include millisecond timings in the formatted text timeline. Defaults to `false` for deterministic output. */
  readonly timing?: boolean;
}

/**
 * Aggregated event counts from a {@link record} session.
 *
 * @category Debug
 */
export interface RecordStats {
  readonly sets: number;
  readonly unchangedSets: number;
  readonly computes: number;
  readonly unchangedComputes: number;
  readonly effects: number;
  readonly subscribes: number;
  readonly disposes: number;
  readonly errors: number;
}

/**
 * Result returned by {@link record}.
 *
 * @category Debug
 */
export interface RecordResult<T> {
  readonly result: T | undefined;
  readonly error?: unknown;
  readonly events: readonly SpyEvent[];
  readonly stats: RecordStats;
  readonly text: string;
}

function formatRecordValue(value: unknown): string {
  if (typeof value === "string") {
    return JSON.stringify(value);
  }
  if (isFn(value)) {
    return `[Function${value.name ? `: ${value.name}` : ""}]`;
  }
  if (isObject(value)) {
    if (Array.isArray(value)) {
      return `Array(${value.length})`;
    }
    if (value instanceof Map) {
      return `Map(${value.size})`;
    }
    if (value instanceof Set) {
      return `Set(${value.size})`;
    }
    try {
      return JSON.stringify(value);
    } catch {
      return value.constructor?.name || "Object";
    }
  }
  return String(value);
}

function formatCauseSuffix(cause: SpyCause | undefined): string {
  if (cause === undefined) {
    return "";
  }
  return ` <- triggered by ${formatNodeLabel(cause.source)}: ${formatRecordValue(cause.prevValue)} -> ${formatRecordValue(cause.nextValue)}`;
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatEventLine(event: SpyEvent, includeTiming: boolean, state: { depth: number }): string | null {
  const pad = () => "  ".repeat(state.depth);
  switch (event.type) {
    case "batch-start": {
      const line = `${pad()}batch {`;
      state.depth++;
      return line;
    }
    case "batch-end":
      state.depth = Math.max(0, state.depth - 1);
      return event.error !== undefined ? `${pad()}} [error: ${formatError(event.error)}]` : `${pad()}}`;
    case "flush-start": {
      const line = `${pad()}flush(${event.async ? "async" : "sync"}) {`;
      state.depth++;
      return line;
    }
    case "flush-end":
      state.depth = Math.max(0, state.depth - 1);
      return event.error !== undefined ? `${pad()}} [error: ${formatError(event.error)}]` : `${pad()}}`;
    case "set":
      return `${pad()}set ${formatNodeLabel(event.node)}: ${formatRecordValue(event.prevValue)} -> ${formatRecordValue(event.nextValue)}${event.changed ? "" : " (unchanged)"}`;
    case "compute-start":
      state.depth++;
      return null;
    case "compute-end": {
      state.depth = Math.max(0, state.depth - 1);
      const time = includeTiming ? ` (${event.duration.toFixed(2)}ms)` : "";
      const cause = formatCauseSuffix(event.cause);
      if (event.error !== undefined) {
        return `${pad()}compute ${formatNodeLabel(event.node)} threw: ${formatError(event.error)}${time}${cause}`;
      }
      if (event.changed) {
        return `${pad()}compute ${formatNodeLabel(event.node)}: ${formatRecordValue(event.prevValue)} -> ${formatRecordValue(event.nextValue)}${time}${cause}`;
      }
      return `${pad()}compute ${formatNodeLabel(event.node)}: ${formatRecordValue(event.nextValue)} (unchanged)${time}${cause}`;
    }
    case "effect-start":
      state.depth++;
      return null;
    case "effect-end": {
      state.depth = Math.max(0, state.depth - 1);
      const time = includeTiming ? ` (${event.duration.toFixed(2)}ms)` : "";
      const cause = formatCauseSuffix(event.cause);
      if (event.error !== undefined) {
        return `${pad()}effect ${formatNodeLabel(event.node)} threw: ${formatError(event.error)}${time}${cause}`;
      }
      return `${pad()}effect ${formatNodeLabel(event.node)}${time}${cause}`;
    }
    case "subscribe":
      return `${pad()}subscribe(${event.sync ? "sync" : "async"}) ${formatNodeLabel(event.node)} -> ${formatRecordValue(event.value)} (${event.count} listeners)${formatCauseSuffix(event.cause)}`;
    case "dispose":
      return `${pad()}dispose ${formatNodeLabel(event.node)}`;
  }
}

/**
 * Records all reactivity events during the execution of `fn` that always throws,
 * capturing the thrown error in {@link RecordResult.error}.
 *
 * @category Debug
 */
export function record(fn: () => never, options?: RecordOptions): RecordResult<never>;
/**
 * Records all reactivity events during the execution of an async function `fn`
 * and resolves with the result, captured events, summary statistics, and a plain-text indented timeline.
 *
 * @category Debug
 */
export function record<T>(fn: () => PromiseLike<T>, options?: RecordOptions): Promise<RecordResult<Awaited<T>>>;
/**
 * Records all reactivity events during the execution of `fn` (sync or async)
 * and returns the result, captured events, summary statistics, and a plain-text indented timeline.
 *
 * @category Debug
 */
export function record<T>(
  fn: () => T,
  options?: RecordOptions,
): [T] extends [never]
  ? RecordResult<never>
  : 0 extends 1 & T
    ? RecordResult<any>
    : T extends PromiseLike<any>
      ? Promise<RecordResult<Awaited<T>>>
      : RecordResult<T>;
export function record<T>(
  fn: () => T,
  options?: RecordOptions,
): RecordResult<Awaited<T>> | Promise<RecordResult<Awaited<T>>> {
  const events: SpyEvent[] = [];
  const stats = {
    sets: 0,
    unchangedSets: 0,
    computes: 0,
    unchangedComputes: 0,
    effects: 0,
    subscribes: 0,
    disposes: 0,
    errors: 0,
  };

  let lines: string[] | undefined;
  let stop: (() => void) | undefined;

  if (__DEV__) {
    lines = [];
    const lineState = { depth: 0 };
    const includeTiming = options?.timing ?? false;
    stop = spy(
      (event) => {
        events.push(event);
        const line = formatEventLine(event, includeTiming, lineState);
        if (line !== null) {
          lines!.push(line);
        }
        switch (event.type) {
          case "set":
            if (event.changed) {
              stats.sets++;
            } else {
              stats.unchangedSets++;
            }
            break;
          case "compute-end":
            if (event.error !== undefined) {
              stats.errors++;
            } else if (event.changed) {
              stats.computes++;
            } else {
              stats.unchangedComputes++;
            }
            break;
          case "effect-end":
            if (event.error !== undefined) {
              stats.errors++;
            } else {
              stats.effects++;
            }
            break;
          case "subscribe":
            stats.subscribes++;
            break;
          case "dispose":
            stats.disposes++;
            break;
          case "batch-end":
          case "flush-end":
            if (event.error !== undefined) {
              stats.errors++;
            }
            break;
        }
      },
      { filter: options?.filter },
    );
  } else {
    warnDevOnly();
  }

  const finalize = (result: Awaited<T> | undefined, hasError: boolean, error: unknown): RecordResult<Awaited<T>> => {
    if (__DEV__) {
      stop!();
    }
    return {
      result,
      ...(hasError ? { error } : {}),
      events,
      stats,
      text: __DEV__ ? lines!.join("\n") : "",
    };
  };

  try {
    const res = fn();
    const then = isObject(res) || isFn(res) ? (res as { then?: unknown }).then : undefined;
    if (isFn(then)) {
      return new Promise<Awaited<T>>((resolve, reject) => {
        then.call(res, resolve, reject);
      }).then(
        (resolved) => finalize(resolved, false, undefined),
        (err) => finalize(undefined, true, err),
      );
    }
    return finalize(res as Awaited<T>, false, undefined);
  } catch (err) {
    return finalize(undefined, true, err);
  }
}
