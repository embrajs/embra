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
  readonly gen_: number;
  cleanup_: Disposer;
  readonly flags_: boolean | undefined;
  source_: unknown;
}

/**
 * Shared head-list and hook state on `EventChannelImpl` and `EmitterImpl`.
 * @internal
 */
export interface EventHostState {
  subHead_: Sub | null;
  hook_: OccupancyHook | null;
}

/** Monotonic subscription generation shared across channels for strict re-entrant emit snapshots. @internal */
export let eventGen = 0;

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
export function createBoundSub<H extends EventHostState, K extends PropertyKey | undefined>(
  host: H,
  key: K,
  callback: (data: any) => void,
  once: boolean | undefined,
  unlink: (host: H, key: K, sub: Sub) => boolean,
): Sub {
  const stop = detachable(function stop() {
    if (detach(stop)) {
      const owner = sub.source_ as H;
      if (unlink(owner, key, sub)) {
        owner.hook_?.(0, key);
      }
    }
  });
  const sub: Sub = {
    subPrev_: null,
    subNext_: null,
    callback_: callback,
    gen_: ++eventGen,
    cleanup_: stop,
    flags_: once,
    source_: host,
  };
  sub.subPrev_ = sub;
  return sub;
}

/** @internal */
export function activateHook<H extends EventHostState, K extends PropertyKey | undefined>(
  host: H,
  key: K,
  sub: Sub,
  unlink: (host: H, key: K, sub: Sub) => boolean,
): void {
  try {
    host.hook_!(1, key);
  } catch (err) {
    const errors: unknown[] = [err];
    if (sub.source_) {
      const emptied = unlink(host, key, sub);
      detach(sub.cleanup_);
      if (emptied && host.hook_) {
        try {
          host.hook_(0, key);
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
  sub.callback_ = sub.source_ = null;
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
export function unlinkHeadSub(host: EventHostState, _key: undefined, sub: Sub): boolean {
  return !(host.subHead_ = unlinkSub(host.subHead_!, sub));
}

/** @internal */
export function onHeadMaybeEmpty(host: EventHostState): void {
  if (!host.subHead_) {
    host.hook_!(0);
  }
}

/** @internal */
export function addHeadSub(
  host: EventHostState,
  listener: (data: any) => void,
  options?: EventListenOptions,
): Disposer {
  if (isEventDisposed(host)) {
    return DETACHED_DISPOSER;
  }
  const sub = createBoundSub(host, undefined, listener, options?.once, unlinkHeadSub);
  const head = host.subHead_;
  if (head) {
    appendSubNode(head, sub);
  } else {
    host.subHead_ = sub;
    if (host.hook_) {
      activateHook(host, undefined, sub, unlinkHeadSub);
    }
  }
  return sub.cleanup_;
}

/**
 * Kill and scope-detach every node in the list rooted at `head`.
 * @internal
 */
export function dropSubs(head: Sub): void {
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
export function dispatchSubs<H extends EventHostState, K extends PropertyKey | undefined>(
  head: Sub,
  maxV: number,
  data: unknown,
  host: H,
  key: K,
  unlinkOnce: (host: H, key: K, sub: Sub) => boolean,
  onMaybeEmpty: (host: H, key: K) => void,
  errors?: unknown[],
): unknown[] | undefined {
  dispatchDepth++;
  try {
    for (let cur: Sub | null = head; cur && cur.gen_ <= maxV; cur = cur.subNext_) {
      const fn = cur.callback_;
      if (fn) {
        let emptied = false;
        if (cur.flags_) {
          emptied = unlinkOnce(host, key, cur);
          detach(cur.cleanup_);
        }
        try {
          fn(data);
        } catch (err) {
          (errors ??= []).push(err);
        }
        if (emptied && host.hook_) {
          try {
            onMaybeEmpty(host, key);
          } catch (err) {
            (errors ??= []).push(err);
          }
        }
      }
    }
  } finally {
    if (!--dispatchDepth && deadHead) {
      let cur: Sub | null = deadHead;
      deadHead = null;
      while (cur) {
        const next: Sub | null = cur.subPrev_;
        cur.subPrev_ = cur.subNext_ = null;
        cur = next;
      }
    }
  }
  return errors;
}
