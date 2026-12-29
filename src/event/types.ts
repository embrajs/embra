import type { DisposableLike, Disposer } from "../disposable/types";

/**
 * Options for subscribing to an {@link EventChannel} or {@link Emitter}.
 *
 * @category Events
 */
export interface EventListenOptions {
  /**
   * Automatically unsubscribe before invoking the listener on the first matching event.
   * Defaults to `false`.
   */
  once?: boolean;
}

/**
 * Callback invoked when an event is emitted.
 *
 * @category Events
 */
export type Listener<T = any> = (data: T) => void;

/**
 * Discriminated payload delivered to {@link ReadonlyEmitter.onAny} listeners.
 *
 * @category Events
 */
export type AnyEventData<Events, K extends keyof Events = keyof Events> = K extends keyof Events
  ? { readonly event: K; readonly data: Events[K] }
  : never;

/**
 * Callback invoked by {@link ReadonlyEmitter.onAny} for every emitted event.
 *
 * @category Events
 */
export type AnyListener<Events = Record<PropertyKey, any>> = (payload: AnyEventData<Events>) => void;

/**
 * Event keys on `Events` whose payload accepts omitted arguments (`void` or `undefined`).
 *
 * @category Events
 */
export type DatalessEventKey<Events> = {
  [K in keyof Events]: [Events[K]] extends [void | undefined] ? K : never;
}[keyof Events];

/**
 * Read-only subscription surface of a single-channel event created by {@link event}.
 *
 * Exposes listener registration and occupancy queries without emit, clear, or disposal rights.
 *
 * @category Events
 */
export interface ReadonlyEventChannel<T = void> {
  /** Whether any listener is currently subscribed to this channel. */
  has(): boolean;

  /**
   * Subscribe to emissions on this channel.
   *
   * Returns an idempotent, scope-detachable {@link Disposer}. On a disposed channel,
   * returns {@link DETACHED_DISPOSER} without registering the listener.
   */
  on(listener: Listener<T>, options?: EventListenOptions): Disposer;
}

/**
 * Producer and subscription surface of a single-channel event (without `dispose`).
 *
 * Returned as an {@link Owned} {@link EventChannel} by {@link event}. Pass as
 * `EventChannel<T>` when granting emit/clear/remit rights without disposal ownership,
 * or narrow to {@link ReadonlyEventChannel} for subscribers.
 *
 * @category Events
 */
export interface EventChannel<T = void> extends ReadonlyEventChannel<T> {
  /**
   * Emit a dataless event synchronously to current listeners.
   * Must be called as a method (`ev.emit()`).
   */
  emit(this: EventChannel<void | undefined>): void;
  /**
   * Emit a payload synchronously to current listeners.
   * Must be called as a method (`ev.emit(data)`).
   */
  emit(this: EventChannel<any>, data: T): void;

  /**
   * Remove all current listeners without disposing the channel or unregistering
   * attached {@link remit} bridges (active bridges are deactivated until the next listener arrives).
   */
  clear(): void;
}

/**
 * Read-only subscription surface of a multi-channel event emitter created by {@link emitter}.
 *
 * Exposes listener registration, wildcard observation, and occupancy queries without emit,
 * clear, or disposal rights.
 *
 * @category Events
 */
export interface ReadonlyEmitter<Events = Record<PropertyKey, any>> {
  /**
   * Check whether listeners are present.
   *
   * - With `event`: returns `true` if `event` has named listeners or any {@link onAny} listener is active.
   * - Without arguments: returns `true` if any named or {@link onAny} listener is active.
   */
  has(event?: keyof Events): boolean;

  /**
   * Subscribe to a specific named event.
   *
   * Returns an idempotent, scope-detachable {@link Disposer}. On a disposed emitter,
   * returns {@link DETACHED_DISPOSER} without registering the listener.
   */
  on<K extends keyof Events>(event: K, listener: Listener<Events[K]>, options?: EventListenOptions): Disposer;

  /**
   * Subscribe to every event emitted on this emitter with discriminated `{ event, data }` payloads.
   *
   * Intended for logging, debugging, or protocol forwarding (allocates a payload object per emission
   * and activates named {@link remit} bridges); prefer a dedicated {@link EventChannel} or named
   * {@link on} listener for high-frequency hot paths. Returns an idempotent, scope-detachable
   * {@link Disposer}. On a disposed emitter, returns {@link DETACHED_DISPOSER} without registering
   * the listener.
   */
  onAny(listener: AnyListener<Events>, options?: EventListenOptions): Disposer;
}

/**
 * Producer and subscription surface of a multi-channel emitter (without `dispose`).
 *
 * Returned as an {@link Owned} {@link Emitter} by {@link emitter}. Pass as
 * `Emitter<Events>` when granting emit/clear/remit rights without disposal ownership,
 * or narrow to {@link ReadonlyEmitter} for subscribers.
 *
 * @category Events
 */
export interface Emitter<Events = Record<PropertyKey, any>> extends ReadonlyEmitter<Events> {
  /**
   * Emit a dataless named event synchronously.
   * Must be called as a method (`bus.emit(event)`).
   */
  emit<K extends DatalessEventKey<Events>>(this: Emitter<any>, event: K): void;
  /**
   * Emit a named event with payload synchronously.
   * Must be called as a method (`bus.emit(event, data)`).
   */
  emit<K extends keyof Events>(this: Emitter<any>, event: K, data: Events[K]): void;

  /**
   * Remove listeners without disposing the emitter or unregistering attached {@link remit} bridges.
   *
   * - With `event`: removes listeners on `event` only (leaves {@link onAny} listeners intact).
   * - Without arguments: removes all named and {@link onAny} listeners.
   */
  clear(event?: keyof Events): void;
}

/**
 * Cancellation context passed to {@link remit} setup callbacks.
 *
 * @category Events
 */
export interface RemitContext {
  /** `true` once this activation has been deactivated or the target disposed. Zero-allocation check. */
  readonly aborted: boolean;

  /** Lazily created `AbortSignal` that aborts synchronously on deactivation or target disposal. */
  readonly signal: AbortSignal;
}

/**
 * Synchronous or asynchronous teardown resource returned by a {@link remit} setup callback.
 *
 * @category Events
 */
export type RemitCleanup = DisposableLike | null | undefined | void | Promise<DisposableLike | null | undefined | void>;

/**
 * Bound, activation-scoped emitter passed to single-channel and named {@link remit} callbacks.
 * Calls made after deactivation or disposal are silently ignored.
 *
 * @category Events
 */
export type EventEmit<T = void> = (
  this: void,
  ...args: [T] extends [void | undefined] ? [data?: T] : [data: T]
) => void;

/**
 * Bound, activation-scoped emitter passed to bus-wide {@link remit} callbacks.
 * Calls made after deactivation or disposal are silently ignored.
 *
 * @category Events
 */
export interface EmitterEmit<Events = Record<PropertyKey, any>> {
  <K extends DatalessEventKey<Events>>(event: K): void;
  <K extends keyof Events>(event: K, data: Events[K]): void;
}

/**
 * Lazy bridge setup callback for a single {@link EventChannel} or a named key on an {@link Emitter}.
 * Invoked on `0 -> 1` listener transition and torn down on `1 -> 0` or disposal.
 *
 * @category Events
 */
export type EventRemit<T = void> = (emit: EventEmit<T>, ctx: RemitContext) => RemitCleanup;

/**
 * Bus-wide lazy bridge setup callback for an {@link Emitter}.
 * Invoked when the emitter transitions from no listeners to at least one listener,
 * and torn down once all listeners are removed or the emitter is disposed.
 *
 * @category Events
 */
export type EmitterRemit<Events = Record<PropertyKey, any>> = (
  emit: EmitterEmit<Events>,
  ctx: RemitContext,
) => RemitCleanup;
