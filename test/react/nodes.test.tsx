// @vitest-environment jsdom

import { act, cleanup, render, renderHook } from "@testing-library/react";
import { isWritable, type Readable, reactiveMap, writable } from "embra";
import { inspect } from "embra/debug";
import { useComputed, useComputedValue, useDerived, useValue, useWritable } from "embra/react";
import { memo, StrictMode, Suspense, startTransition } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(cleanup);

describe("local node hooks (useWritable, useComputed, useDerived)", () => {
  it("useWritable returns a stable Writable that does not re-render its owner component", () => {
    const parentRender = vi.fn();
    const childRender = vi.fn();

    const Child = memo(function Child({ count$ }: { count$: Readable<number> }) {
      childRender();
      return <span>{useValue(count$)}</span>;
    });

    let externalSet!: (v: number) => void;
    function Parent() {
      parentRender();
      const count$ = useWritable(1, { name: "localCount" });
      expect(isWritable(count$)).toBe(true);
      externalSet = (v) => count$.set(v);
      return <Child count$={count$} />;
    }

    const { container, rerender } = render(<Parent />, { wrapper: StrictMode });
    expect(container.textContent).toBe("1");
    const initialParentCalls = parentRender.mock.calls.length;
    const initialChildCalls = childRender.mock.calls.length;

    act(() => externalSet(5));
    expect(container.textContent).toBe("5");
    expect(parentRender).toHaveBeenCalledTimes(initialParentCalls);
    expect(childRender.mock.calls.length).toBeGreaterThan(initialChildCalls);

    rerender(<Parent />);
    expect(container.textContent).toBe("5");
  });

  it("useComputed returns a stable Readable, uses latest committed compute, and disconnects on unmount", () => {
    const a$ = writable(2);
    const parentRender = vi.fn();

    const { result, rerender, unmount } = renderHook(
      ({ factor }) => {
        parentRender();
        return useComputed(() => a$.value * factor, { name: "comp", equal: Object.is });
      },
      { initialProps: { factor: 3 }, wrapper: StrictMode },
    );

    const node = result.current;
    expect(node.get()).toBe(6);
    expect(inspect(node)?.deps).toEqual([a$]);

    // Subscribe downstream to keep upstream active
    const subHook = renderHook(() => useValue(node));
    expect(subHook.result.current).toBe(6);

    rerender({ factor: 10 });
    expect(result.current).toBe(node);
    expect(subHook.result.current).toBe(6);
    // Downstream re-evaluation uses latest committed factor
    act(() => a$.set(4));
    expect(subHook.result.current).toBe(40);

    subHook.unmount();
    unmount();
  });

  it("useDerived supports single and array sources, stable node reference, and StrictMode", () => {
    const a$ = writable(1);
    const b$ = writable(2);

    const singleHook = renderHook(
      ({ offset }) => useDerived(a$, (v) => v + offset, { name: "single", equal: Object.is }),
      { initialProps: { offset: 10 }, wrapper: StrictMode },
    );

    const firstSingle = singleHook.result.current;
    expect(firstSingle.get()).toBe(11);

    singleHook.rerender({ offset: 20 });
    expect(singleHook.result.current).toBe(firstSingle);
    expect(firstSingle.get()).toBe(11);
    act(() => a$.set(5));
    expect(firstSingle.get()).toBe(25);

    const multiHook = renderHook(({ sources }) => useDerived(sources, (x, y) => x + y), {
      initialProps: { sources: [a$, b$] as const },
      wrapper: StrictMode,
    });

    const firstMulti = multiHook.result.current;
    expect(firstMulti.get()).toBe(7);
    expect(inspect(firstMulti)?.staticDeps).toEqual([a$, b$]);

    // Re-render with new array of identical Readables keeps same derived node
    multiHook.rerender({ sources: [a$, b$] as const });
    expect(multiHook.result.current).toBe(firstMulti);

    // Changing source replaces derived node cleanly
    const c$ = writable(100);
    multiHook.rerender({ sources: [a$, c$] as const });
    expect(multiHook.result.current).not.toBe(firstMulti);
    expect(multiHook.result.current.get()).toBe(105);

    const optionalHook = renderHook(
      ({ maybe }: { maybe: Readable<number> | undefined | null }) =>
        useDerived([a$, maybe] as const, (x, y) => x + (y ?? 0)),
      { initialProps: { maybe: undefined as Readable<number> | undefined | null }, wrapper: StrictMode },
    );
    const firstOptional = optionalHook.result.current;
    expect(firstOptional.get()).toBe(5);

    optionalHook.rerender({ maybe: undefined });
    expect(optionalHook.result.current).toBe(firstOptional);

    optionalHook.rerender({ maybe: b$ });
    expect(optionalHook.result.current).not.toBe(firstOptional);
    expect(optionalHook.result.current.get()).toBe(7);

    optionalHook.rerender({ maybe: null });
    expect(optionalHook.result.current.get()).toBe(5);
  });

  it("keeps a missing single source and an empty dependency list free of extra signals", () => {
    const hook = renderHook(() => {
      const optional = useDerived(undefined, (value) => value ?? 7);
      const fixed = useComputed(() => 10, []);
      return { optional, fixed };
    });
    expect(hook.result.current.optional.get()).toBe(7);
    expect(inspect(hook.result.current.optional)?.staticDeps).toEqual([]);
    expect(hook.result.current.fixed.get()).toBe(10);
    expect(inspect(hook.result.current.fixed)?.deps).toEqual([]);
  });

  it("commits changed plain inputs together without replacing the signal or its subscription", () => {
    const qty$ = writable(2);
    const hook = renderHook(
      ({ price, tax, label }) => useDerived([qty$, price, tax], (qty, unit, extra) => label + (qty * unit + extra)),
      { initialProps: { price: 3, tax: 1, label: "A" }, wrapper: StrictMode },
    );
    const total$ = hook.result.current;
    const subscribe = vi.spyOn(total$, "subscribe");
    const child = renderHook((total: Readable<string>) => useValue(total), { initialProps: total$ });
    const seen: string[] = [];
    const stop = total$.subscribe(
      (v) => {
        seen.push(v);
      },
      { sync: true },
    );
    hook.rerender({ price: 4, tax: 2, label: "B" });
    expect(hook.result.current).toBe(total$);
    child.rerender(hook.result.current);
    expect(child.result.current).toBe("B10");
    hook.rerender({ price: 4, tax: 2, label: "C" });
    act(() => qty$.set(3));
    expect(child.result.current).toBe("C14");
    expect(seen).toEqual(["A7", "B10", "C14"]);
    expect(subscribe).toHaveBeenCalledTimes(2);
    stop();
  });

  it("uses one extra source for interleaved plain inputs and preserves their argument positions", () => {
    const a$ = writable(2);
    const b$ = writable(3);
    const suffix = (value: number) => String(value * 2);
    const hook = renderHook(
      ({ label, offset }) =>
        useDerived([label, a$, offset, b$, suffix], (name, a, extra, b, format) => name + format(a + extra * b)),
      { initialProps: { label: "A", offset: 1 } },
    );
    const node = hook.result.current;
    expect(node.get()).toBe("A10");
    const deps = inspect(node)?.staticDeps;
    expect(deps).toHaveLength(3);
    expect(deps).toContain(a$);
    expect(deps).toContain(b$);
    hook.rerender({ label: "B", offset: 2 });
    expect(hook.result.current).toBe(node);
    expect(node.get()).toBe("B16");
    act(() => b$.set(5));
    expect(node.get()).toBe("B24");
  });

  it("publishes a plain input tuple lazily without tracking incidental signal reads", () => {
    const incidental = writable(1);
    const compute = vi.fn((text: string, n: number) => text + (n + incidental.get()));
    const hook = renderHook(({ text, n }) => useDerived([text, n], compute), { initialProps: { text: "A", n: 1 } });
    const node = hook.result.current;
    hook.rerender({ text: "B", n: 2 });
    expect(compute).not.toHaveBeenCalled();
    expect(inspect(node)?.staticDeps).toHaveLength(1);
    const child = renderHook(() => useValue(node));
    expect(child.result.current).toBe("B3");
    act(() => incidental.set(10));
    expect(child.result.current).toBe("B3");
    hook.rerender({ text: "C", n: 3 });
    expect(child.result.current).toBe("C13");
    expect(compute).toHaveBeenCalledTimes(2);
  });

  it("compares plain inputs with Object.is across commits", () => {
    const compute = vi.fn((n: number) => 1 / n);
    const hook = renderHook((value: number) => useDerived([value], compute), { initialProps: 0 });
    const node = hook.result.current;
    const seen: number[] = [];
    const stop = node.subscribe(
      (value) => {
        seen.push(value);
      },
      { sync: true },
    );
    hook.rerender(-0);
    hook.rerender(Number.NaN);
    hook.rerender(Number.NaN);
    expect(hook.result.current).toBe(node);
    expect(seen).toEqual([Infinity, -Infinity, Number.NaN]);
    expect(compute).toHaveBeenCalledTimes(3);
    stop();
  });

  it("seeds a replacement source with the current plain inputs and leaves the old signal alone", () => {
    const a$ = writable(2);
    const b$ = writable(3);
    const hook = renderHook(({ qty, price }) => useDerived([qty, price], (q, p) => q * p), {
      initialProps: { qty: a$, price: 1 },
    });
    const first = hook.result.current;
    hook.rerender({ qty: b$, price: 4 });
    expect(hook.result.current).not.toBe(first);
    expect(hook.result.current.get()).toBe(12);
    expect(first.get()).toBe(2);
    hook.rerender({ qty: b$, price: 5 });
    expect(hook.result.current.get()).toBe(15);
    expect(first.get()).toBe(2);
  });

  it.each(["useDerived", "useComputed"])("%s keeps suspended props and callbacks out of the live node", (hook) => {
    const qty$ = writable(2);
    const pending = new Promise<never>(() => {});
    const suspended = vi.fn();
    const useTotal =
      hook === "useDerived"
        ? (price: number) => useDerived([qty$, price], (qty, unit) => qty * unit + price)
        : (price: number) => useComputed(() => qty$.get() * price + price, [price]);
    function Total({ price }: { price: number }) {
      const total = useValue(useTotal(price));
      if (price === 10) {
        suspended();
        throw pending;
      }
      return <span>{total}</span>;
    }
    const app = render(
      <Suspense fallback="pending">
        <Total price={3} />
      </Suspense>,
    );
    expect(app.container.textContent).toBe("9");
    act(() =>
      startTransition(() => {
        app.rerender(
          <Suspense fallback="pending">
            <Total price={10} />
          </Suspense>,
        );
      }),
    );
    expect(suspended).toHaveBeenCalled();
    act(() => qty$.set(3));
    expect(app.container.textContent).toBe("12");
  });

  it("useComputed switches sources and keys without replacing the observed node", () => {
    const a$ = writable(1);
    const b$ = writable(10);
    const stock = reactiveMap([
      ["apple", 3],
      ["banana", 7],
    ]);

    const { result, rerender } = renderHook(
      ({ source$, sku, opts }: { source$: Readable<number>; sku: string; opts?: { name?: string } }) =>
        useComputed(() => source$.get() + (stock.get(sku) ?? 0), [source$, sku], opts),
      {
        initialProps: { source$: a$, sku: "apple", opts: { name: "item" } },
        wrapper: StrictMode,
      },
    );

    const first = result.current;
    expect(first.get()).toBe(4);
    const seen: number[] = [];
    const stop = first.subscribe(
      (value) => {
        seen.push(value);
      },
      { sync: true },
    );

    // Same shallow deps preserve node reference
    rerender({ source$: a$, sku: "apple", opts: { name: "item" } });
    expect(result.current).toBe(first);

    // A synchronous observer must see the new callback as soon as the inputs change.
    rerender({ source$: b$, sku: "banana", opts: { name: "item" } });
    expect(result.current).toBe(first);
    expect(first.get()).toBe(17);

    // Tracks new source & collection key, ignores old ones
    act(() => {
      a$.set(99);
      stock.set("apple", 99);
    });
    expect(first.get()).toBe(17);

    act(() => {
      stock.set("banana", 20);
    });
    expect(first.get()).toBe(30);
    expect(seen).toEqual([4, 17, 30]);
    stop();

    stock.dispose();
  });

  it("switches tracked keys even when both keys have the same value", () => {
    const stock = reactiveMap([
      ["apple", 2],
      ["banana", 2],
    ]);
    const read = vi.fn((sku: string) => stock.get(sku));
    const hook = renderHook((sku: string) => useComputed(() => read(sku), [sku]), { initialProps: "apple" });
    const node = hook.result.current;
    const changed = vi.fn();
    const stop = node.subscribe(changed, { sync: true, immediate: false });
    hook.rerender("banana");
    expect(hook.result.current).toBe(node);
    expect(read).toHaveBeenCalledTimes(2);
    act(() => stock.set("apple", 3));
    expect(read).toHaveBeenCalledTimes(2);
    expect(changed).not.toHaveBeenCalled();
    act(() => stock.set("banana", 4));
    expect(changed).toHaveBeenCalledExactlyOnceWith(4);
    stop();
    stock.dispose();
  });

  it("updates a callback on equal deps without invalidating the cached computation", () => {
    const a$ = writable(2);
    const hook = renderHook(({ price, offset }) => useComputed(() => a$.get() * price + offset, [price]), {
      initialProps: { price: 2, offset: 1 },
    });
    const node = hook.result.current;
    const seen: number[] = [];
    const stop = node.subscribe(
      (value) => {
        seen.push(value);
      },
      { sync: true },
    );
    hook.rerender({ price: 2, offset: 10 });
    expect(seen).toEqual([5]);
    act(() => a$.set(3));
    expect(seen).toEqual([5, 16]);
    hook.rerender({ price: 4, offset: 1 });
    expect(seen).toEqual([5, 16, 13]);
    stop();
  });

  it("publishes inline function dependencies to a child without rendering the owner again", () => {
    const products$ = writable(["apple", "lime"]);
    const owner = vi.fn((query: string) => {
      const matches = (item: string) => item.includes(query);
      return useComputed(() => products$.get().filter(matches), [matches]);
    });
    const hook = renderHook(owner, { initialProps: "app" });
    const node = hook.result.current;
    const child = renderHook(() => useValue(node));
    expect(child.result.current).toEqual(["apple"]);
    hook.rerender("lime");
    expect(hook.result.current).toBe(node);
    expect(child.result.current).toEqual(["lime"]);
    expect(owner).toHaveBeenCalledTimes(2);
  });

  it("renders an inline filter in the owner with useComputedValue", () => {
    const products$ = writable(["apple", "lime"]);
    const render = vi.fn((query: string) => {
      return useComputedValue(() => products$.get().filter((item) => item.includes(query)), [query]);
    });
    const { result, rerender } = renderHook(render, { initialProps: "app" });
    expect(result.current).toEqual(["apple"]);

    rerender("lime");
    expect(result.current).toEqual(["lime"]);
    expect(render).toHaveBeenCalledTimes(2);
  });

  it("uses the new compute on the first render with changed node options", () => {
    const amount = writable(10);
    const hook = renderHook(({ name, rate }) => useValue(useComputed(() => amount.get() * rate, { name })), {
      initialProps: { name: "price", rate: 2 },
      wrapper: StrictMode,
    });
    expect(hook.result.current).toBe(20);
    hook.rerender({ name: "total", rate: 3 });
    expect(hook.result.current).toBe(30);
  });

  it("uses the new transform on the first render with a new source", () => {
    const a = writable(1);
    const b = writable(10);
    function Price({ amount, rate }: { amount: Readable<number>; rate: number }) {
      const price = useDerived(amount, (v) => v * rate);
      return <span>{useValue(price)}</span>;
    }
    const app = render(<Price amount={a} rate={2} />, { wrapper: StrictMode });
    app.rerender(<Price amount={b} rate={3} />);
    expect(app.container.textContent).toBe("30");
    act(() => b.set(12));
    expect(app.container.textContent).toBe("36");
  });

  it("does not feed inline object results back into owner renders", () => {
    const x = writable(1);
    const renderSpy = vi.fn();
    const hook = renderHook(() => {
      renderSpy();
      const a = useValue(useComputed(() => ({ x: x.get() })));
      const b = useValue(useDerived(x, (v) => ({ x: v })));
      return [a.x, b.x];
    });
    act(() => x.set(2));
    expect(hook.result.current).toEqual([2, 2]);
    expect(renderSpy).toHaveBeenCalledTimes(2);
  });
});
