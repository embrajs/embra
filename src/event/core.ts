import { DETACH_SYMBOL } from "../base/global";
import { DETACHED_DISPOSER, type DetachHost, detach, detachable } from "../disposable/detach";
import type { Disposer } from "../disposable/types";
import { throwErrors } from "../disposable/utils";
import type { EventListenOptions } from "./types";

/**
 * Occupancy hook invoked on listener state transitions:
 * `0` = became empty (`1 -> 0` or `clear()`), `1` = became occupied (`0 -> 1`), `2` = permanently disposed.
 * @internal
 */
export type OccupancyHook = (state: 0 | 1 | 2, key?: PropertyKey) => void;

/**
 * Intrusive doubly-linked list node shared by single-channel and multi-channel events.
 * On the head node, `subPrev_` points to the tail node.
 * @internal
 */
export interface Sub {
  subPrev_: Sub | null;
  subNext_: Sub | null;
  callback_: ((data: any) => void) | null;
  /** Monotonic registration stamp; bit 0 encodes `{ once: true }` (even = persistent, odd = once). */
  readonly gen_: number;
  cleanup_: Disposer;
  source_: unknown;
}

/**
 * Shared head-list and hook state on `EventChannelImpl`, `EmitterImpl`, and `EmitterSlot`.
 * @internal
 */
export interface EventHostState {
  subHead_: Sub | null;
  hook_: OccupancyHook | null;
}

/** @internal */
interface BoundStop extends Disposer {
  source_: Sub | null;
}

/** Monotonic odd generation counter shared across channels for strict re-entrant emit snapshots. @internal */
export let eventGen = 1;

// Shared synchronous dispatch depth and deferred-GC stack (only populated while `dispatchSubs` is on the call stack).
let dispatchDepth = 0;
let deadHead: Sub | null = null;

/** @internal */
export function isEventDisposed(host: object): boolean {
  return (host as DetachHost)[DETACH_SYMBOL] === true;
}

/** @internal */
export function throwEventDisposed(label: string, disposedAt: Error | undefined): never {
  if (disposedAt) {
    console.error(`${label} disposed at:`, disposedAt);
  }
  throw new Error("disposed");
}

/** @internal */
export function createBoundSub(host: EventHostState, callback: (data: any) => void, once: boolean | undefined): Sub {
  const stop = detachable(function stop() {
    if (detach(stop)) {
      const sub = (stop as BoundStop).source_!;
      const owner = sub.source_ as EventHostState;
      if (!(owner.subHead_ = unlinkSub(owner.subHead_!, sub))) {
        owner.hook_?.(0);
      }
    }
  }) as BoundStop;
  const gen = (eventGen += 2);
  const sub: Sub = {
    subPrev_: null,
    subNext_: null,
    callback_: callback,
    gen_: once ? gen : gen - 1,
    cleanup_: stop,
    source_: host,
  };
  sub.subPrev_ = sub;
  stop.source_ = sub;
  return sub;
}

/** @internal */
export function activateHook(host: EventHostState, sub: Sub): void {
  try {
    host.hook_!(1);
  } catch (err) {
    const errors: unknown[] = [err];
    if (sub.source_) {
      const emptied = !(host.subHead_ = unlinkSub(host.subHead_!, sub));
      detach(sub.cleanup_);
      if (emptied && host.hook_) {
        try {
          host.hook_(0);
        } catch (teardownErr) {
          errors.push(teardownErr);
        }
      }
    }
    throwErrors(errors);
  }
}

/** @internal */
export function appendSubNode(head: Sub, sub: Sub): void {
  const tail = head.subPrev_!;
  tail.subNext_ = head.subPrev_ = sub;
  sub.subPrev_ = tail;
}

/** @internal */
export function killSub(sub: Sub): void {
  sub.callback_ = sub.source_ = (sub.cleanup_ as BoundStop).source_ = null;
  if (dispatchDepth) {
    sub.subPrev_ = deadHead;
    deadHead = sub;
  } else {
    sub.subPrev_ = sub.subNext_ = null;
  }
}

/**
 * Unlink `sub` from the list rooted at `head` and kill `sub`.
 * Returns the new head (`null` when the list became empty).
 * @internal
 */
export function unlinkSub(head: Sub, sub: Sub): Sub | null {
  let nextHead: Sub | null = null;
  const next = sub.subNext_;
  if (head === sub) {
    if (next) {
      next.subPrev_ = sub.subPrev_;
      nextHead = next;
    }
  } else {
    const prev = sub.subPrev_!;
    prev.subNext_ = next;
    (next || head).subPrev_ = prev;
    nextHead = head;
  }
  killSub(sub);
  return nextHead;
}

/** @internal */
export function addSubToHost(
  host: EventHostState,
  listener: (data: any) => void,
  options: EventListenOptions | undefined,
  hasHook: unknown,
): Disposer {
  const sub = createBoundSub(host, listener, options?.once);
  const head = host.subHead_;
  if (head) {
    appendSubNode(head, sub);
  } else {
    host.subHead_ = sub;
    if (hasHook) {
      activateHook(host, sub);
    }
  }
  return sub.cleanup_;
}

/** @internal */
export function addHeadSub(
  host: EventHostState,
  listener: (data: any) => void,
  options?: EventListenOptions,
): Disposer {
  return isEventDisposed(host) ? DETACHED_DISPOSER : addSubToHost(host, listener, options, host.hook_);
}

/**
 * Kill and scope-detach every node in the list rooted at `head`.
 * @internal
 */
export function dropSubs(head: Sub | null): void {
  for (let cur: Sub | null = head; cur; ) {
    const next: Sub | null = cur.subNext_;
    killSub(cur);
    detach(cur.cleanup_);
    cur = next;
  }
}

/**
 * Dispatch `data` to every node in `head` with `gen_ <= maxV`.
 * Isolates per-listener and deferred `once` teardown exceptions into `errors`.
 * @internal
 */
export function dispatchSubs(
  head: Sub,
  maxV: number,
  data: unknown,
  host: EventHostState,
  errors?: unknown[],
): unknown[] | undefined {
  dispatchDepth++;
  for (let cur: Sub | null = head; cur; cur = cur.subNext_) {
    const gen = cur.gen_;
    if (gen > maxV) {
      break;
    }
    const fn = cur.callback_;
    if (fn) {
      let emptied = false;
      if (gen & 1) {
        emptied = !(host.subHead_ = unlinkSub(host.subHead_!, cur));
        detach(cur.cleanup_);
      }
      try {
        fn(data);
      } catch (err) {
        (errors ??= []).push(err);
      }
      if (emptied && !host.subHead_ && host.hook_) {
        try {
          host.hook_(0);
        } catch (err) {
          (errors ??= []).push(err);
        }
      }
    }
  }
  if (!--dispatchDepth && deadHead) {
    let cur: Sub | null = deadHead;
    deadHead = null;
    while (cur) {
      const next: Sub | null = cur.subPrev_;
      cur.subPrev_ = cur.subNext_ = null;
      cur = next;
    }
  }
  return errors;
}
