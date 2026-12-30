// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { type Readable, writable } from "embra";
import { useDerivedValue } from "embra/react";
import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(cleanup);

describe("useDerivedValue", () => {
  it("derives from a single Readable with a pure transform", () => {
    const count$ = writable(2);
    const { result } = renderHook(() => useDerivedValue(count$, (n) => n * 3));

    expect(result.current).toBe(6);

    act(() => count$.set(5));
    expect(result.current).toBe(15);
  });

  it("uses current interleaved inputs in one render and tracks only declared signals", () => {
    const a$ = writable(2);
    const b$ = writable(3);
    const other$ = writable(1);
    const format = (n: number) => String(n + other$.get());
    const render = vi.fn(({ label, scale }: { label: string; scale: number }) =>
      useDerivedValue([label, a$, scale, b$, format], (prefix, a, k, b, show) => prefix + show(a * k + b)),
    );
    const hook = renderHook(render, { initialProps: { label: "A", scale: 2 } });
    expect(hook.result.current).toBe("A8");
    hook.rerender({ label: "B", scale: 3 });
    expect(hook.result.current).toBe("B10");
    expect(render).toHaveBeenCalledTimes(2);
    act(() => other$.set(10));
    expect(render).toHaveBeenCalledTimes(2);
    act(() => b$.set(5));
    expect(hook.result.current).toBe("B21");
  });

  it("passes plain inputs through, including functions and nullish values", () => {
    const format = (v: number | null | undefined) => String(v);
    const hook = renderHook<string, number | null | undefined>(
      (input) => useDerivedValue([input, format], (value, show) => show(value)),
      { initialProps: 0 },
    );
    expect(hook.result.current).toBe("0");
    hook.rerender(null);
    expect(hook.result.current).toBe("null");
    hook.rerender(undefined);
    expect(hook.result.current).toBe("undefined");
  });

  it("derives from an inline array of Readables without recreating node on unrelated re-renders", () => {
    const a$ = writable(1);
    const b$ = writable(2);
    const compute = vi.fn((a: number, b: number) => a + b);

    const { result, rerender } = renderHook(
      ({ tick }) => {
        void tick;
        return useDerivedValue([a$, b$], compute);
      },
      { initialProps: { tick: 0 } },
    );

    expect(result.current).toBe(3);
    expect(compute).toHaveBeenCalledTimes(1);

    rerender({ tick: 1 });
    rerender({ tick: 2 });
    expect(compute).toHaveBeenCalledTimes(1);

    act(() => a$.set(10));
    expect(result.current).toBe(12);
    expect(compute).toHaveBeenCalledTimes(2);
  });

  it("switches subscriptions when a source changes in a single render", () => {
    const a$ = writable(1);
    const b$ = writable(2);
    const c$ = writable(3);
    const sum = (a: number, b: number) => a + b;
    const render = vi.fn((other$: Readable<number>) => useDerivedValue([a$, other$], sum));
    const { result, rerender } = renderHook(render, { initialProps: b$ });
    expect(result.current).toBe(3);

    rerender(c$);
    expect(result.current).toBe(4);
    expect(render).toHaveBeenCalledTimes(2);

    act(() => b$.set(10));
    expect(render).toHaveBeenCalledTimes(2);

    act(() => c$.set(10));
    expect(result.current).toBe(11);
  });

  it("uses plain inputs and supports equal, sync: false, and StrictMode", async () => {
    const num$ = writable(3);
    const { result, rerender } = renderHook(
      ({ offset }) =>
        useDerivedValue([num$, offset], (n, delta) => n + delta, {
          name: "withOffset",
          equal: Object.is,
          sync: false,
        }),
      { initialProps: { offset: 10 }, wrapper: StrictMode },
    );

    expect(result.current).toBe(13);

    rerender({ offset: 20 });
    expect(result.current).toBe(23);

    act(() => num$.set(5));
    expect(result.current).toBe(23);

    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current).toBe(25);
  });

  it("supports null and undefined as single or array sources", () => {
    const a$ = writable(2);
    const b$ = writable(10);

    const singleUndef = renderHook(() => useDerivedValue(undefined, (v) => v ?? 99));
    expect(singleUndef.result.current).toBe(99);

    const singleNull = renderHook(() => useDerivedValue(null, (v) => (v === null ? "nil" : "val")));
    expect(singleNull.result.current).toBe("nil");

    const { result, rerender } = renderHook(
      ({ maybe }: { maybe: Readable<number> | undefined }) =>
        useDerivedValue([a$, maybe] as const, (x, y) => x + (y ?? 0)),
      { initialProps: { maybe: undefined as Readable<number> | undefined } },
    );
    expect(result.current).toBe(2);

    rerender({ maybe: b$ });
    expect(result.current).toBe(12);

    act(() => b$.set(20));
    expect(result.current).toBe(22);

    rerender({ maybe: undefined });
    expect(result.current).toBe(2);
  });
});
