import * as first from "embra";
import * as firstDebug from "embra/debug";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ValueNode } from "../../src/reactivity/node";
import { runtime } from "../../src/reactivity/runtime";

vi.resetModules();
const second = await import("embra");
const secondDebug = await import("embra/debug");

afterEach(() => {
  vi.restoreAllMocks();
});

describe("shared runtime", () => {
  it("consumes pending writable flags from earlier v1 copies in a shared batch", () => {
    const source = first.writable(0) as ValueNode<number>;
    const seen = vi.fn();
    const stop = source.subscribe(seen, { sync: true });
    // Earlier v1 setters left Dirty and WatchSingleWrite set until a tracked read.
    const pendingWrite = (1 << 4) | (1 << 14);
    second.batch(() => {
      source.set(1);
      source.flags_ |= pendingWrite;
    });
    expect(source.flags_ & pendingWrite).toBe(0);
    expect(seen.mock.calls).toEqual([[0], [1]]);
    stop();
  });

  it("invalidates computed observers across module copies", () => {
    const source = first.writable(0);
    const compute = vi.fn((input: number) => input + 1);
    const fixed = second.derived(source, compute);
    const dynamic = first.computed(() => fixed.get() + 1);
    expect(dynamic.get()).toBe(2);
    source.set(1);
    expect(dynamic.get()).toBe(3);
    expect(dynamic.get()).toBe(3);
    expect(compute).toHaveBeenCalledTimes(2);

    const seen = vi.fn();
    const stop = dynamic.subscribe(seen, { sync: true });
    stop();
    source.set(2);
    expect(dynamic.get()).toBe(4);
    expect(seen.mock.calls).toEqual([[3]]);
  });

  it("recognizes read-only nodes from another module copy", () => {
    expect(first.writable).not.toBe(second.writable);
    const firstComputed = first.computed(() => 0);
    const secondComputed = second.computed(() => 0);

    expect(first.isReadable(secondComputed)).toBe(true);
    expect(second.isReadable(firstComputed)).toBe(true);
    expect(first.isWritable(secondComputed)).toBe(false);
    expect(second.isWritable(firstComputed)).toBe(false);
    expect(first.isWritable(second.writable(0))).toBe(true);
    expect(second.isWritable(first.writable(0))).toBe(true);
  });

  it("tracks mixed value chains and restores the outer observer across copies", () => {
    const source = second.writable(1);
    const hidden = first.writable(0);
    const tracked = second.writable(0);
    const dynamic = first.computed(() => source.get() + 1);
    const fixed = second.derived(dynamic, (value) => {
      hidden.get();
      return value * 2;
    });
    const spy = vi.fn();
    const stop = first.watch(
      () => {
        spy(fixed.get(), tracked.get());
      },
      { sync: true },
    );

    source.set(2);
    tracked.set(1);
    hidden.set(1);
    expect(spy.mock.calls).toEqual([
      [4, 0],
      [6, 0],
      [6, 1],
    ]);
    stop();
  });

  it("isolates subscription and cleanup reads across copies", () => {
    const source = first.writable(0);
    const hidden = second.writable(0);
    const tracked = first.writable(0);
    const parent = vi.fn();
    const child = vi.fn();
    const stop = first.watch(
      () => {
        const stopChild = source.subscribe(
          (value) => {
            hidden.get();
            child(value);
          },
          { sync: true },
        );
        parent(tracked.get());
        return () => {
          stopChild();
          hidden.get();
        };
      },
      { sync: true },
    );

    hidden.set(1);
    source.set(1);
    expect(parent.mock.calls).toEqual([[0]]);
    expect(child.mock.calls).toEqual([[0], [1]]);
    tracked.set(1);
    hidden.set(2);
    expect(parent.mock.calls).toEqual([[0], [1]]);
    expect(child.mock.calls).toEqual([[0], [1], [1]]);
    stop();
  });

  it("defers both copies' synchronous queues until the outer batch returns", () => {
    const a = first.writable(0);
    const b = second.writable(0);
    const spy = vi.fn();
    const stopA = a.subscribe((value) => spy("a", value), { sync: true, immediate: false });
    const stopB = b.subscribe((value) => spy("b", value), { sync: true, immediate: false });

    first.batch(() => {
      a.set(1);
      second.batch(() => {
        b.set(1);
        a.set(2);
      });
      b.set(2);
      expect(spy).not.toHaveBeenCalled();
    });
    expect(spy.mock.calls).toEqual([
      ["a", 2],
      ["b", 2],
    ]);
    stopA();
    stopB();
  });

  it("schedules one microtask for both copies' asynchronous queues", async () => {
    const schedule = vi.spyOn(globalThis, "queueMicrotask");
    const a = first.writable(0);
    const b = second.writable(0);
    const spy = vi.fn();
    const stopA = a.subscribe((value) => spy("a", value), { immediate: false });
    const stopB = b.subscribe((value) => spy("b", value), { immediate: false });

    a.set(1);
    b.set(1);
    a.set(2);
    b.set(2);
    expect(schedule).toHaveBeenCalledOnce();
    expect(spy).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(spy.mock.calls).toEqual([
      ["a", 2],
      ["b", 2],
    ]);
    stopA();
    stopB();
  });

  it("drains both copies after a callback throws and keeps the shared graph live", () => {
    const a = first.writable(0);
    const b = second.writable(0);
    const error = new Error("callback");
    const spy = vi.fn();
    const stopA = a.subscribe(
      (value) => {
        if (value === 1) throw error;
        spy("a", value);
      },
      { sync: true, immediate: false },
    );
    const stopB = b.subscribe((value) => spy("b", value), { sync: true, immediate: false });

    expect(() =>
      second.batch(() => {
        a.set(1);
        b.set(1);
      }),
    ).toThrow(error);
    expect(spy.mock.calls).toEqual([["b", 1]]);
    first.batch(() => {
      a.set(2);
      b.set(2);
    });
    expect(spy.mock.calls).toEqual([
      ["b", 1],
      ["a", 2],
      ["b", 2],
    ]);
    stopA();
    stopB();
  });

  it("shares runtime.__dev_spy across module copies without overwriting or premature cleanup", () => {
    expect(firstDebug.spy).not.toBe(secondDebug.spy);
    expect(runtime.__dev_spy).toBeUndefined();
    expect(runtime.__dev_spies).toBeUndefined();

    const firstEvents: firstDebug.SpyEvent[] = [];
    const secondEvents: firstDebug.SpyEvent[] = [];
    const stopFirst = firstDebug.spy((e) => firstEvents.push(e));
    const stopSecond = secondDebug.spy((e) => secondEvents.push(e));

    expect(runtime.__dev_spies?.size).toBe(2);
    expect(runtime.__dev_spy).toBeTypeOf("function");

    const a = first.writable(0);
    const b = second.writable(0);
    a.set(1);
    b.set(1);

    expect(firstEvents.map((e) => e.type)).toEqual(["set", "set"]);
    expect(secondEvents.map((e) => e.type)).toEqual(["set", "set"]);

    stopFirst();
    expect(runtime.__dev_spies?.size).toBe(1);
    expect(runtime.__dev_spy).toBeTypeOf("function");

    a.set(2);
    b.set(2);
    expect(firstEvents).toHaveLength(2);
    expect(secondEvents).toHaveLength(4);

    stopSecond();
    expect(runtime.__dev_spy).toBeUndefined();
    expect(runtime.__dev_spies).toBeUndefined();

    a.dispose();
    b.dispose();
  });
});
