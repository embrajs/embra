import { detach, detachable } from "../disposable/detach";
import type { Disposer } from "../disposable/types";
import { throwErrors } from "../disposable/utils";
import type { Owned } from "../reactivity/types";
import {
  addHeadSub,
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
} from "./core";
import type { EventChannel, EventListenOptions, Listener } from "./types";

/** @internal */
export interface EventChannelInternal<T = any> extends EventChannel<T> {
  hook_: OccupancyHook | null;
  __dev_disposed_at?: Error;
}

class EventChannelImpl<T> implements Owned<EventChannel<T>>, EventChannelInternal<T>, EventHostState {
  subHead_: Sub | null = null;
  hook_: OccupancyHook | null = null;
  __dev_disposed_at?: Error;

  constructor() {
    detachable(this as unknown as Disposer);
  }

  has(): boolean {
    return !!this.subHead_;
  }

  on(listener: Listener<T>, options?: EventListenOptions): Disposer {
    return addHeadSub(this, listener, options);
  }

  emit(this: EventChannel<void | undefined>): void;
  emit(this: EventChannel<any>, data: T): void;
  emit(data?: T): void {
    if (__DEV__ && isEventDisposed(this)) {
      throwEventDisposed("EventChannel", this.__dev_disposed_at);
    }
    const head = this.subHead_;
    if (!head) {
      return;
    }
    if (!head.subNext_ && !head.flags_) {
      head.callback_!(data);
      return;
    }
    throwErrors(dispatchSubs(head, eventGen, data, this, undefined, unlinkHeadSub, onHeadMaybeEmpty));
  }

  clear(): void {
    const head = this.subHead_;
    if (!head) {
      return;
    }
    this.subHead_ = null;
    dropSubs(head);
    this.hook_?.(0);
  }

  dispose(): void {
    if (!detach(this as unknown as Disposer)) {
      return;
    }
    if (__DEV__) {
      this.__dev_disposed_at = new Error();
    }
    const head = this.subHead_;
    const hook = this.hook_;
    this.subHead_ = null;
    this.hook_ = null;
    if (head) {
      dropSubs(head);
    }
    hook?.(2);
  }
}

/**
 * Create a single-channel event with strict re-entrant snapshot dispatch and
 * explicit scope-detachable subscriptions.
 *
 * Narrow the returned {@link Owned} {@link EventChannel} to
 * {@link ReadonlyEventChannel} when exposing subscription-only access, or attach
 * lazy upstream bridges with {@link remit}.
 *
 * @example
 * ```ts
 * const s = scope();
 * const onSave = s.use(event<string>());
 * s.use(onSave.on((id) => console.log("saved", id)));
 * onSave.emit("doc-1");
 * ```
 *
 * @category Events
 */
export function event<T = void>(): Owned<EventChannel<T>> {
  return new EventChannelImpl<T>();
}
