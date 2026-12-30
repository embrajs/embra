# React (`embra/react`)

`react` and `@types/react` (18+) are optional peer dependencies.

Read a signal with `useValue(source)`. Plain values pass through unchanged. `useWritable(initial)` creates a local signal that persists across renders.

| Goal                     | Fixed inputs                        | Conditional reads or collection keys |
| ------------------------ | ----------------------------------- | ------------------------------------ |
| Render a value here      | `useDerivedValue(sources, compute)` | `useComputedValue(compute, deps)`    |
| Pass a signal to a child | `useDerived(sources, compute)`      | `useComputed(compute, deps?)`        |

## Declaring inputs

- **`sources`** accepts one signal or a list of signals and plain values. The callback receives each signal's value and each plain input in order. Use `null` or `undefined` for an optional source and `collection.$` for whole-collection updates.
- **`deps`** lists changing React inputs, including signals and collections passed as props. Embra tracks the signal values and collection keys read by the callback. For stable local signals and module stores, pass `[]` to `useComputedValue`. You can omit `deps` from `useComputed` and `useWatch` in this case.

Keep each list the same length across renders. Entries are compared by position with `Object.is`.

## Rendering a value

Value hooks apply new inputs during render and subscribe to signal updates with `sync: true` by default.

```ts
import { arrayShallowEqual, type Readable, type ReadonlyReactiveMap } from "embra";
import { useComputedValue, useDerivedValue } from "embra/react";

export function useMatches(products$: Readable<string[]>, query: string) {
  return useDerivedValue([products$, query], (items, text) => items.filter((item) => item.includes(text)), {
    equal: arrayShallowEqual,
  });
}

export function useStock(stock: ReadonlyReactiveMap<string, number>, sku: string) {
  return useComputedValue(() => stock.get(sku) ?? 0, [stock, sku]);
}
```

When `products$` updates, `arrayShallowEqual` preserves the previous array if the matches are unchanged. When `sku` changes, `useStock` starts tracking the new key during render.

## Passing a signal to a child

Use `useDerived` or `useComputed` to pass a lazy `Readable` to a child or `<Reactive>`. Here, changing the quantity re-renders only the total.

```tsx
import { Reactive, useDerived, useWritable } from "embra/react";

export function CartLine({ price }: { price: number }) {
  const quantity$ = useWritable(1);
  const total$ = useDerived([quantity$, price], (qty, unitPrice) => qty * unitPrice);

  return (
    <div>
      <button onClick={() => quantity$.update((n) => n + 1)}>Add one</button>
      <output>
        <Reactive>{total$}</Reactive>
      </output>
    </div>
  );
}
```

Changes to plain inputs reach the same signal in a layout effect. Use `useDerivedValue` or `useComputedValue` when rendering the value in the same component.

For a variable number of signals, pass the array as one React dependency. `useComputed` tracks each price it reads.

```ts
import type { Readable } from "embra";
import { useComputed } from "embra/react";

export function useCartTotal(prices: readonly Readable<number>[]) {
  return useComputed(() => prices.reduce((sum, price$) => sum + price$.get(), 0), [prices]);
}
```

## Running an effect

`useWatch` starts a watch in `useEffect` and disposes it on unmount. Signal updates rerun the latest committed callback in a microtask by default. Changing a listed dependency or `sync` restarts the watch.

```ts
import type { Readable } from "embra";
import { useWatch } from "embra/react";

export function usePageTitle(title: string, unread$: Readable<number>) {
  useWatch(() => {
    document.title = `${title} (${unread$.get()})`;
  }, [title, unread$]);
}
```

## Hosting an `embra/dom` view

Return the disposer from `mount()` as the `useEffect` cleanup.

```tsx
import { useEffect, useRef } from "react";
import { mount, view } from "embra/dom";

export function EmbraHost() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!ref.current) return;
    const greeting = view((s) => s.h("p", "Hello"));
    return mount(ref.current, greeting);
  }, []);
  return <div ref={ref} />;
}
```
