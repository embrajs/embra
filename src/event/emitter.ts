import { DETACHED_DISPOSER, detach, detachable } from "../disposable/detach";
import type { Disposer } from "../disposable/types";
import { throwErrors } from "../disposable/utils";
import type { Owned } from "../reactivity/types";
import {
  activateHook,
  addHeadSub,
  appendSubNode,
  createBoundSub,
  dispatchSubs,
  dropSubs,
  type EventHostState,
  eventGen,
  isEventDisposed,
  type OccupancyHook,
  onHeadMaybeEmpty,
  type Sub,
  throwEventDisposed,
  unlinkHeadSub,
  unlinkSub,
} from "./core";
import type { AnyListener, DatalessEventKey, Emitter, EventListenOptions, Listener } from "./types";

/** @internal */
export interface EmitterInternal<Events = Record<PropertyKey, any>> extends Emitter<Events> {
  hook_: OccupancyHook | null;
  __dev_disposed_at?: Error;
}

function unlinkEmitterKey(host: EmitterImpl<any>, key: PropertyKey, sub: Sub): boolean {
  const map = host.map_!;
  const nextHead = unlinkSub(map.get(key)!, sub);
  if (nextHead) {
    map.set(key, nextHead);
    return false;
  }
  map.delete(key);
  return true;
}

function onEmitterKeyMaybeEmpty(host: EmitterImpl<any>, key: PropertyKey): void {
  if (!host.map_?.has(key)) {
    host.hook_!(0, key);
  }
}

function dropAllEmitter(host: EmitterImpl<any>): void {
  const map = host.map_;
  const anyHead = host.subHead_;
  host.map_ = null;
  host.subHead_ = null;
  if (map) {
    for (const head of map.values()) {
      dropSubs(head);
    }
  }
  if (anyHead) {
    dropSubs(anyHead);
  }
}

class EmitterImpl<Events> implements Owned<Emitter<Events>>, EmitterInternal<Events>, EventHostState {
  map_: Map<PropertyKey, Sub> | null = null;
  subHead_: Sub | null = null;
  hook_: OccupancyHook | null = null;
  __dev_disposed_at?: Error;

  constructor() {
    detachable(this as unknown as Disposer);
  }

  has(event?: keyof Events): boolean {
    return !!this.subHead_ || (event !== undefined ? !!this.map_?.has(event) : !!this.map_?.size);
  }

  on<K extends keyof Events>(event: K, listener: Listener<Events[K]>, options?: EventListenOptions): Disposer {
    if (isEventDisposed(this)) {
      return DETACHED_DISPOSER;
    }
    const sub = createBoundSub(this, event as PropertyKey, listener, options?.once, unlinkEmitterKey);
    const map = (this.map_ ??= new Map());
    const head = map.get(event);
    if (head) {
      appendSubNode(head, sub);
    } else {
      map.set(event, sub);
      if (this.hook_) {
        activateHook(this, event as PropertyKey, sub, unlinkEmitterKey);
      }
    }
    return sub.cleanup_;
  }

  onAny(listener: AnyListener<Events>, options?: EventListenOptions): Disposer {
    return addHeadSub(this, listener, options);
  }

  emit<K extends DatalessEventKey<Events>>(this: Emitter<any>, event: K): void;
  emit<K extends keyof Events>(this: Emitter<any>, event: K, data: Events[K]): void;
  emit(event: PropertyKey, data?: any): void {
    if (__DEV__ && isEventDisposed(this)) {
      throwEventDisposed("Emitter", this.__dev_disposed_at);
    }
    const head = this.map_?.get(event);
    const anyHead = this.subHead_;
    if (!head && !anyHead) {
      return;
    }
    if (head && !anyHead && !head.subNext_ && !head.flags_) {
      head.callback_!(data);
      return;
    }
    const maxV = eventGen;
    let errors: unknown[] | undefined;
    if (head) {
      errors = dispatchSubs(head, maxV, data, this, event, unlinkEmitterKey, onEmitterKeyMaybeEmpty, errors);
    }
    const curAny = this.subHead_;
    if (curAny && curAny.gen_ <= maxV) {
      errors = dispatchSubs(curAny, maxV, { event, data }, this, undefined, unlinkHeadSub, onHeadMaybeEmpty, errors);
    }
    throwErrors(errors);
  }

  clear(event?: keyof Events): void {
    if (event !== undefined) {
      const head = this.map_?.get(event);
      if (!head) {
        return;
      }
      this.map_!.delete(event);
      dropSubs(head);
      this.hook_?.(0, event);
      return;
    }
    if (!this.has()) {
      return;
    }
    dropAllEmitter(this);
    this.hook_?.(0);
  }

  dispose(): void {
    if (!detach(this as unknown as Disposer)) {
      return;
    }
    if (__DEV__) {
      this.__dev_disposed_at = new Error();
    }
    const hook = this.hook_;
    this.hook_ = null;
    dropAllEmitter(this);
    hook?.(2);
  }
}

/**
 * Create a typed multi-channel event emitter with named events, wildcard {@link ReadonlyEmitter.onAny | onAny}
 * observation, strict re-entrant snapshot dispatch, and scope-detachable subscriptions.
 *
 * Narrow the returned {@link Owned} {@link Emitter} to {@link ReadonlyEmitter}
 * when exposing subscription-only access, or attach lazy upstream bridges with {@link remit}.
 *
 * @example
 * ```ts
 * interface BridgeEvents {
 *   ready: void;
 *   message: string;
 * }
 *
 * const s = scope();
 * const bus = s.use(emitter<BridgeEvents>());
 * s.use(bus.on("message", (msg) => console.log(msg)));
 * bus.emit("message", "hello");
 * ```
 *
 * @category Events
 */
export function emitter<Events = Record<PropertyKey, any>>(): Owned<Emitter<Events>> {
  return new EmitterImpl<Events>();
}
