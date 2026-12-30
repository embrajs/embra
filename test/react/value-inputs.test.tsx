// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { arrayShallowEqual, type Readable, writable } from "embra";
import { inspect } from "embra/debug";
import { useComputedValue, useDerivedValue } from "embra/react";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(cleanup);

describe.each(["useComputedValue", "useDerivedValue"])("%s", (hook) => {
  it("computes once per signal update and preserves the result and subscription on unrelated renders", () => {
    const count$ = writable(1);
    const compute = vi.fn((n: number) => [n % 2]);
    const options = { equal: arrayShallowEqual };
    const useParity =
      hook === "useComputedValue"
        ? () => useComputedValue(() => compute(count$.get()), [], options)
        : () => useDerivedValue(count$, (n) => compute(n), options);
    const render = vi.fn(useParity);
    const { result, rerender } = renderHook(render);
    const node = inspect(count$)?.subs[0] as Readable;
    const subscribe = vi.spyOn(node, "subscribe");
    expect(compute).toHaveBeenCalledTimes(1);

    act(() => count$.set(2));
    expect(compute).toHaveBeenCalledTimes(2);
    expect(result.current).toEqual([0]);
    const even = result.current;
    rerender();
    expect(result.current).toBe(even);
    expect(compute).toHaveBeenCalledTimes(2);

    act(() => count$.set(4));
    expect(result.current).toBe(even);
    expect(compute).toHaveBeenCalledTimes(3);
    expect(render).toHaveBeenCalledTimes(3);
    expect(inspect(count$)?.subs[0]).toBe(node);
    expect(subscribe).not.toHaveBeenCalled();
  });
});
