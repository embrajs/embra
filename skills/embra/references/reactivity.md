# Reactivity (`embra`)

Fine-grained signals, lazy derivations, scheduling, and reactive collections with explicit ownership and zero `Proxy` magic.

## 1. State, Ownership & Equality

- Use `writable()` for mutable state and expose `Readable<T>` / `Writable<T, S>` at module boundaries to hide writes and `Owned<T>.dispose()` at the type level with zero runtime wrapper.
- Use `withSetter(source, setter)` to create a lightweight, non-`Owned` `Writable<T, S>` view over any `Readable<T>` without mutating `source` or adding a graph node.
- Never mutate plain objects or arrays in place — replace the reference or use `reactiveList` / `reactiveMap` / `reactiveSet`.

```ts
import { arrayShallowEqual, derived, type Readable, withSetter, writable } from "embra";

const count$ = writable(0);
count$.value = 1;
count$.set(2);
count$.update((n) => n + 1);

// Two-way derived view
const celsius$ = writable(0);
const fahrenheit$ = withSetter(
  derived(celsius$, (c) => (c * 9) / 5 + 32),
  (f: number) => celsius$.set(((f - 32) * 5) / 9),
);

// Custom equality: defaults to SameValueZero (NaN === NaN, +0 === -0); pass `false` to always propagate
const items$ = writable<string[]>([], { equal: arrayShallowEqual });
items$.update((prev) => [...prev, "a"]);
```

## 2. Derivations (`derived` vs `computed`)

- **Default to `derived()`** whenever dependencies are fixed (single `Readable`, tuple of `Readable`s, or nullable sources). It declares dependencies statically, avoids dynamic tracking overhead, isolates `compute` from accidental reads, and passes `null`/`undefined` sources through without subscribing.
- **Use `computed()`** for conditional/dynamic dependencies (short-circuit branches, nested `Readable`s) or per-key reactive collection queries (`map.get(k)`, `map.has(k)`, `set.has(v)`).
- Both are lazy and auto-disconnect in a microtask when unobserved. Keep `derived`, `computed`, and `equal` callbacks **pure**. Development builds reject writes, effect registration, disposal of reactive state, and `flush()` inside these callbacks.

```ts
import { computed, derived, reactiveMap, writable } from "embra";

const price$ = writable(10);
const qty$ = writable(2);
const discount$ = writable(0.1);
const cache = reactiveMap<string, number>();

// ✅ Fixed inputs -> derived()
const priceLabel$ = derived(price$, String);
const subtotal$ = derived([price$, qty$], (p, q) => p * q);

// ✅ Dynamic / conditional inputs or per-key collection reads -> computed()
const total$ = computed(() => (subtotal$.value > 0 ? subtotal$.value * (1 - discount$.value) : 0));
const cached$ = computed(() => cache.get("item-1"));
```

Only successful values are published. A dependency can fail during validation before a downstream callback runs. Recovery to an equal value can also skip that callback. For a reactive fallback, return a value at the point of failure.

```ts
const rawText$ = writable("");
const parsed$ = derived(rawText$, (text): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
});
```

## 3. Effects, Scheduling & Untracking

- `watch()` and `source.subscribe()` batch in a **microtask by default** (`sync: false`). Pass `{ sync: true }` for synchronous delivery, or call `flush()` to drain pending sync and async queues (essential in tests).
- `source.subscribe()` delivers immediately by default (`immediate: true`).
- `watch()` and `source.subscribe()` return `detachable` disposers — calling the returned disposer, calling `this.dispose()` inside the callback, or disposing the subscribed source/collection automatically detaches them from containing scopes (`scope`, `scopeOne`, `scopeSet`, `scopeMap`).
- When a `Readable` passed to `until(source, { signal })` is disposed before resolving, its subscription is released while the promise stays pending until `signal` aborts.
- All signal methods (`get`, `set`, `peek`, `update`, `subscribe`, `dispose`) are prototype methods — call them on the signal instance, never detached. Pass a `Readable` directly to `until(ready$)` and use `source.peek()` instead of `untrack(() => source.get())`.

```ts
import { batch, flush, scope, until, untrack, watch, writable } from "embra";

const s = scope();
const count$ = s.use(writable(0));
const step$ = s.use(writable(1));

s.use(
  watch(() => {
    // update() reads count$ untracked (no self-loop) while tracking step$
    count$.update((n) => n + step$.value);
    return () => {
      /* cleanup before next run or dispose */
    };
  }),
);

// Use `function` (not arrow) for `this.dispose()` — auto-detaches from `s`
s.use(
  count$.subscribe(
    function (value) {
      if (value >= 10) {
        this.dispose();
      }
    },
    { sync: true, immediate: false },
  ),
);

batch(() => {
  step$.set(2);
  step$.set(3);
});
flush();

const raw = count$.peek(); // or untrack(() => count$.value)
await until(ready$, { signal: s.signal });
await until(() => count$.value >= 3, { signal: s.signal });
s.dispose();
```

## 4. Reactive Collections

- Pass `collection.$` (not `collection`) to `derived()`, `each()`, and `.subscribe()` for whole-collection updates; use `computed()` for per-key `map.get(k)` / `map.has(k)` / `set.has(v)` tracking.
- Use only the methods declared by `ReactiveMap` and `ReactiveSet`. Other native methods can bypass tracking or change notifications. Use `new Map(map)` or `new Set(set)` for an independent shallow copy.
- `reactiveList` does **not** extend `Array` — use `.get(i)`, `.set(i, v)`, `.length`; never index `list[i]` or mutate `list.array`.
- `onDisposeValue` and `onChanged` fire **synchronously** and must not mutate the source collection (`onChanged` keys may contain duplicates).
- Both start at registration, even within a batch. The `onChanged` array is borrowed for the duration of the callback. Copy it to retain it.
- Re-adding a removed value cancels its pending cleanup for listeners that have yet to receive it.
- If a collection callback throws, the flush continues with remaining values and listeners. Failed deliveries are not replayed in later batches.

```ts
import { computed, derived, reactiveList, reactiveMap, writable } from "embra";

const todos = reactiveList([writable("task 1")]);
const stopCleanup = todos.onDisposeValue((item) => item.dispose());

const count$ = derived(todos.$, (list) => list.length);
const first$ = computed(() => todos.get(0)?.value);

const map = reactiveMap<string, number>();
map.onChanged((keys) => {
  const unique = new Set(keys); // do not mutate `map` here
});
```

## 5. Hard Runtime Contracts

- **Acyclic graph**: dependency cycles throw immediately.
- **Writes survive errors** in a `batch()` body. Sync notifications finish before the first error is rethrown. Async notifications keep their usual timing. Each flush continues after individual failures and rethrows its first error when done.
- **Failed computations retry on the next read.** A failed computation or output equality check preserves the last published value. Dynamic tracking includes the `get()` that threw and drops inputs the run never reached.
- **Each cleanup registration runs at most once.** Failed initial `watch()` and `subscribe()` registrations detach automatically. Effects and subscription callbacks can still call `this.dispose()`.
- **No writes after `dispose()`**: disposed sources retain their last value as frozen readable inputs; writing after disposal throws with the original `dispose()` stack trace in dev.
