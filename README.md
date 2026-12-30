<div align="center">

<img width="128" src="https://raw.githubusercontent.com/embrajs/embra/main/assets/logo.svg" alt="embra">

# embra

Fine-grained reactive runtime with explicit lifecycle scopes, native DOM views, and React bindings.

[![Docs](https://img.shields.io/badge/Docs-read-%23fdf9f5)](https://embrajs.github.io/embra)
[![Build Status](https://github.com/embrajs/embra/actions/workflows/build.yml/badge.svg)](https://github.com/embrajs/embra/actions/workflows/build.yml)
[![npm-version](https://img.shields.io/npm/v/embra.svg)](https://www.npmjs.com/package/embra)
[![Coverage Status](https://embrajs.github.io/embra/coverage-badges/embra.svg)](https://embrajs.github.io/embra/coverage/)

</div>

## Features

- **Explicit lifecycle scopes everywhere**: Group timers, event listeners, subscriptions, signals, and child views into composable scopes with deterministic LIFO teardown and built-in `AbortSignal` support.
- **Fine-grained reactivity without proxy magic**: State boundaries stay visible in plain TypeScript through read-only and writable signals, lazy static or dynamic derivations, and reactive collections—never hidden behind `Proxy` traps.
- **Native DOM views with zero virtual DOM**: Build real HTML and SVG trees with scoped bindings, stable branches, and keyed list reconciliation directly on browser primitives, or enhance existing SSR and Web Component DOM incrementally.
- **Zero-cost ownership boundaries**: Separate resource creators from consumers at the type level without runtime wrapper objects, while automatically detaching early-disposed effects and timers from parent scopes.
- **Full-stack core with optional React bridge**: Run the exact same state and lifecycle layer across Node, Workers, Electron, and browsers, and subscribe from React components when needed.
- **Deterministic debugging and leak detection**: Inspect scope trees and reactive dependency graphs, record plain-text timelines, and catch undisposed scopes or dangling effects in tests with zero production overhead.

<table>
  <tr>
    <td align="center" width="33%">
      <img width="48" src="https://raw.githubusercontent.com/embrajs/embra/main/assets/disposable.svg" alt="Scopes"><br>
      <strong>Scopes</strong><br>
      <sub>Explicit LIFO cleanup, AbortSignal, and zero-closure detachment</sub>
    </td>
    <td align="center" width="33%">
      <img
        width="48"
        src="https://raw.githubusercontent.com/embrajs/embra/main/assets/reactivity.svg"
        alt="Reactivity"
      ><br>
      <strong>Reactivity</strong><br>
      <sub>Lazy signals, static/dynamic derivations, and reactive collections</sub>
    </td>
    <td align="center" width="33%">
      <img width="48" src="https://raw.githubusercontent.com/embrajs/embra/main/assets/event.svg" alt="Events"><br>
      <strong>Events</strong><br>
      <sub>Typed channels, scoped subscriptions, and lazy upstream bridges</sub>
    </td>
  </tr>
</table>

## Benchmarks

Embra prioritizes API ergonomics and runtime safety, while still optimizing for leading performance and minimal overhead. The chart below compares speed, bundle size, memory, and verified capabilities.

<a href="https://github.com/embrajs/benchmarks">
  <img
    alt="Reactivity, Events, and DOM Benchmarks"
    src="https://raw.githubusercontent.com/embrajs/benchmarks/main/assets/embra-benchmarks.svg"
    width="960"
  >
</a>

Full tables, methodology, and source code are in [embrajs/benchmarks](https://github.com/embrajs/benchmarks).

## Install

```sh
npm add embra
```

| Entry Point   | Purpose                                                                                                                                                                                                                                                                                                                                                                |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `embra`       | Runtime-agnostic core: scopes (`scope`, `scopeOne`, `scopeSet`, `scopeMap`, `AbstractScope`, `detachable`, `DETACHED_DISPOSER`, `timeout`, `interval`, `dispose`), events (`event`, `emitter`, `remit`), and reactivity (`writable`, `derived`, `computed`, `withSetter`, `watch`, `until`, `batch`, `flush`, `untrack`, `reactiveList`, `reactiveMap`, `reactiveSet`) |
| `embra/dom`   | Native DOM views (`view`, `viewScope`, `cls`, `when`, `match`, `each`, `mount`, `isView`), bindings (`bindText`, `bindProp`, `bindAttr`, `bindStyle`, `bindClassToggle`, `bindValue`, `bindChecked`), events/observers (`listen`, `trackFocus`, `trackSize`, `trackPointerDrag`, `trackDragOver`), and static builders (`el`, `svg`)                                   |
| `embra/react` | React hooks (`useWritable`, `useDerived`, `useDerivedValue`, `useComputed`, `useComputedValue`, `useValue`, `useWatch`) and `<Reactive>` (`react >= 18` optional peer)                                                                                                                                                                                                 |
| `embra/debug` | Unified scope & reactive graph inspection (`inspect`, `formatTree`), leak tracking (`trackLeaks`), and live tracing (`spy`, `record`)                                                                                                                                                                                                                                  |

### For AI Agents

- Install the Agent Skill:

  ```sh
  npx skills add embrajs/embra
  ```

- Or read the plain-text index [llms.txt](https://embrajs.github.io/embra/llms.txt) (also bundled at `node_modules/embra/llms.txt` alongside `skills/embra/references/`).

## Usage

### Quick Start

The default `"embra"` entry is runtime-agnostic. State, derivations, typed events, and explicit lifecycle scopes run identically across Node, Workers, Electron, and browsers:

```ts
import { derived, event, type Readable, type ReadonlyEventChannel, scope, watch, writable } from "embra";

function createCounter(limit = 10) {
  const s = scope();
  const count$ = s.use(writable(0));
  const full$ = derived(count$, (n) => n >= limit);
  const limitReached = s.use(event<number>());

  return {
    count$: count$ as Readable<number>,
    full$: full$ as Readable<boolean>,
    limitReached: limitReached as ReadonlyEventChannel<number>,
    increment() {
      const next = count$.peek() + 1;
      if (next > limit) return;
      count$.set(next);
      if (next === limit) limitReached.emit(next);
    },
    dispose: s.dispose,
  };
}

const app = scope();
const counter = app.use(createCounter(2));

app.use(watch(() => console.log("count:", counter.count$.value, "full:", counter.full$.value)));
app.use(counter.limitReached.on((n) => console.log("limit reached:", n), { once: true }));

counter.increment();
counter.increment();

// Call app.dispose() when done to tear down the counter, signals, watcher, and listeners in LIFO order.
```

### Scopes & Reactivity (`embra`)

Use `derived()` for fixed dependencies, `computed()` for conditional or dynamic reads, and `batch()` with scoped timers for predictable updates and cleanup:

```ts
import { batch, computed, derived, scope, timeout, watch, writable } from "embra";

const s = scope();
const first$ = s.use(writable("Ada"));
const last$ = s.use(writable("Lovelace"));
const formal$ = s.use(writable(true));

const full$ = derived([first$, last$], (f, l) => `${f} ${l}`);
const greeting$ = computed(() => `Hello, ${formal$.value ? full$.value : first$.value}!`);

// Effects and timers detach from `s` automatically if cancelled or completed early
s.use(
  watch(() => {
    console.log(greeting$.value);
  }),
);
s.use(timeout(() => formal$.set(false), 1000));

batch(() => {
  first$.set("Grace");
  last$.set("Hopper");
});

// Call s.dispose() when done to release all managed signals, watchers, and pending timers in LIFO order.
```

Four scope primitives cover every lifecycle pattern:

- `scope()`: ordered LIFO stack (plus `AbstractScope` for custom domain scopes).
- `scopeOne()`: single replaceable slot (disposes previous resource before storing the next).
- `scopeMap<K>()`: keyed refreshable map (disposes previous entry when a key is replaced).
- `scopeSet()`: deduplicated set supporting targeted `remove(item)` and `flush(item)`.

Every scope accepts cleanup functions `() => void`, `{ dispose() }`, TC39 `{ [Symbol.dispose]() }` objects, and raw values via `adopt(value, cleanup)`. `watch()`, `source.subscribe()`, and event subscriptions participate in zero-closure reverse detachment so early disposal or `{ once: true }` firing immediately removes them from containing scopes.

### Events & Lazy Bridging (`embra`)

Use `event()` for single-channel notifications, `emitter()` for typed multi-channel events with `onAny`, and `remit()` for lazy `0 -> 1` / `1 -> 0` upstream bridges with automatic `AbortSignal` cancellation:

```ts
import { emitter, event, remit, scope, until } from "embra";

const s = scope();
const onSave = s.use(event<string>());
s.use(onSave.on((id) => console.log("saved:", id)));
s.use(onSave.on((id) => console.log("first save:", id), { once: true }));
onSave.emit("doc-1");

const bus = s.use(emitter<{ ready: void; message: string }>());
s.use(bus.onAny(({ event, data }) => console.log(event, data)));

// Activates on first listener, aborts ctx.signal and disposes cleanup on last unsubscribe or bus.dispose()
remit(bus, "message", async (emit, ctx) => {
  const conn = await until(connection$, { signal: ctx.signal });
  return conn.onMessage(emit);
});
```

### Native DOM Views & Control Flow (`embra/dom`)

Inside `view((s) => ...)`, use `s.h` for scoped HTML elements and child `View` adoption, and `when` / `match` / `each` for fine-grained control flow:

```ts
import { derived, writable } from "embra";
import { bindValue, each, match, mount, view, when } from "embra/dom";

type Status = { state: "loading" } | { state: "ready"; items: { id: number; title: string }[] };

function TaskApp() {
  return view((s) => {
    const query$ = s.use(writable(""));
    const status$ = s.use(writable<Status>({ state: "ready", items: [{ id: 1, title: "Ship embra" }] }));

    return s.h(
      "main",
      s.h("input", {
        type: "search",
        placeholder: "Filter…",
        setup: (node, owner) => owner.use(bindValue(node, query$)),
      }),
      s.h(
        match(status$, "state", {
          loading: (b) => b.h("p", "Loading…"),
          ready: (b, data$) =>
            b.h(
              "ul",
              b.h(
                each(
                  derived(data$, (d) => d.items),
                  (item) => item.id,
                  (row, item$) =>
                    row.h(
                      "li",
                      derived(item$, (i) => i.title),
                    ),
                ),
              ),
            ),
        }),
      ),
      s.h(
        when(
          derived(query$, (q) => q || null),
          (b, q$) => b.h("p", "Filtering: ", q$),
        ),
      ),
    );
  });
}

const unmount = mount(document.body, TaskApp());
// Call unmount() to remove DOM and dispose every signal, binding, and listener.
```

For existing DOM (SSR, Astro, `<template>`, Web Components), attach `bindText`, `bindProp`, `bindAttr`, `bindStyle`, `bindClassToggle`, `bindValue`, `bindChecked`, `listen`, and `track*` directly, or build static HTML/SVG trees with `el` and `svg`.

### React Integration (`embra/react`)

Read an existing signal with `useValue` or create a local one with `useWritable`. For a calculation with fixed inputs, pass signals and props together to `useDerivedValue`. For conditional reads or collection keys, use `useComputedValue` with a list of React dependencies.

```tsx
import { reactiveMap } from "embra";
import { useComputedValue, useDerivedValue, useWritable } from "embra/react";

const stock = reactiveMap([
  ["tea", 12],
  ["coffee", 6],
]);

function CartLine({ sku, price }: { sku: string; price: number }) {
  const quantity$ = useWritable(1);
  const total = useDerivedValue([quantity$, price], (qty, unitPrice) => qty * unitPrice);
  const canAdd = useComputedValue(() => quantity$.get() < (stock.get(sku) ?? 0), [sku]);

  return (
    <div>
      <button disabled={!canAdd} onClick={() => quantity$.update((n) => n + 1)}>
        Add one
      </button>
      <output>{total}</output>
    </div>
  );
}
```

`[sku]` tells React when to recalculate `canAdd` for a different product. Embra tracks `quantity$` and the selected stock entry. Pass `[]` to `useComputedValue` when all React inputs are stable.

To limit updates to part of the UI, pass a signal from `useDerived` or `useComputed` to a child or `<Reactive>`. The [React guide](./skills/embra/references/react.md) also covers `useWatch` and mounting `embra/dom` views.

### Unified Debugging (`embra/debug`)

`inspect` and `formatTree` work across scopes, `View`s, signals, and reactive collections; `trackLeaks` catches both undisposed scopes and unowned active `watch` / `subscribe` effects:

```ts
import { derived, flush, scope, writable } from "embra";
import { formatTree, inspect, record, trackLeaks } from "embra/debug";

const report = trackLeaks(() => {
  const s = scope({ name: "Demo" });
  const a$ = s.use(writable(1, { name: "a" }));
  const b$ = derived(a$, (n) => n * 2, { name: "b" });

  console.log(formatTree(s));
  console.log(formatTree(b$));

  const rec = record(() => {
    a$.set(2);
    flush();
  });
  console.log(inspect(b$), rec.text);

  s.dispose();
});

console.log(report.total, report.text); // 0, "No leaks."
```

## Design Contracts

- **Explicit signals, zero implicit magic**: No `Proxy`, no `() => T` binding thunks, no implicit `number -> px` CSS conversion, and no top-down `scope` drilling.
- **Zero-cost type boundaries**: `Owned<T>` and `OwnedScope<T>` restrict disposal to creators; passing `Readable<T>`, `Writable<T>`, or `Scope` hides `dispose()` with zero runtime wrapper overhead.
- **Strict one-way vs. two-way forms**: `s.h` `value` / `checked` props are always one-way; `bindValue` and `bindChecked` require `Writable` so read-only boundaries cannot be mutated silently.
- **Deterministic tests & fail-fast dev guards**: Writes batch in a microtask by default (`flush()` drains synchronously in tests); cycles, writes after disposal, duplicate `each` keys, and post-setup scope leaks fail loudly in development builds and prune cleanly in production.

## Documentation

Full API documentation is available at [embrajs.github.io/embra](https://embrajs.github.io/embra).

## License

MIT @ [embrajs](https://github.com/embrajs)
