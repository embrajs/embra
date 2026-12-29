import { DETACHED_DISPOSER, detach, detachable } from "../disposable/detach";
import type { Disposer } from "../disposable/types";
import { throwErrors } from "../disposable/utils";
import type { Owned } from "../reactivity/types";
import {
  addHeadSub,
  addSubToHost,
  dispatchSubs,
  dropSubs,
  type EventHostState,
  eventGen,
  isEventDisposed,
  type OccupancyHook,
  type Sub,
  throwEventDisposed,
} from "./core";
import type { AnyListener, DatalessEventKey, Emitter, EventListenOptions, Listener } from "./types";

/** @internal */
export interface EmitterInternal<Events = Record<PropertyKey, any>> extends Emitter<Events> {
  hook_: OccupancyHook | null;
  __dev_disposed_at?: Error;
}

class EmitterSlot implements EventHostState {
  subHead_: Sub | null = null;
  source_: EmitterImpl<any>;
  readonly key_: PropertyKey;

  constructor(source: EmitterImpl<any>, key: PropertyKey) {
    this.source_ = source;
    this.key_ = key;
  }

  hook_(state: 0 | 1 | 2): void {
    const owner = this.source_;
    const key = this.key_;
    const map = owner.map_;
    if (state) {
      owner.hook_!(1, key);
    } else if (map) {
      if (map.size > 16 && map.get(key) === this) {
        map.delete(key);
      }
      if (owner.hook_ && !map.get(key)?.subHead_) {
        owner.hook_(0, key);
      }
    }
  }
}

function dropAllEmitter(host: EmitterImpl<any>): void {
  const map = host.map_;
  const anyHead = host.subHead_;
  host.map_ = null;
  host.subHead_ = null;
  if (map) {
    for (const slot of map.values()) {
      dropSubs(slot.subHead_);
    }
  }
  if (anyHead) {
    dropSubs(anyHead);
  }
}

class EmitterImpl<Events> implements Owned<Emitter<Events>>, EmitterInternal<Events>, EventHostState {
  subHead_: Sub | null = null;
  hook_: OccupancyHook | null = null;
  map_: Map<PropertyKey, EmitterSlot> | null = null;
  __dev_disposed_at?: Error;

  constructor() {
    detachable(this as unknown as Disposer);
  }

  has(event?: keyof Events): boolean {
    if (this.subHead_) {
      return true;
    }
    const map = this.map_;
    if (!map) {
      return false;
    }
    if (event !== undefined) {
      return !!map.get(event)?.subHead_;
    }
    for (const slot of map.values()) {
      if (slot.subHead_) {
        return true;
      }
    }
    return false;
  }

  on<K extends keyof Events>(event: K, listener: Listener<Events[K]>, options?: EventListenOptions): Disposer {
    if (isEventDisposed(this)) {
      return DETACHED_DISPOSER;
    }
    const map = (this.map_ ??= new Map());
    let slot = map.get(event);
    if (!slot) {
      slot = new EmitterSlot(this, event);
      map.set(event, slot);
    }
    return addSubToHost(slot, listener, options, this.hook_);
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
    const slot = this.map_?.get(event);
    const head = slot?.subHead_;
    const anyHead = this.subHead_;
    if (!head && !anyHead) {
      return;
    }
    if (head && !anyHead && !head.subNext_ && !(head.gen_ & 1)) {
      head.callback_!(data);
      return;
    }
    const maxV = eventGen;
    let errors: unknown[] | undefined;
    if (head) {
      errors = dispatchSubs(head, maxV, data, slot!, errors);
    }
    const curAny = this.subHead_;
    if (curAny && curAny.gen_ <= maxV) {
      errors = dispatchSubs(curAny, maxV, { event, data }, this, errors);
    }
    throwErrors(errors);
  }

  clear(event?: keyof Events): void {
    if (event !== undefined) {
      const slot = this.map_?.get(event);
      const head = slot?.subHead_;
      if (!head) {
        return;
      }
      slot!.subHead_ = null;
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
