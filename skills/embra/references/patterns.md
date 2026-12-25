# Application Patterns (`embra`)

## 1. File Roles (`kebab-case`)

| File Pattern       | Role                                                          | Imports                   |
| ------------------ | ------------------------------------------------------------- | ------------------------- |
| `*.store.ts`       | Reactive state & controllers                                  | `"embra"` only (no DOM)   |
| `*.view.ts`        | UI views returning `View<T>`                                  | `"embra"` + `"embra/dom"` |
| `*.test.{ts,tsx}`  | Unit & integration tests                                      | + `"embra/debug"`         |
| `*.ts` (no suffix) | Static `el`/`svg` helpers, algorithms, types, styles, entries | As needed                 |

Keep static `el()` / `svg()` factories (such as icon helpers) as plain `.ts` files rather than `.view.ts`.

## 2. Choosing Component Encapsulation

- **Pure views (default)**: `view((s) => ...)` in `*.view.ts` whenever the component only takes inputs/callbacks and does not need imperative instance methods.
- **App-internal stateful widgets with methods**: `class` + `viewScope()` + `#private`, implementing `View<T>` (`el` + `dispose`), wrapping constructor setup in `try { ... } catch (err) { this.dispose(); throw err; }`.

```ts
import { type Writable, writable } from "embra";
import { bindValue, type View, viewScope } from "embra/dom";

export class SearchBox implements View<HTMLDivElement> {
  readonly #s = viewScope();
  readonly #query$: Writable<string>;
  readonly #input: HTMLInputElement;
  readonly el: HTMLDivElement;
  readonly dispose = this.#s.dispose;

  constructor(query$?: Writable<string>) {
    try {
      this.#query$ = query$ ?? this.#s.use(writable(""));
      this.#input = this.#s.h("input", {
        type: "search",
        setup: (node, s) => s.use(bindValue(node, this.#query$)),
      });
      this.el = this.#s.h("div", { className: "search-box" }, this.#input);
    } catch (err) {
      this.dispose();
      throw err;
    }
  }

  reset(): void {
    this.#query$.set("");
    this.#input.focus();
  }
}
```

## 3. Deterministic Test Workflow

Every view or store test follows the same loop:

1. Wrap setup, interaction, assertions, and teardown in `trackLeaks(() => { ... })`.
2. Call `flush()` synchronously after signal mutations or DOM events to drain microtask batches deterministically.
3. Unmount / dispose all root views and stores before leaving `trackLeaks`.
4. Assert `expect(report.total).toBe(0)` (and `expect(report.leaks).toEqual([])`).

```ts
import { flush } from "embra";
import { mount } from "embra/dom";
import { formatTree, trackLeaks } from "embra/debug";
import { expect, it } from "vitest";
import { Counter } from "./counter.view";

it("increments and disposes without leaks", () => {
  const report = trackLeaks(() => {
    const host = document.createElement("div");
    const app = Counter();
    const unmount = mount(host, app);

    expect(formatTree(app)).toContain("Counter");
    host.querySelector("button")!.click();
    flush();
    expect(host.querySelector("span")!.textContent).toBe("Count: 1");

    unmount();
    expect(host.childNodes.length).toBe(0);
  });

  expect(report.total).toBe(0);
});
```
