# React Integration (`embra/react`)

`react` and `@types/react` (`>=18.0.0`) are optional peer dependencies — non-React projects pay zero install and bundle cost.

## Hooks & `<Reactive>`

- `useValue`, `useComputedValue`, `useDerivedValue`, and `<Reactive>` default to **`sync: true`** (keeps controlled inputs synchronous). `useWatch` defaults to **`sync: false`** and automatically disposes on unmount.
- `useDerived` / `useComputed` return a stable `Readable<T>` **without** re-rendering the parent component; `useDerivedValue` / `useComputedValue` subscribe and return `T`.
- Follow the same derivation rule as core: prefer `useDerived` / `useDerivedValue` for fixed `Readable` inputs; use `useComputed` / `useComputedValue` for conditional/dynamic dependencies.
- `useValue(source)` passes non-`Readable` inputs through unchanged without subscribing.

```tsx
import type { Readable } from "embra";
import { Reactive, useDerived, useValue, useWatch, useWritable } from "embra/react";

export function Editor({ external$ }: { external$: Readable<string> | string }) {
  const text$ = useWritable("");
  // Stable Readable<number> — parent does NOT re-render when text$ changes
  const length$ = useDerived(text$, (t) => t.length);
  const external = useValue(external$);

  useWatch(() => {
    document.title = `${external}: ${length$.value}`;
  });

  return (
    <div>
      <Reactive>{() => <input value={text$.value} onChange={(e) => text$.set(e.target.value)} />}</Reactive>
      <Reactive>{() => <span>{length$.value} chars</span>}</Reactive>
    </div>
  );
}
```

## Hosting `embra/dom` Views Inside React

`mount()` returns an idempotent `Disposer` directly compatible with React `useEffect` (including StrictMode remounts):

```tsx
import { useEffect, useRef } from "react";
import { mount } from "embra/dom";
import { App } from "./app.view";

export function EmbraHost() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => (ref.current ? mount(ref.current, App()) : undefined), []);
  return <div ref={ref} />;
}
```
