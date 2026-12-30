// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { writable } from "embra";
import { useWatch } from "embra/react";
import { StrictMode, useLayoutEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(cleanup);

describe("useWatch", () => {
  it("runs asynchronously by default and cleans up on unmount", async () => {
    const count$ = writable(0);
    const seen: string[] = [];
    const cleanupSpy = vi.fn();

    const { rerender, unmount } = renderHook(
      ({ label }) => {
        useWatch(() => {
          seen.push(`${label}:${count$.value}`);
          return cleanupSpy;
        });
      },
      { initialProps: { label: "a" } },
    );

    expect(seen).toEqual(["a:0"]);

    // Unrelated re-render does not restart watcher when deps are omitted
    rerender({ label: "b" });
    expect(seen).toEqual(["a:0"]);
    expect(cleanupSpy).not.toHaveBeenCalled();

    act(() => {
      count$.set(1);
      count$.set(2);
    });
    expect(seen).toEqual(["a:0"]);

    await act(async () => {
      await Promise.resolve();
    });
    expect(seen).toEqual(["a:0", "b:2"]);
    expect(cleanupSpy).toHaveBeenCalledTimes(1);

    unmount();
    expect(cleanupSpy).toHaveBeenCalledTimes(2);

    act(() => count$.set(3));
    await act(async () => {
      await Promise.resolve();
    });
    expect(seen).toEqual(["a:0", "b:2"]);
  });

  it("supports sync: true option and this.dispose() inside effect", () => {
    const count$ = writable(1);
    const seen: number[] = [];

    renderHook(() =>
      useWatch(
        function () {
          seen.push(count$.value);
          if (count$.value >= 2) {
            this.dispose();
          }
          return undefined;
        },
        { sync: true },
      ),
    );

    expect(seen).toEqual([1]);

    act(() => count$.set(2));
    expect(seen).toEqual([1, 2]);

    act(() => count$.set(3));
    expect(seen).toEqual([1, 2]);
  });

  it("restarts only when a dependency changes and uses the latest callback", () => {
    const count$ = writable(1);
    const seen: string[] = [];
    const cleanupSpy = vi.fn();

    const { rerender } = renderHook(
      ({ id, label }) => {
        useWatch(
          () => {
            seen.push(`${id}:${label}:${count$.value}`);
            return cleanupSpy;
          },
          [id, count$],
          { sync: true },
        );
      },
      { initialProps: { id: 1, label: "a" } },
    );

    rerender({ id: 1, label: "b" });
    expect(seen).toEqual(["1:a:1"]);
    expect(cleanupSpy).not.toHaveBeenCalled();

    act(() => count$.set(2));
    expect(seen).toEqual(["1:a:1", "1:b:2"]);
    expect(cleanupSpy).toHaveBeenCalledTimes(1);

    rerender({ id: 2, label: "c" });
    expect(seen).toEqual(["1:a:1", "1:b:2", "2:c:2"]);
    expect(cleanupSpy).toHaveBeenCalledTimes(2);
  });

  it("restarts once per render for an inline object dependency", () => {
    const report = vi.fn();
    const { rerender } = renderHook(() => {
      const filter = { query: "apple" };
      useWatch(() => {
        report(filter);
      }, [filter]);
    });

    rerender();
    expect(report).toHaveBeenCalledTimes(2);
  });

  it("keeps the old watch paired with its callback until the new watch starts", () => {
    const count = writable(0);
    const seen: string[] = [];
    const hook = renderHook(
      ({ id }) => {
        useWatch(
          () => {
            seen.push(`${id}:${count.get()}`);
          },
          [id],
          { sync: true },
        );
        useLayoutEffect(() => {
          if (id === "b") count.set(1);
        }, [id]);
      },
      { initialProps: { id: "a" } },
    );

    hook.rerender({ id: "b" });
    expect(seen).toEqual(["a:0", "a:1", "b:1"]);
  });

  it("handles React.StrictMode double mount/cleanup", () => {
    const count$ = writable(1);
    const active = vi.fn();
    const cleaned = vi.fn();

    const { unmount } = renderHook(
      () =>
        useWatch(
          () => {
            active(count$.value);
            return cleaned;
          },
          { sync: true },
        ),
      { wrapper: StrictMode },
    );

    expect(active).toHaveBeenCalledTimes(2);
    expect(cleaned).toHaveBeenCalledTimes(1);

    act(() => count$.set(2));
    expect(active).toHaveBeenCalledTimes(3);
    expect(active).toHaveBeenLastCalledWith(2);

    unmount();
    expect(cleaned).toHaveBeenCalledTimes(3);
  });
});
