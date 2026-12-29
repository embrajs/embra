# Events & Lazy Bridging (`embra`)

Use `event()` and `emitter()` for **discrete occurrences** (commands, lifecycle notifications, protocol frames) where every emission must fire synchronously in order—even with equal payloads—without a stored current value. Use `writable()` / `derived()` for persistent state.

## Choosing Single-Channel vs. Multi-Channel

| Primitive           | Use When                                                             | Public Surface                                                                                               |
| ------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `event<T>()`        | 1-to-N single-topic notifications, module commands, class events     | `has()`, `on(fn, { once? })`, `emit(data)`, `clear()`, `dispose()`                                           |
| `emitter<Events>()` | Protocol/IPC/bridge event maps, dynamic key routing, `onAny` logging | `has(key?)`, `on(key, fn, { once? })`, `onAny(fn, { once? })`, `emit(key, data)`, `clear(key?)`, `dispose()` |
| `remit(...)`        | Lazy `0 -> 1` / `1 -> 0` sync or async upstream bridges              | `remit(ev, setup)`, `remit(bus, key, setup)`, `remit(bus, setup)`                                            |

## Three-Tier Ownership Narrowing (`Owned<T>`)

Like signals and reactive collections, event instances narrow cleanly at the type level with zero runtime wrappers:

- **Owner (`Owned<EventChannel<T>>` / `Owned<Emitter<Events>>`)**: returned by `event()` / `emitter()`; adopt with `s.use(...)` to dispose on teardown.
- **Producer (`EventChannel<T>` / `Emitter<Events>`)**: can `emit`, `clear`, and attach `remit()`, but cannot `dispose()`.
- **Subscriber (`ReadonlyEventChannel<T>` / `ReadonlyEmitter<Events>`)**: can only subscribe (`on` / `onAny`) and check occupancy (`has`).

For classes exposing named events like `editor.onSave(fn, options)`, use lazy prototype forwarding for zero cold allocation and runtime-private emit rights:

```ts
import { type EventChannel, type EventListenOptions, event, type Listener, type Owned, scope } from "embra";

export class Editor {
  readonly #s = scope();
  #save?: Owned<EventChannel<string>>;

  onSave(fn: Listener<string>, options?: EventListenOptions) {
    return (this.#save ??= this.#s.use(event<string>())).on(fn, options);
  }

  save(id: string) {
    if (this.#save?.has()) {
      this.#save.emit(id);
    }
  }

  dispose() {
    this.#s.dispose();
  }
}
```

## Multi-Channel `emitter` & `onAny`

```ts
import { emitter, scope } from "embra";

interface BridgeEvents {
  ready: void;
  message: { id: number; text: string };
}

const s = scope();
const bus = s.use(emitter<BridgeEvents>());

s.use(bus.on("ready", () => console.log("ready"), { once: true }));
s.use(
  bus.onAny((payload) => {
    if (payload.event === "message") {
      console.log(payload.data.text); // narrowed automatically
    }
  }),
);

// Guard expensive payload creation with `has(key)` (true when named OR onAny listeners exist)
if (bus.has("message")) {
  bus.emit("message", { id: 1, text: "hello" });
}
```

- `bus.has()` returns `true` if any named or `onAny` listener is active; `bus.has(key)` returns `true` if `key` has named listeners or any `onAny` listener is active.
- `bus.clear(key)` removes listeners for `key` only (preserving `onAny`); `bus.clear()` removes all named and `onAny` listeners without disposing the emitter or unregistering `remit` bridges.
- Reserve `onAny` for logging, debugging, or protocol forwarding—it allocates a `{ event, data }` payload per emission and bypasses the single-listener fast path. For high-frequency single-topic streams, prefer a dedicated `event<T>()` channel or named `bus.on(key, fn)`.

## Lazy Upstream Bridging (`remit`)

`remit` keeps pure `event()` / `emitter()` bundles free of async/cancellation overhead while supporting full sync and async bridges when imported:

```ts
import { emitter, event, remit, scope, until } from "embra";
import { listen } from "embra/dom";

const s = scope();

// 1. Sync single-channel bridge (0 AbortController allocations when ctx.signal is unused)
const onResize = s.use(event<{ w: number; h: number }>());
remit(onResize, (emit) => listen(window, "resize", () => emit({ w: window.innerWidth, h: window.innerHeight })));

// 2. Async bridge with lazy ctx.signal cancellation (prevents until()/fetch() leaks on 1 -> 0)
const onData = s.use(event<string>());
remit(onData, async (emit, ctx) => {
  const client = await until(client$, { signal: ctx.signal });
  if (ctx.aborted) return;
  return client.onData(emit);
});

// 3. Named and bus-wide bridges on Emitter
const bus = s.use(emitter<{ open: void; msg: string }>());
remit(bus, "msg", (emit) => listen(socket, "message", (e) => emit(String(e.data))));
remit(bus, (emit) => {
  const inner = scope();
  inner.use(listen(socket, "open", () => emit("open")));
  return inner; // any DisposableLike (cleanup fn, Scope, IDisposable, TC39 Disposable)
});
```

- **Lifecycle**: `target.dispose()` automatically stops and detaches all attached `remit` bridges. Capture the `Disposer` returned by `remit(...)` only if you need to detach a bridge before `target` is disposed.
- **Activation rules**: named `remit(bus, key, setup)` activates whenever `bus.has(key)` is `true` (including active `onAny` listeners); bus-wide `remit(bus, setup)` activates whenever `bus.has()` is `true`.
- **Stale `emit` & cancellation safety**: `emit` passed to `setup` becomes a silent no-op once `ctx.aborted` is `true`. Rejections matching `ctx.signal.reason` after `ctx.signal` aborts are suppressed; genuine errors propagate normally and reset the relay so the next `0 -> 1` can retry.
- **Immediate async unwrap**: once a returned `Promise` settles while active, teardown on subsequent `1 -> 0` or `dispose()` runs synchronously (compatible with `trackLeaks()`).

## Contracts

- **Method-only `emit()`**: call `ev.emit(...)` / `bus.emit(...)` on the instance (never destructured; TS enforces the receiver type). The `emit` argument passed inside `remit` callbacks is already bound and safe to pass directly.
- **Strict re-entrancy snapshots**: listeners added during `emit()` do not fire in the current wave; listeners removed mid-`emit()` are skipped immediately.
- **Deferred `{ once: true }` teardown**: `{ once: true }` unlinks and detaches from parent scopes _before_ calling the listener, and defers `1 -> 0` `remit` teardown until _after_ the listener returns (so re-subscribing inside the callback avoids `1 -> 0 -> 1` flapping).
- **Error isolation**: single non-once listener throws directly; multi-listener dispatch, `clear()`, and `dispose()` isolate per-handler errors and rethrow a single error directly or multiple errors as `AggregateError`. Synchronous `remit` activation throws atomically roll back the triggering subscription and newly started relays.
- **Post-`dispose()` semantics**: `on()` and `onAny()` return `DETACHED_DISPOSER` (ignored by scopes); `emit()` and `remit()` throw in development builds and no-op in production.
