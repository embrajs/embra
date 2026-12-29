import { isFn } from "../base/utils";
import { DETACHED_DISPOSER, detach, detachable } from "../disposable/detach";
import type { Disposer } from "../disposable/types";
import { dispose, throwErrors } from "../disposable/utils";
import { isEventDisposed, type OccupancyHook, throwEventDisposed } from "./core";
import type { EmitterInternal } from "./emitter";
import type { EventChannelInternal } from "./event";
import type { Emitter, EmitterRemit, EventChannel, EventRemit, RemitCleanup, RemitContext } from "./types";

interface RelayEntry {
  source_: RelayHub | null;
  readonly key_: PropertyKey | undefined;
  callback_: ((emit: any, ctx: RemitContext) => RemitCleanup) | null;
  entry_: RelayCtxImpl | null;
  cleanup_: Disposer;
}

interface RelayHub extends OccupancyHook {
  source_: EventChannelInternal | EmitterInternal;
  items_: RelayEntry[];
}

class RelayCtxImpl implements RemitContext {
  aborted = false;
  ctrl_: AbortController | null = null;
  cleanup_: unknown = null;
  source_: EventChannelInternal | EmitterInternal | null;
  readonly key_: PropertyKey | undefined;

  constructor(source: EventChannelInternal | EmitterInternal, key: PropertyKey | undefined) {
    this.source_ = source;
    this.key_ = key;
  }

  get signal(): AbortSignal {
    let ctrl = this.ctrl_;
    if (!ctrl) {
      ctrl = this.ctrl_ = new AbortController();
      if (this.aborted) {
        ctrl.abort();
      }
    }
    return ctrl.signal;
  }
}

function emitRelay(this: RelayCtxImpl, a?: unknown, b?: unknown): void {
  const target = this.source_;
  if (target) {
    if (this.key_ !== undefined) {
      (target as EmitterInternal).emit(this.key_, a);
    } else {
      (target as any).emit(a, b);
    }
  }
}

function isRelayActive(hub: RelayHub, relay: RelayEntry): boolean {
  return (hub.source_ as { has(event?: PropertyKey): boolean }).has(relay.key_);
}

function abortAct(act: RelayCtxImpl): void {
  act.aborted = true;
  act.source_ = null;
  act.ctrl_?.abort();
}

function bindAsyncRelay(res: PromiseLike<unknown>, relay: RelayEntry, act: RelayCtxImpl): void {
  res.then(
    (disposer) => {
      if (act.aborted) {
        dispose(disposer);
      } else {
        act.cleanup_ = disposer;
      }
    },
    (err) => {
      if (relay.entry_ === act) {
        relay.entry_ = null;
      }
      const sig = act.ctrl_?.signal;
      if (sig?.aborted && err === sig.reason) {
        return;
      }
      abortAct(act);
      throw err;
    },
  );
}

function startRelay(hub: RelayHub, relay: RelayEntry): void {
  const act = new RelayCtxImpl(hub.source_, relay.key_);
  relay.entry_ = act;

  let res: unknown;
  try {
    res = relay.callback_!(emitRelay.bind(act), act);
  } catch (err) {
    if (relay.entry_ === act) {
      relay.entry_ = null;
    }
    abortAct(act);
    throw err;
  }

  if (isFn((res as PromiseLike<unknown>)?.then)) {
    bindAsyncRelay(res as PromiseLike<unknown>, relay, act);
  } else if (act.aborted) {
    dispose(res);
  } else {
    act.cleanup_ = res;
  }
}

function stopRelay(relay: RelayEntry): void {
  const act = relay.entry_;
  if (act) {
    relay.entry_ = null;
    abortAct(act);
    const cleanup = act.cleanup_;
    act.cleanup_ = null;
    dispose(cleanup);
  }
}

function removeRelay(hub: RelayHub, relay: RelayEntry): void {
  relay.source_ = relay.callback_ = null;
  const next = hub.items_.filter((item) => item !== relay);
  hub.items_ = next;
  if (!next.length) {
    hub.source_.hook_ = null;
  }
}

function handleHubEvent(hub: RelayHub, state: 0 | 1 | 2, key?: PropertyKey): void {
  const list = hub.items_;
  let errors: unknown[] | undefined;
  if (state === 2) {
    hub.items_ = [];
    for (let i = 0; i < list.length; i++) {
      const r = list[i]!;
      r.source_ = r.callback_ = null;
      detach(r.cleanup_);
    }
  }
  for (let i = 0; i < list.length; i++) {
    const r = list[i]!;
    if (key !== undefined && r.key_ !== undefined && r.key_ !== key) {
      continue;
    }
    if (state === 1) {
      if (!r.entry_ && r.source_ && isRelayActive(hub, r)) {
        startRelay(hub, r);
      }
    } else if (r.entry_ && (state === 2 || !isRelayActive(hub, r))) {
      try {
        stopRelay(r);
      } catch (err) {
        (errors ??= []).push(err);
      }
    }
  }
  throwErrors(errors);
}

function getOrCreateHub(target: EventChannelInternal | EmitterInternal): RelayHub {
  const existing = target.hook_ as RelayHub | null;
  if (existing) {
    return existing;
  }
  const hub = ((state: 0 | 1 | 2, key?: PropertyKey) => handleHubEvent(hub, state, key)) as RelayHub;
  hub.source_ = target;
  hub.items_ = [];
  return (target.hook_ = hub);
}

/**
 * Attach a lazy upstream bridge to a single-channel {@link EventChannel}.
 *
 * `setup` is invoked when listener count transitions `0 -> 1` and its returned
 * {@link RemitCleanup} is disposed when listener count drops `1 -> 0` or the channel
 * is disposed. The returned {@link Disposer} detaches and stops this bridge early.
 *
 * @category Events
 */
export function remit<T>(target: EventChannel<T>, setup: EventRemit<T>): Disposer;
/**
 * Attach a lazy upstream bridge to a specific named event on an {@link Emitter}.
 *
 * `setup` activates while `target.has(event)` is `true` (including active `onAny`
 * listeners) and tears down once no listener observes `event`.
 *
 * @category Events
 */
export function remit<Events, K extends keyof Events>(
  target: Emitter<Events>,
  event: K,
  setup: EventRemit<Events[K]>,
): Disposer;
/**
 * Attach a bus-wide lazy bridge to an {@link Emitter}.
 *
 * `setup` activates when total listener count transitions `0 -> 1` and tears down
 * when total listener count drops to `0` or the emitter is disposed.
 *
 * @category Events
 */
export function remit<Events>(target: Emitter<Events>, setup: EmitterRemit<Events>): Disposer;
export function remit(
  target: EventChannel<any> | Emitter<any>,
  eventOrSetup: PropertyKey | ((emit: any, ctx: RemitContext) => RemitCleanup),
  maybeSetup?: (emit: any, ctx: RemitContext) => RemitCleanup,
): Disposer {
  const host = target as EventChannelInternal | EmitterInternal;
  if (isEventDisposed(host)) {
    if (__DEV__) {
      throwEventDisposed(isFn((host as EmitterInternal).onAny) ? "Emitter" : "EventChannel", host.__dev_disposed_at);
    }
    return DETACHED_DISPOSER;
  }

  const key = isFn(eventOrSetup) ? undefined : eventOrSetup;
  const setup = isFn(eventOrSetup) ? eventOrSetup : maybeSetup!;
  const hub = getOrCreateHub(host);

  const stop = detachable(function stop() {
    if (detach(stop)) {
      const h = relay.source_!;
      removeRelay(h, relay);
      stopRelay(relay);
    }
  });
  const relay: RelayEntry = {
    source_: hub,
    key_: key,
    callback_: setup,
    entry_: null,
    cleanup_: stop,
  };
  hub.items_ = [...hub.items_, relay];

  if (isRelayActive(hub, relay)) {
    try {
      startRelay(hub, relay);
    } catch (err) {
      if (relay.source_) {
        removeRelay(hub, relay);
      }
      detach(stop);
      throw err;
    }
  }

  return stop;
}
