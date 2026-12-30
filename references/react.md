# React (`embra/react`)

`react` and `@types/react` (18+) are optional peer dependencies.

| Goal                            | Fixed sources     | Conditional reads or collection keys |
| ------------------------------- | ----------------- | ------------------------------------ |
| Pass a `Readable<T>` to a child | `useDerived`      | `useComputed`                        |
| Render `T` in this component    | `useDerivedValue` | `useComputedValue`                   |

`useValue(source)` subscribes to an existing signal and passes plain values through. `<Reactive>` limits signal-driven renders to its children. Render subscriptions default to `sync: true`.

## Deriving Signals & Values

Pass callbacks inline. Embra automatically uses the latest callback on each run.

Keep `sources` and `deps` the same length across renders. React compares each entry with `Object.is`.

For `useComputed` and `useWatch`, list React dependencies in `deps` as you would with `useEffect`, including signals and collections passed as props. Embra automatically tracks their value changes. Omit stable locals such as `useWritable()` and module stores.

- **`useDerived`** takes signals as explicit sources. Use `null` or `undefined` for an optional source. Pass `collection.$` to track a whole collection.
- **`useComputed`** tracks the signals and collection keys it reads. Changing a dependency creates a new signal.
- **`useDerivedValue` / `useComputedValue`** subscribe the component directly and use the current render's props.

```tsx
import type { Readable } from "embra";
import { useDerivedValue } from "embra/react";

export function Total({ quantity$, price }: { quantity$: Readable<number>; price: number }) {
  const total = useDerivedValue(quantity$, (quantity) => quantity * price);
  return <output>{total}</output>;
}
```

With signal inputs, pass the derived `Readable` to `<Reactive>` or a memoized child so only the consumer re-renders:

```tsx
import type { Readable, ReadonlyReactiveMap } from "embra";
import { Reactive, useComputed, useDerived, useWritable } from "embra/react";

export function CartLine({
  price$,
  stock,
  sku,
  maxQuantity,
}: {
  price$: Readable<number>;
  stock: ReadonlyReactiveMap<string, number>;
  sku: string;
  maxQuantity: number;
}) {
  const quantity$ = useWritable(1);
  const total$ = useDerived([quantity$, price$], (quantity, price) => quantity * price);
  // Both `stock` and `sku` come from props; include `stock` in case the caller swaps instances.
  const available$ = useComputed(() => stock.get(sku) ?? 0, [stock, sku]);
  // `quantity$` is a stable local signal; only the `maxQuantity` prop belongs in `deps`.
  const atLimit$ = useComputed(() => quantity$.get() >= maxQuantity, [maxQuantity]);

  return (
    <div>
      <Reactive>
        {() => (
          <button disabled={atLimit$.get()} onClick={() => quantity$.update((n) => n + 1)}>
            Add one
          </button>
        )}
      </Reactive>
      <output>
        <Reactive>{total$}</Reactive> (<Reactive>{available$}</Reactive> in stock)
      </output>
    </div>
  );
}
```

When items enter or leave the cart, pass the new array as one React dependency. `useComputed` tracks each price it reads.

```ts
import type { Readable } from "embra";
import { useComputed } from "embra/react";

export function useCartTotal(prices: readonly Readable<number>[]) {
  return useComputed(() => prices.reduce((sum, price$) => sum + price$.get(), 0), [prices]);
}
```

## Reactive Effects (`useWatch`)

`useWatch` starts a `watch` in React's `useEffect` and disposes it on unmount (`sync: false` by default). Signal reads drive reruns using the latest committed callback. List React inputs in a fixed-length `deps` array to restart the watch when they change. With `deps` omitted, only `sync` restarts it.

```ts
import type { Readable } from "embra";
import { useWatch } from "embra/react";

export function usePlaybackReport(
  trackId: string,
  position$: Readable<number>,
  report: (trackId: string, seconds: number) => void,
) {
  useWatch(() => {
    report(trackId, position$.get());
  }, [trackId, position$]);
}
```

- Switching `trackId` or replacing `position$` restarts the watch and reports the current position.
- Updating `position$`'s value reruns the watch in a microtask by default (`sync: false`) without restarting it.
- Changing only `report` supplies the new callback for the next run without restarting.

## Hosting `embra/dom` Views

Return the disposer from `mount()` as the `useEffect` cleanup:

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
