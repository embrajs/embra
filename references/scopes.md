# Lifecycle Scopes (`embra`)

All four scopes accept cleanup functions `() => void`, `{ dispose(): void }`, and external TC39 `{ [Symbol.dispose](): void }` objects (via native `Symbol.dispose`), and expose `use`, `adopt`, `flush`, `dispose`, `disposed`, `size`, and `signal` on the owned scope returned by their factories.

Embra scopes do **not** emit `[Symbol.dispose]` themselves — pass `s.dispose` (pre-bound `(this: void) => void`) or adopt scopes inside parent scopes via `parent.use(child)`.

## Choosing the Right Scope

| Primitive                      | Use When                                                     | Key Behavior                                                                             |
| ------------------------------ | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| `scope(items?, opts?)`         | Default ordered LIFO stack for modules, classes, or effects  | Ordered LIFO disposal; `useAll(items)` registers an iterable. No `has`/`remove`.         |
| `scopeSet(items?, opts?)`      | Dynamic collections needing deduplication or removal by ref  | Deduplicated by reference; supports `useAll(items)`, `has(v)`, `remove(v)`, `flush(v?)`. |
| `scopeMap<K>(opts?)`           | Keyed refreshable resources (debounce, per-ID subscriptions) | Replacing a key disposes the old entry first; `use(key, null)` flushes `key`.            |
| `scopeOne<T>(initial?, opts?)` | Single active slot (current connection, active timer)        | Setting a new entry disposes the previous one first; `current`, `is()`, `remove()`.      |

```ts
import { scope, scopeMap, scopeOne, scopeSet } from "embra";

// Ordered stack
const s = scope([() => console.log("cleanup")]);
const ws = s.adopt(new WebSocket("wss://example.com"), (w) => w.close());
s.dispose();

// Deduplicated set (remove or flush individual items)
const sockets = scopeSet();
const close = sockets.use(() => ws.close());
sockets.flush(close);

// Keyed refreshable map (debounce per key)
const timers = scopeMap<string>();
timers.adopt("title", setTimeout(save, 300), clearTimeout);

// Single replaceable slot (closes previous room before opening next)
const activeRoom = scopeOne<WebSocket>();
activeRoom.adopt(new WebSocket("wss://example.com/rooms/general"), (w) => w.close());
```

## Ownership, Nesting & `AbortSignal`

- **Zero-cost ownership boundary (`OwnedScope`)**: `scope()`, `scopeSet()`, and `scopeMap()` return `OwnedScope<T>`. Passing a scope across module boundaries typed as `Scope`, `ScopeSet`, or `ScopeMap` hides `dispose()` and full `flush()` at the type level with zero runtime wrapper overhead (while `ScopeSet` / `ScopeMap` keep targeted `flush(value)` / `flush(key)`). `scopeOne()` returns `ScopeOne<T>` (always owned).
- `s.dispose` is pre-bound (`(this: void) => void`) and safe to pass detached (e.g. `return s.dispose` from `watch()` or React `useEffect`).
- `use(null)` / `use(undefined)` is a no-op on `scope`/`scopeSet`, and flushes the key/slot on `scopeMap`/`scopeOne`.
- Nesting via `parent.use(child)` (or `parent.use(child.dispose)`) cascades disposal and links parent/child trees in `embra/debug` even when `child` is encapsulated behind a `.dispose` property.
- `s.signal` is an `AbortSignal` that aborts when the scope is disposed.

```ts
import { scope } from "embra";

class ApiClient {
  readonly #scope = scope();
  readonly dispose = this.#scope.dispose;

  fetchUser() {
    const req = this.#scope.use(scope());
    fetch("/api/user", { signal: req.signal });
    return req.dispose;
  }
}
```

## Reverse Detachment (`detachable` / `detach` / `toDetachable` / `DETACHED_DISPOSER`) & Timers

- Child scopes (`scope`, `scopeOne`, `scopeSet`, `scopeMap`, `viewScope`, `view`, `when`, `match`, `each`), `watch()`, `source.subscribe()` (also detached when its source or collection is disposed), `event` / `emitter` / `remit` (instances and subscriptions), `timeout()`, `interval()`, `listen()` (including `{ once: true }` and `{ signal }`), `mount()`, and dev `spy()` already participate in zero-closure reverse detachment: invoking their disposer early (or calling `this.dispose()` inside a watcher, letting a `timeout` / `{ once: true }` listener fire, or aborting a listener `{ signal }`) immediately removes them from containing scopes so long-lived scopes never accumulate dead slots.
- Use `toDetachable(fn)` to wrap an uncontrolled external cleanup callback (encapsulated `readonly dispose = this.#scope.dispose` already inherits reverse detachment from `#scope`).
- Use `detachable(fn)` + `detach(fn)` to mark your own cleanup callback in place with zero wrapper closure allocation.
- Use `DETACHED_DISPOSER` in no-op early-return branches of functions whose signature returns a non-null `Disposer` (e.g. `if (!target) return DETACHED_DISPOSER`); it is pre-detached so scopes skip storing it without retaining references. Prefer returning `undefined` when cleanup is optional, and use a plain `() => {}` (not `DETACHED_DISPOSER`) for `.dispose` on a live object stored in `scopeOne` / `scopeMap` / `scopeSet`.

```ts
import { detach, detachable, interval, scope, timeout, toDetachable } from "embra";

const s = scope();
s.use(timeout(() => console.log("once"), 1000)); // auto-detaches after firing
s.use(interval(() => console.log("tick"), 500));

const external = s.use(toDetachable(() => console.log("external cleanup")));
external(); // idempotent cleanup + detaches from `s`

const custom = s.use(
  detachable(function stop() {
    if (detach(stop)) {
      console.log("self-managed cleanup");
    }
  }),
);
custom(); // idempotent cleanup + detaches from `s` with zero wrapper closure
s.dispose();
```

## Extending Scopes (`AbstractScope`)

Subclass `AbstractScope` when building a custom domain scope with extra methods or state while keeping `OwnedScope` boundaries and `embra/debug` caller-name inference:

```ts
import {
  AbstractScope,
  detach,
  detachable,
  type Disposer,
  type OwnedScope,
  type Scope,
  type ScopeOptions,
} from "embra";

export interface EventScope extends Scope {
  on(target: EventTarget, type: string, listener: EventListener): Disposer;
}

class EventScopeImpl extends AbstractScope implements OwnedScope<EventScope> {
  on(target: EventTarget, type: string, listener: EventListener): Disposer {
    target.addEventListener(type, listener);
    return this.use(
      detachable(function stop() {
        if (detach(stop)) {
          target.removeEventListener(type, listener);
        }
      }),
    );
  }
}

export function eventScope(options?: ScopeOptions): OwnedScope<EventScope> {
  return new EventScopeImpl(options);
}
```

## Contracts

- **One-shot `dispose()` vs. `flush()`**: `dispose()` is irreversible and idempotent; calling `use`, `useAll`, or `adopt` on a disposed scope throws `ReferenceError` (with the original disposal stack trace in dev), including when a `scopeOne` / `scopeMap` replacement cleanup disposes the scope mid-call (leaving the incoming resource undisposed). Use `flush()` to clear entries while keeping the scope active.
- **No re-entrant slot writes on replacement**: A `scopeOne` / `scopeMap` entry's disposer must not re-entrantly call `use()` or `adopt()` on the same slot/key during replacement (otherwise the outer call would overwrite the re-entrantly stored resource).
- **LIFO order & error propagation**: `scope` disposes in LIFO order. Remaining resources still dispose if one throws; a single error rethrows directly and multiple errors throw `AggregateError`.
- **`flush()` vs. `flush(key)`**: Only 0-arg `flush()` clears all entries; `scopeMap.flush(undefined)` / `scopeSet.flush(undefined)` target `undefined` specifically.
