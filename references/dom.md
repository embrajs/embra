# Native DOM Views & Bindings (`embra/dom`)

Choose the right layer by where the DOM comes from:

| Scenario                        | Use                                                                                                                |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| **Reactive UI & components**    | `view`, `s.h`, `cls`, `when`, `match`, `each`, `mount` (`viewScope` for `class` widgets)                           |
| **Existing DOM or `s.h` setup** | `bindText`, `bindProp`, `bindAttr`, `bindStyle`, `bindClassToggle`, `bindValue`, `bindChecked`, `listen`, `track*` |
| **Static HTML & SVG**           | `el`, `svg` (zero reactivity/scope overhead; icons, Web Component `constructor()`)                                 |

## 1. Views, Scoped HTML & Classes (`view` / `viewScope` / `s.h` / `cls`)

- **`view((s) => root, options?)`**: builds a self-owning `View<T>` (`{ el, dispose }`) backed by a `ViewScope` (`s`, extending `Scope` and hiding `dispose()`/`flush()`). If `fn` throws, already-registered resources on `s` dispose automatically. If `fn` returns a static `DocumentFragment`, `view()` adopts its nodes so `dispose()` removes them.
- **`viewScope(options?)`**: creates an independently owned `OwnedScope<ViewScope>` for stateful `class` widgets; dispose it in `try / catch` on construction failure and in `dispose()`.
- **Scoped HTML & child adoption (`s.h`)**:
  - `s.h(tag, props?, ...children)` builds a native `HTMLElement` whose bindings and listeners belong to `s`. Always call `s.h` directly on `s` (never destructure).
  - Pass constants or signals to writable properties, `className`, individual `attrs` / `style` entries, and text children. Single `Readable` child binds `node.textContent` directly (`bindText` fast path); mixed or array `Readable` children create dedicated `Text` nodes.
  - Nested child arrays flatten at creation time; `null`/`undefined`/`false` are skipped, `0` and `""` are preserved.
  - Init order: regular props (excluding `value`/`checked`/`setup`), `attrs`, `style`, `on` -> children -> deferred `value` and `checked` -> synchronous `setup(node, s)`.
  - `value` and `checked` props are always **one-way**, even for `Writable` signals; use `setup: (node, s) => s.use(bindValue(node, query$))` or `bindChecked` for two-way editing.
  - `s.h(child)` adopts a child `View` (`Child()`, `when(...)`, `match(...)`, `each(...)`, `new Widget()`) onto `s` and returns its native `child.el` inline (falsy returns `null`).
  - Use `s.use(widget)` when you need instance methods (`const box = s.use(new SearchBox())`, then insert `box.el`).
- **`cls(...inputs)`**: combines strings, nested arrays, and boolean switch maps into a static `string` (all static), guaranteed `Readable<string>` (signal statically guaranteed), or `string | Readable<string>` (lazy `computed`).

```ts
import { derived, writable } from "embra";
import { bindValue, cls, view } from "embra/dom";

export function SearchField() {
  return view((s) => {
    const query$ = s.use(writable(""));
    const empty$ = derived(query$, (q) => q.length === 0);
    const input = s.h("input", {
      type: "search",
      className: cls("input", { empty: empty$ }),
      setup: (node, owner) => owner.use(bindValue(node, query$)),
    });
    return s.h(
      "div",
      input,
      s.h("button", { disabled: empty$, on: { click: () => (query$.set(""), input.focus()) } }, "Clear"),
    );
  });
}
```

## 2. Control Flow & Mounting (`when` / `match` / `each` / `mount` / `isView`)

All three control-flow primitives return `View<DynamicFragment>`. Adopt them inline with `s.h(...)`, and inside each callback always use that callback's own scope (`branch` / `row`), never the outer `s`.

| Primitive                                         | Rebuilds when                                                                     | Updates in place                                                    |
| ------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `when(source$, (s, val$) => ..., fallback?)`      | Present <-> absent (`null \| undefined \| false`; `0` and `""` stay present)      | `val$: Readable<Present<T>>`                                        |
| `match(source$, (s, val) => ...)`                 | `SameValueZero` change of `val` (including `null`/`undefined`)                    | None (receives snapshot `val`)                                      |
| `match(source$, key, cases)`                      | `source$[key]` changes (`SameValueZero`) or source becomes nullish / missing case | Narrowed `data$` signal                                             |
| `each(source$, keyFn, (row, item$, idx$) => ...)` | Key added / removed                                                               | `item$` and `idx$` per key; uses `moveBefore` on connected reorders |

- **`each` rules**: pass `collection.$` for `ReactiveList`/`ReactiveSet`/`ReactiveMap`. Wrap nested control flow in a stable root element (`row.h("li", row.h(when(...)))`).
- **`derived` + `bind*` vs `watch` in dense lists**: Prefer `derived()` + `s.h` / `bind*` for independent bindings, shared store derivations, SSR hydration, or high fan-out equality short-circuiting (e.g. `derived(selected$, (id) => id === row.id)` shields untouched rows from DOM writes). When multiple DOM writes on the same row or widget always update together from the same signals (e.g. formatted text, threshold class, and inline width from `[metric$, factor$]`), combine them in a single `s.use(watch(...))` writing directly to `el()` references instead of creating parallel `derived()` + `bind*()` pairs.
- **`mount(host, target)`**: mounts a `View`, `Node`, or falsy target into `Element | ShadowRoot | DocumentFragment | Comment` (anchor must have a parent node) and returns an idempotent, auto-detaching `Disposer` (supports portals `s.use(mount(document.body, Dialog()))` and React `useEffect(() => mount(ref.current!, App()), [])`).

## 3. Escape Hatch: Enhancing Existing DOM (SSR / Astro / `<template>` / Shadow DOM)

Every `bind*`, `listen`, and `track*` primitive operates directly on an existing native DOM node, returns a `Disposer`, and **never reverts DOM values on disposal**:

- **`bindText(node, value$)`**: `node.textContent` (`Element` or `Text`); skips matching SSR writes; dev throws on mixed/non-text `Element` children.
- **`bindProp(el, key, value$)`**: writable DOM property (`disabled`, `open`, `hidden`, read-only `<input>` / `<option>`, radio groups).
- **`bindAttr(el, name, value$)`**: HTML/SVG attribute (`false`/`null`/`undefined` removes; `true` sets `""`; dev rejects booleans on `aria-*`). Use `bindAttr(progress, "value", percent$)` for `<progress>`.
- **`bindStyle(el, prop, value$)`**: one camelCase CSS property or `--custom-property` (CSS strings only; `null`/`undefined`/`""` clears).
- **`bindClassToggle(el, token, active$)`**: toggles single token or whitespace-separated Tailwind utility group on `el.classList` without clobbering unrelated classes (disjoint token contract).
- **`bindValue(el, value$)` / `bindChecked(el, checked$)`**: strictly `Writable`-backed synchronous two-way bindings with IME protection and `withSetter` snap-back.
- **`listen(target, type, fn, opts?)`**: typed `addEventListener` / `removeEventListener` returning an idempotent, scope-detachable `Disposer` (auto-detaches on early cancel, `{ once: true }` fire, or `{ signal }` abort).
- **`trackFocus(el, onChange)`**: flicker-free subtree focus tracking (including Shadow DOM and slotted descendants).
- **`trackSize(el, onResize, opts?)`**: shared per-`box` `ResizeObserver` forwarding native `ResizeObserverEntry`.
- **`trackPointerDrag(el, { onStart?, onMove, onEnd? })`**: element-scoped pointer drag with `setPointerCapture` (`window` fallback).
- **`trackDragOver(target, { onEnter?, onOver?, onLeave?, onDrop? })`**: nested-safe HTML5 drag-and-drop depth counter.

```ts
import { derived, scope, writable } from "embra";
import { bindClassToggle, bindText, listen, trackFocus } from "embra/dom";

const btn = document.querySelector<HTMLButtonElement>("#counter")!;
const count$ = writable(Number(btn.textContent));
const s = scope([
  bindText(btn, count$),
  bindClassToggle(
    btn,
    "is-high",
    derived(count$, (n) => n > 10),
  ),
  listen(btn, "click", () => count$.update((n) => n + 1)),
  trackFocus(btn, (focused) => btn.toggleAttribute("data-focused", focused)),
]);
```

## 4. Escape Hatch: Static Elements (`el` / `svg`) & Web Components

Use `el(tag, props?, ...children)` and `svg(tag, attrs?, ...children)` for static HTML/SVG trees (icons inside `s.h`, or Web Component `constructor()` Shadow DOM). Zero scope, reactivity, or `innerHTML`.

```ts
import { scope, scopeOne, writable } from "embra";
import { bindText, el, svg } from "embra/dom";

const count$ = writable(0);

class MyCounter extends HTMLElement {
  readonly #conn = scopeOne();
  readonly #label: HTMLSpanElement;

  constructor() {
    super();
    const icon = svg("svg", { viewBox: "0 0 24 24", class: "icon" }, svg("path", { d: "M4 12h16" }));
    this.#label = el("span");
    this.attachShadow({ mode: "open" }).append(el("div", icon, this.#label));
  }

  connectedCallback() {
    this.#conn.use(scope([bindText(this.#label, count$)]));
  }

  disconnectedCallback() {
    this.#conn.flush();
  }
}
```
