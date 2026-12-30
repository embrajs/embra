// @vitest-environment jsdom

import { act, cleanup, render, renderHook } from "@testing-library/react";
import { isWritable, type Readable, reactiveMap, writable } from "embra";
import { useComputed, useDerived, useValue, useWritable } from "embra/react";
import { memo, StrictMode } from "react";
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

  it("useComputed recreates its node when deps change and preserves it for shallowly equal deps", () => {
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

    // Same shallow deps preserve node reference
    rerender({ source$: a$, sku: "apple", opts: { name: "item" } });
    expect(result.current).toBe(first);

    // Changing deps recreates the node immediately with the new callback and new tracked keys
    rerender({ source$: b$, sku: "banana", opts: { name: "item" } });
    const second = result.current;
    expect(second).not.toBe(first);
    expect(second.get()).toBe(17);

    // Tracks new source & collection key, ignores old ones
    act(() => {
      a$.set(99);
      stock.set("apple", 99);
    });
    expect(second.get()).toBe(17);

    act(() => {
      stock.set("banana", 20);
    });
    expect(second.get()).toBe(30);

    stock.dispose();
  });

  it("accepts an inline function dependency without scheduling another render", () => {
    const products$ = writable(["apple", "lime"]);
    const render = vi.fn((query: string) => {
      const matches = (item: string) => item.includes(query);
      return useValue(useComputed(() => products$.get().filter(matches), [matches]));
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
