import {
  batch,
  computed,
  derived,
  type Readable,
  reactiveList,
  type SubscribeOptions,
  until,
  watch,
  withSetter,
  writable,
} from "embra";
import { trackLeaks } from "embra/debug";
import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { setDevMode } from "../setup";

async function tick() {
  await Promise.resolve();
}

describe("until", () => {
  describe("predicate", () => {
    it("resolves immediately when the initial predicate is truthy without leaving subscriptions", async () => {
      const count$ = writable(5);
      const calls = vi.fn(() => (count$.get() >= 5 ? count$.get() : false));

      const result = await until(calls);
      expect(result).toBe(5);
      expectTypeOf(result).toEqualTypeOf<number>();
      expect(calls).toHaveBeenCalledTimes(1);

      count$.set(10);
      await tick();
      expect(calls).toHaveBeenCalledTimes(1);
    });

    it("waits until the predicate becomes truthy and tracks multiple sources and collections", async () => {
      const ready$ = writable(false);
      const items = reactiveList<string>();

      const promise = until(() => (ready$.get() && items.length > 0 ? items.get(0) : null));
      expectTypeOf(promise).toEqualTypeOf<Promise<string>>();

      let resolved: string | undefined;
      promise.then((value) => {
        resolved = value;
      });

      await tick();
      expect(resolved).toBeUndefined();

      ready$.set(true);
      await tick();
      expect(resolved).toBeUndefined();

      items.push("hello");
      await tick();
      expect(resolved).toBe("hello");
    });

    it("supports passing a Readable directly and narrows falsy types", async () => {
      const name$ = writable<string | null>(null);
      const formatted$ = computed(() => (name$.get() ? `${name$.get()}!` : ""));

      const promise = until(formatted$);
      expectTypeOf(promise).toEqualTypeOf<Promise<string>>();

      let resolved: string | undefined;
      promise.then((value) => {
        resolved = value;
      });

      await tick();
      expect(resolved).toBeUndefined();

      name$.set("embra");
      await tick();
      expect(resolved).toBe("embra!");
    });

    it("supports derived, lens, function-valued Readable, and union/generic types without collapsing to Object", async () => {
      type State = { status: "loading" } | { status: "ready"; data: number };
      const state$ = writable<State>({ status: "loading" });
      const readyState$ = derived(state$, (s) => (s.status === "ready" ? s : null));

      const promise = until(readyState$);
      expectTypeOf(promise).toEqualTypeOf<Promise<{ status: "ready"; data: number }>>();

      state$.set({ status: "ready", data: 42 });
      expect(await promise).toEqual({ status: "ready", data: 42 });

      // Lens (withSetter)
      const base$ = writable(0);
      const lens$ = withSetter(base$, (v: number) => base$.set(v));
      const lensPromise = until(lens$);
      base$.set(7);
      expect(await lensPromise).toBe(7);

      // Function-valued Readable resolves to the function without calling it
      const handler = vi.fn();
      const fn$ = writable<(() => void) | null>(null);
      const fnPromise = until(fn$);
      expectTypeOf(fnPromise).toEqualTypeOf<Promise<() => void>>();
      fn$.set(handler);
      expect(await fnPromise).toBe(handler);
      expect(handler).not.toHaveBeenCalled();

      // TypeScript 6 inference regression checks (must not widen to Promise<Object>)
      const objPromise = until(() => ({ a: 1 }));
      expectTypeOf(objPromise).toEqualTypeOf<Promise<{ a: number }>>();
      expect(await objPromise).toEqual({ a: 1 });

      const unionInput = base$ as Readable<number | null> | (() => string | false);
      const unionPromise = until(unionInput);
      expectTypeOf(unionPromise).toEqualTypeOf<Promise<number | string>>();
      expect(await unionPromise).toBe(7);

      function forward<U>(input: Readable<U> | (() => U)) {
        return until(input);
      }
      expectTypeOf(forward(base$)).toEqualTypeOf<Promise<number>>();
    });

    it("handles already-disposed Readable sources cleanly without leaking WatchNodes", async () => {
      const truthy$ = writable("ready");
      truthy$.dispose();
      expect(await until(truthy$)).toBe("ready");

      const controller = new AbortController();
      const reason = new Error("aborted disposed");
      const falsy$ = writable<string | null>(null);
      falsy$.dispose();

      let pending!: Promise<string>;
      const report = trackLeaks(() => {
        pending = until(falsy$, { signal: controller.signal });
      });
      expect(report.total).toBe(0);

      controller.abort(reason);
      await expect(pending).rejects.toBe(reason);
    });
  });

  describe("scheduling", () => {
    it("coalesces transient changes by default (sync: false)", async () => {
      const flag$ = writable(false);
      let settled = false;
      const promise = until(flag$).then(() => {
        settled = true;
      });

      flag$.set(true);
      flag$.set(false);
      await tick();
      expect(settled).toBe(false);

      flag$.set(true);
      await promise;
      expect(settled).toBe(true);
    });

    it("observes synchronous transient values when sync is true", async () => {
      const value$ = writable(0);
      const promise = until(value$, { sync: true });

      value$.set(1);
      value$.set(0);

      expect(await promise).toBe(1);
    });
  });

  describe("AbortSignal", () => {
    it("rejects registration during computation before attaching an abort listener", async () => {
      const controller = new AbortController();
      const { signal } = controller;
      const listen = vi.spyOn(signal, "addEventListener");
      const pending = computed(() => until(() => false, { signal }));
      await expect(pending.get()).rejects.toThrow("effect registration during computation");
      expect(listen).not.toHaveBeenCalled();
      pending.dispose();

      controller.abort(new Error("already aborted"));
      const pendingAborted = computed(() => until(() => false, { signal }));
      await expect(pendingAborted.get()).rejects.toThrow("effect registration during computation");
      pendingAborted.dispose();
    });

    it("removes the abort listener when registration fails while flushing", async () => {
      const { signal } = new AbortController();
      const add = vi.spyOn(signal, "addEventListener");
      const remove = vi.spyOn(signal, "removeEventListener");
      const source = writable(false);
      const error = new Error("flush");
      source.subscribe(
        () => {
          throw error;
        },
        { sync: true, immediate: false },
      );

      await expect(
        until(
          () => {
            source.set(true);
            return false;
          },
          { signal },
        ),
      ).rejects.toBe(error);
      expect(remove).toHaveBeenCalledWith("abort", add.mock.calls[0][1]);
      source.dispose();
    });

    it("rejects immediately when given an already-aborted signal without calling predicate", async () => {
      const controller = new AbortController();
      const reason = new Error("already aborted");
      controller.abort(reason);

      const predicate = vi.fn(() => true);
      await expect(until(predicate, { signal: controller.signal })).rejects.toBe(reason);
      expect(predicate).not.toHaveBeenCalled();
    });

    it.each([true, false])("cleans up and rejects on abort with __DEV__=%s", async (dev) => {
      setDevMode(dev);
      const controller = new AbortController();
      const reason = new Error("cancelled");
      const count$ = writable(0);
      const reads = vi.fn(() => count$.get() > 10);

      const promise = until(reads, { signal: controller.signal });
      expect(reads).toHaveBeenCalledTimes(1);

      controller.abort(reason);
      await expect(promise).rejects.toBe(reason);

      count$.set(20);
      await tick();
      expect(reads).toHaveBeenCalledTimes(1);
    });

    it("ignores abort after the promise has already resolved", async () => {
      const controller = new AbortController();
      const count$ = writable(1);

      const result = await until(count$, { signal: controller.signal });
      expect(result).toBe(1);

      controller.abort(new Error("late abort"));
      await tick();
    });

    it("rejects if aborted synchronously during the initial or subsequent check", async () => {
      const controller1 = new AbortController();
      const reason1 = new Error("abort during initial");
      await expect(
        until(
          () => {
            controller1.abort(reason1);
            return false;
          },
          { signal: controller1.signal },
        ),
      ).rejects.toBe(reason1);

      const controller2 = new AbortController();
      const reason2 = new Error("abort during update");
      const trigger$ = writable(0);
      const promise = until(
        () => {
          if (trigger$.get() > 0) {
            controller2.abort(reason2);
            return true;
          }
          return false;
        },
        { signal: controller2.signal },
      );

      trigger$.set(1);
      await expect(promise).rejects.toBe(reason2);
    });
  });

  describe("error handling", () => {
    it("rejects when predicate throws initially or on update without breaking sibling watches", async () => {
      const initialErr = new Error("initial fail");
      await expect(
        until(() => {
          throw initialErr;
        }),
      ).rejects.toBe(initialErr);

      const badComputed$ = computed(() => {
        throw initialErr;
      });
      await expect(until(badComputed$)).rejects.toBe(initialErr);

      const trigger$ = writable(0);
      const updateErr = new Error("update fail");
      const siblingSpy = vi.fn();
      const stopSibling = watch(() => {
        siblingSpy(trigger$.get());
      });

      const promise = until(() => {
        if (trigger$.get() > 0) {
          throw updateErr;
        }
        return false;
      });

      batch(() => {
        trigger$.set(1);
      });

      await expect(promise).rejects.toBe(updateErr);
      expect(siblingSpy.mock.calls).toEqual([[0], [1]]);

      stopSibling();
    });
  });

  it("releases a direct until subscription on disposal and keeps the wait abortable", async () => {
    const source = writable(false);
    const controller = new AbortController();
    const tracker = trackLeaks();
    const pending = until(source, { signal: controller.signal });
    expect(tracker.size).toBe(1);
    source.dispose();
    const active = tracker.size;
    controller.abort("closed");
    await expect(pending).rejects.toBe("closed");
    tracker.stop();
    expect(active).toBe(0);
  });

  it("checks the initial value even when reusing subscription options", async () => {
    const options: SubscribeOptions = { sync: true, immediate: false };
    const ready = writable(true);
    const pending = until(ready, options);
    ready.dispose();
    await expect(Promise.race([pending, Promise.resolve(false)])).resolves.toBe(true);
  });
});
