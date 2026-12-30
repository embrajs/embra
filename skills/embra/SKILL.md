---

name: embra
description: Build full-stack reactive state, explicit lifecycle scopes, native DOM UIs, and React integrations with embra (core, /dom, /react, /debug). Use when creating stores, views, control flow, scoped cleanups, enhancing existing DOM, or writing leak-checked tests.
---

# embra

For exact TypeScript signatures and JSDoc, read `node_modules/embra/dist/{index,dom,react,debug}.d.mts`.

**Not provided** (do not invent or assume): no virtual DOM, no JSX or custom compiler, no `Proxy`, no `() => T` reactive binding thunks (derive explicitly with `derived()` / `computed()`), no `computed({ get, set })` overload (use `withSetter()`), no standalone `h` / `createH` / `ref` / `bindClass`, no 2-arg object-map `match(val$, { a, b })`, no implicit `number -> px` CSS conversion (pass CSS strings), no implicit global `currentScope` stack, no top-down `scope` drilling, no `innerHTML` / `outerHTML`, no `AsyncDisposableStack`, no `[Symbol.dispose]` emitted on Embra scopes, events, or views (Embra _accepts_ external TC39 `Disposable` inputs, but does not emit `[Symbol.dispose]`), no `event.once()` / `event.off()` / `onError` / `ANY` symbol (use `on(fn, { once: true })`, the returned `Disposer`, and `emitter.onAny()`).

## Official Golden Path

Use one clear separation across application code:

- **State & business logic (`*.store.ts`, backend services, shared modules)** import **only from `"embra"`** (zero DOM types or browser globals).
- **UI views (`*.view.ts`)** import from `"embra"` + `"embra/dom"`, building native DOM via `view((s) => s.h(...))` and adopting child `View`s inline via `s.h(Child())`.
- **React components (`*.tsx`)** use [`embra/react`](references/react.md). Render fixed inputs with `useDerivedValue([quantity$, price], compute)` or dynamic reads with `useComputedValue(compute, deps)` (`[]` for stable inputs). Use `useDerived` / `useComputed` to pass signals to children and `useWatch` for effects.
- **Tests (`*.test.ts`)** import from `"embra"`, `"embra/dom"`, and `"embra/debug"`, calling `flush()` after writes and asserting `trackLeaks(...).total === 0`.

### Minimal Golden-Path Example

```ts
// counter.store.ts — runtime-agnostic, imports only "embra"
import { derived, type Readable, scope, writable } from "embra";

export function createCounterStore(initial = 0) {
  const s = scope();
  const count$ = s.use(writable(initial));
  const atLimit$ = derived(count$, (n) => n >= 10);

  return {
    count$: count$ as Readable<number>,
    atLimit$,
    inc: () => count$.update((n) => Math.min(10, n + 1)),
    reset: () => count$.set(initial),
    dispose: s.dispose,
  };
}
```

```ts
// counter.view.ts — UI view importing "embra/dom"
import { cls, mount, view } from "embra/dom";
import { createCounterStore } from "./counter.store";

export function Counter() {
  return view((s) => {
    const store = s.use(createCounterStore());
    return s.h(
      "div",
      { className: cls("counter", { full: store.atLimit$ }) },
      s.h("span", "Count: ", store.count$),
      s.h("button", { disabled: store.atLimit$, on: { click: store.inc } }, "+1"),
    );
  });
}

const unmount = mount(document.body, Counter());
```

## Entry Points

| Entry Point   | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `embra`       | Scopes (`scope`, `scopeOne`, `scopeSet`, `scopeMap`, `AbstractScope`, `detachable`, `detach`, `toDetachable`, `DETACHED_DISPOSER`, `timeout`, `interval`, `dispose`, `isDisposable`) + Events (`event`, `emitter`, `remit`) + Reactivity (`writable`, `derived`, `computed`, `withSetter`, `watch`, `until`, `batch`, `flush`, `untrack`, `isReadable`, `isWritable`, `arrayShallowEqual`, `reactiveList`, `reactiveMap`, `reactiveSet`) |
| `embra/dom`   | Views & control flow (`view`, `viewScope`, `cls`, `when`, `match`, `each`, `mount`, `isView`), bindings (`bindText`, `bindProp`, `bindAttr`, `bindStyle`, `bindClassToggle`, `bindValue`, `bindChecked`), events/observers (`listen`, `trackFocus`, `trackSize`, `trackPointerDrag`, `trackDragOver`), and static elements (`el`, `svg`)                                                                                                 |
| `embra/react` | React hooks (`useWritable`, `useDerived`, `useDerivedValue`, `useComputed`, `useComputedValue`, `useValue`, `useWatch`) and `<Reactive>`                                                                                                                                                                                                                                                                                                 |
| `embra/debug` | Unified `inspect` / `formatTree` (scopes, `View`s, signals, collections, effects), `trackLeaks` (sync, async, and stateful with ownership `exclude`), `spy`, and `record`                                                                                                                                                                                                                                                                |

## Core Rules (Always Apply)

1. **Default to `derived()` for fixed inputs; use `computed()` only for conditional/dynamic reads or per-key collection queries (`map.get(k)`, `set.has(v)`).** Both are lazy and auto-disconnect when unobserved; neither needs `s.use()` unless you want manual early disposal.
2. **Use `s.use(...)` for owned state (`writable`, reactive collections, `event`, `emitter`), child scopes/`View`s, watchers, subscriptions, listeners, and timers.** Child scopes/`View`s, `watch()`, `source.subscribe()` (including on source/collection `dispose()`), `event.on()`, `emitter.on()`, `emitter.onAny()`, `remit()`, `timeout()`, `interval()`, `listen()` (including `{ once: true }` and `{ signal }`), `mount()`, and dev `spy()` auto-detach from containing scopes if disposed or completed early.
3. **Always call `s.h` directly on its scope (`s.h("div", ...)`), never destructured.** Adopt every child `View` immediately with `s.h(Child())` or `s.use(widget)` (never pass raw `View`s or uninvoked component functions as children).
4. **Form `value` and `checked` props in `s.h` are one-way.** For two-way controlled inputs, use `setup: (node, s) => s.use(bindValue(node, text$))` or `bindChecked`.
5. **Inside `when` / `match` / `each`, always use that callback's own scope (`branch` / `row`), never the outer `s`.** Pass `collection.$` to `each()` and `derived()`.
6. **Omit redundant `{ name }` in `scope()` / `viewScope()` / `view()` inside named classes or functions** — dev mode infers the enclosing name automatically.
7. **In tests, call `flush()` after writes and verify zero leaks with `trackLeaks()`.**

## Reference Guides (Read Only What Applies)

Load only the specific reference guide needed for your current task:

| When working on…                                                                                               | Read                                                 |
| -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Scopes (`scope` / `scopeOne` / `scopeMap` / `scopeSet`), `detachable`, timers, `AbstractScope`                 | [references/scopes.md](references/scopes.md)         |
| Events (`event`, `emitter`, `remit`), `onAny`, `{ once: true }`, lazy async bridging                           | [references/events.md](references/events.md)         |
| Signals, `derived` vs `computed`, `withSetter`, `watch`, `until`, `batch`, collections                         | [references/reactivity.md](references/reactivity.md) |
| `view`, `s.h`, `cls`, `when`/`match`/`each`/`mount`, SSR `bind*`/`listen`/`track*`, `el`/`svg`, Web Components | [references/dom.md](references/dom.md)               |
| Integrating `"embra"` state or `embra/dom` views with React (`embra/react`)                                    | [references/react.md](references/react.md)           |
| `inspect`, `formatTree`, `trackLeaks`, `spy`, `record`                                                         | [references/debug.md](references/debug.md)           |
| App structure (`*.store.ts` / `*.view.ts`), component patterns (`view` vs `class`), test workflow              | [references/patterns.md](references/patterns.md)     |
