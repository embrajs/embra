import {
  batch,
  computed,
  derived,
  type EqualityConfig,
  flush,
  type Owned,
  type Readable,
  watch,
  writable,
} from "embra";
import { inspect } from "embra/debug";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setDevMode } from "../setup";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("failure boundaries", () => {
  it.each([false, true])("keeps the normal notification timing when a batch body throws, sync=%s", async (sync) => {
    const source = writable(0);
    const callback = vi.fn();
    const stop = source.subscribe(callback, { sync, immediate: false });
    const error = new Error("batch");
    expect(() =>
      batch(() => {
        source.set(1);
        throw error;
      }),
    ).toThrow(error);
    expect(source.get()).toBe(1);
    expect(callback.mock.calls).toEqual(sync ? [[1]] : []);
    await Promise.resolve();
    expect(callback.mock.calls).toEqual([[1]]);
    source.set(2);
    await Promise.resolve();
    expect(callback.mock.calls).toEqual([[1], [2]]);
    stop();
  });

  it.each([false, true])("drains peers and accepts the next write on the same source, sync=%s", async (sync) => {
    const source = writable(0);
    const callback = vi.fn();
    const error = new Error("callback");
    let scheduled!: VoidFunction;
    if (!sync) {
      vi.spyOn(globalThis, "queueMicrotask").mockImplementationOnce((fn) => {
        scheduled = fn;
      });
    }
    const stopFirst = source.subscribe(
      (value) => {
        if (value === 1) throw error;
      },
      { sync, immediate: false },
    );
    const stopSecond = source.subscribe(callback, { sync, immediate: false });
    if (sync) {
      expect(() => source.set(1)).toThrow(error);
    } else {
      source.set(1);
      expect(() => scheduled()).toThrow(error);
    }
    expect(callback.mock.calls).toEqual([[1]]);
    source.set(2);
    await Promise.resolve();
    expect(callback.mock.calls).toEqual([[1], [2]]);
    stopFirst();
    stopSecond();
  });

  it("preserves the body error even when draining sync work throws", async () => {
    const source = writable(0);
    const sync = vi.fn(() => {
      throw new Error("later");
    });
    const async = vi.fn();
    source.subscribe(sync, { sync: true, immediate: false });
    source.subscribe(async, { immediate: false });
    const first = {};
    let caught: unknown;
    try {
      batch(() => {
        source.set(1);
        throw first;
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBe(first);
    expect(sync).toHaveBeenCalledOnce();
    expect(async).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(async.mock.calls).toEqual([[1]]);
    source.dispose();
  });

  it("drains cascading writes in wave order and rethrows even an undefined first error", () => {
    const source = writable(0);
    const next = writable(0);
    const log: string[] = [];
    source.subscribe(
      () => {
        log.push("first");
        next.set(1);
        throw undefined;
      },
      { immediate: false },
    );
    source.subscribe(
      () => {
        log.push("second");
        throw new Error("second");
      },
      { immediate: false },
    );
    next.subscribe(() => log.push("sync"), { sync: true, immediate: false });
    next.subscribe(() => log.push("async"), { immediate: false });
    source.set(1);
    let caught: unknown = "no error";
    try {
      flush();
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeUndefined();
    flush();
    expect(log).toEqual(["first", "second", "sync", "async"]);
    source.dispose();
    next.dispose();
  });

  it("keeps a caught nested batch inside the outer scheduling boundary", () => {
    const source = writable(0);
    const callback = vi.fn();
    const stop = source.subscribe(callback, { sync: true, immediate: false });
    batch(() => {
      expect(() =>
        batch(() => {
          source.set(1);
          throw new Error("nested");
        }),
      ).toThrow("nested");
      source.set(2);
      expect(callback).not.toHaveBeenCalled();
    });
    expect(callback.mock.calls).toEqual([[2]]);
    stop();
  });

  it("releases a failed initial callback and delivers its writes to peers", async () => {
    const source = writable(0);
    const peer = vi.fn();
    source.subscribe(peer, { sync: true, immediate: false });
    const error = new Error("initial");
    const ref = (() => {
      const callback = () => {
        source.set(1);
        throw error;
      };
      expect(() => watch(callback, { sync: true })).toThrow(error);
      return new WeakRef(callback);
    })();
    await new Promise<void>((resolve) => setImmediate(resolve));
    globalThis.gc!();
    expect(ref.deref()).toBeUndefined();
    expect(peer.mock.calls).toEqual([[1]]);
    source.dispose();
    expect(source.get()).toBe(1);
  });

  it.each(["subscribe", "watch"])("detaches a failed initial %s before delivering queued writes", (kind) => {
    const source = writable(0);
    const callback = vi.fn(() => {
      if (source.get() === 0) source.set(1);
      throw new Error("initial");
    });
    expect(() =>
      kind === "subscribe" ? source.subscribe(callback, { sync: true }) : watch(callback, { sync: true }),
    ).toThrow("initial");
    source.set(3);
    expect(callback).toHaveBeenCalledOnce();
    source.dispose();
  });

  it("drains disposal writes and preserves the first error if registration cleanup also throws", () => {
    const source = writable(0);
    const other = writable(0);
    const peer = vi.fn();
    source.subscribe(
      () => {
        throw new Error("notification");
      },
      { sync: true, immediate: false },
    );
    other.subscribe(peer, { sync: true, immediate: false });
    expect(() =>
      watch(() => {
        source.set(1);
        return () => {
          other.set(1);
          throw new Error("cleanup");
        };
      }),
    ).toThrow("notification");
    expect(peer.mock.calls).toEqual([[1]]);
    source.dispose();
    other.dispose();
  });

  it("does not repeat a throwing cleanup when stopped again", () => {
    const source = writable(0);
    const cleanup = vi.fn(() => {
      throw new Error("cleanup");
    });
    const stop = watch(() => {
      source.get();
      return cleanup;
    });
    expect(stop).toThrow("cleanup");
    expect(stop).not.toThrow();
    expect(cleanup).toHaveBeenCalledOnce();
  });

  it("retains a source broadcast completed before a Watch cleanup throws", () => {
    const source = writable(0);
    const callback = vi.fn();
    const stopSecond = source.subscribe(callback, { sync: true, immediate: false });
    const stopFirst = watch(
      () => {
        source.get();
        return () => {
          throw new Error("cleanup");
        };
      },
      { sync: true },
    );
    expect(() => source.set(1)).toThrow("cleanup");
    expect(callback.mock.calls).toEqual([[1]]);
    stopFirst();
    stopSecond();
  });
});

describe.each([true, false])("recovery with __DEV__=%s", (dev) => {
  it.each([true, false])("keeps all inputs live after cleanup throws, sync=%s", (sync) => {
    setDevMode(dev);
    const a = writable(0);
    const b = writable(0);
    const seen = vi.fn();
    const cleanup = vi.fn().mockImplementationOnce(() => {
      throw new Error("cleanup");
    });
    const stop = watch(
      () => {
        seen(a.get(), b.get());
        return cleanup;
      },
      { sync },
    );
    expect(() => {
      batch(() => {
        a.set(1);
        b.set(1);
        b.set(2);
      });
      flush();
    }).toThrow("cleanup");
    // The first input already justified the run. Cleanup failed before b was read.
    b.set(3);
    flush();
    b.set(4);
    flush();
    expect(seen.mock.calls).toEqual([
      [0, 0],
      [1, 3],
      [1, 4],
    ]);
    expect(cleanup).toHaveBeenCalledTimes(2);
    stop();
  });

  it("keeps later inputs live after an earlier input comparison throws", () => {
    setDevMode(dev);
    let fail = true;
    const a = writable(0, {
      equal: (prev, next) => {
        if (fail && prev === 0 && next === 2) throw new Error("compare");
        return prev === next;
      },
    });
    const b = writable(0);
    const seen = vi.fn();
    const stop = watch(
      () => {
        seen(a.get(), b.get());
      },
      { sync: true },
    );
    expect(() =>
      batch(() => {
        a.set(1);
        a.set(2);
        b.set(1);
      }),
    ).toThrow("compare");
    fail = false;
    b.set(2);
    expect(seen.mock.calls).toEqual([
      [0, 0],
      [2, 2],
    ]);
    stop();
  });

  it("keeps later inputs live after an earlier computed throws and recovers to its previous value", () => {
    setDevMode(dev);
    const x = writable(1);
    const c = computed(() => {
      if (!x.get()) throw new Error("zero");
      return x.get();
    });
    const b = writable(0);
    const seen = vi.fn();
    const stop = watch(
      () => {
        seen(c.get(), b.get());
      },
      { sync: true },
    );
    expect(() =>
      batch(() => {
        x.set(0);
        b.set(1);
      }),
    ).toThrow("zero");
    x.set(1);
    b.set(2);
    expect(seen.mock.calls).toEqual([
      [1, 0],
      [1, 2],
    ]);
    stop();
  });

  it("recovers a nested computation after failed validation without publishing the previous result", () => {
    setDevMode(dev);
    const source = writable(2);
    const inverse = computed(() => {
      const value = source.get();
      if (!value) throw new Error("zero");
      return 10 / value;
    });
    const result = computed(() => inverse.get() + 1);
    const seen = vi.fn();
    const peer = vi.fn();
    const stop = result.subscribe(seen, { sync: true });
    source.subscribe(peer, { sync: true });
    expect(() => source.set(0)).toThrow("zero");
    expect(() => result.get()).toThrow("zero");
    expect(() => inverse.peek()).toThrow("zero");
    source.set(5);
    source.set(10);
    expect(seen.mock.calls).toEqual([[6], [3], [2]]);
    expect(peer.mock.calls).toEqual([[2], [0], [5], [10]]);
    stop();
    source.dispose();
  });

  it("keeps a failing get tracked and a failing peek untracked", () => {
    setDevMode(dev);
    const source = writable(0);
    const value = computed(() => {
      if (!source.get()) throw new Error("missing");
      return source.get();
    });
    const seen = vi.fn();
    const peeked = vi.fn();
    const stopPeek = watch(
      () => {
        peeked();
        expect(() => value.peek()).toThrow("missing");
      },
      { sync: true },
    );
    const stopGet = watch(
      () => {
        try {
          seen(value.get());
        } catch {
          seen("fallback");
        }
      },
      { sync: true },
    );
    source.set(1);
    expect(peeked).toHaveBeenCalledOnce();
    expect(seen.mock.calls).toEqual([["fallback"], [1]]);
    stopGet();
    stopPeek();
  });

  it.each(["computed", "watch"])("reconnects a %s to an input that throws while retracking", (kind) => {
    setDevMode(dev);
    const extra = writable(1);
    const source = writable(2);
    const inverse = computed(() => {
      const value = source.get();
      if (!value) throw new Error("zero");
      return 10 / value;
    });
    const sum = () => extra.get() + inverse.get();
    const seen = vi.fn();
    const stop =
      kind === "computed"
        ? computed(sum).subscribe(seen, { sync: true })
        : watch(
            () => {
              seen(sum());
            },
            { sync: true },
          );
    expect(() =>
      batch(() => {
        extra.set(2);
        source.set(0);
      }),
    ).toThrow("zero");
    source.set(5);
    source.set(10);
    expect(seen.mock.calls).toEqual([[6], [4], [3]]);
    stop();
  });
});

it("tracks a failed read on a new branch and completes the derived input list on retry", () => {
  const enabled = writable(false);
  const a = writable(1);
  const b = writable(0);
  const second = computed(() => {
    if (!b.get()) throw new Error("missing");
    return b.get();
  });
  const equal = vi.fn((x, y) => x === y);
  const c = writable(3);
  const sum = derived([a, second, c], (x, y, z) => x + y + z, { equal });
  const result = computed(() => (enabled.get() ? sum.get() : -1));
  const callback = vi.fn();
  const stop = result.subscribe(callback, { sync: true });
  expect(() => enabled.set(true)).toThrow("missing");
  b.set(2);
  expect(equal).not.toHaveBeenCalled();
  c.set(4);
  expect(callback.mock.calls).toEqual([[-1], [6], [7]]);
  stop();
});

const factories = [
  {
    name: "computed",
    create: (source: Readable<number>, fn: (value: number) => number, equal?: EqualityConfig<number>) =>
      computed(() => fn(source.get()), { equal }),
  },
  {
    name: "derived",
    create: (source: Readable<number>, fn: (value: number) => number, equal?: EqualityConfig<number>) =>
      derived(source, fn, { equal }),
  },
];

describe.each(factories)("$name failures", ({ create }) => {
  it.each(["computation", "equality"])(
    "preserves the published output and supports explicit rebuilding after %s fails",
    (kind) => {
      const source = writable(0);
      const error = new Error(kind);
      let failed = false;
      const build = () =>
        create(
          source,
          (value) => {
            if (failed && kind === "computation") {
              throw error;
            }
            return value * 2;
          },
          (a, b) => {
            if (failed && kind === "equality") {
              throw error;
            }
            return a === b;
          },
        );
      const input = build();
      const output = computed(() => input.get() + 1);
      const callback = vi.fn();
      const stop = output.subscribe(callback, { sync: true });
      failed = true;
      expect(() => source.set(1)).toThrow(error);
      expect(callback.mock.calls).toEqual([[1]]);
      stop();
      output.dispose();
      input.dispose();
      expect(input.get()).toBe(0);
      const frozen = derived(input, (value) => value + 10);
      expect(frozen.get()).toBe(10);
      failed = false;
      const fresh = build();
      const stopFresh = fresh.subscribe(callback, { sync: true });
      source.set(2);
      expect(callback.mock.calls).toEqual([[1], [2], [4]]);
      expect(frozen.get()).toBe(10);
      stopFresh();
    },
  );

  it("retries a failed equality check on the next write", () => {
    const source = writable(1);
    const input = create(
      source,
      (x) => x,
      (a, b) => {
        if (b === 2) throw new Error("equality");
        return a === b;
      },
    );
    const callback = vi.fn();
    const stop = input.subscribe(callback, { sync: true });
    expect(() => source.set(2)).toThrow("equality");
    source.set(3);
    expect(callback.mock.calls).toEqual([[1], [3]]);
    stop();
  });

  it("publishes only successful changes across a failure", () => {
    const source = writable(1);
    const input = create(source, (value) => {
      if (!value) throw new Error("zero");
      return value;
    });
    const seen = vi.fn();
    const stop = input.subscribe(seen, { sync: true });
    expect(() => source.set(0)).toThrow("zero");
    source.set(1);
    expect(input.get()).toBe(1);
    source.set(2);
    expect(seen.mock.calls).toEqual([[1], [2]]);
    stop();
  });

  it("rejects self-disposal before mutating the graph in development", () => {
    const source = writable(1);
    const input = create(source, (value) => {
      if (value === 0) input.dispose();
      return value * 10;
    });
    const seen = vi.fn();
    const stop = input.subscribe(seen, { sync: true });
    expect(() => source.set(0)).toThrow("dispose during computation");
    expect(inspect(input)?.disposed).toBe(false);
    source.set(2);
    expect(seen.mock.calls).toEqual([[10], [20]]);
    stop();
  });

  it("detects a cycle and permits explicit disposal", () => {
    const source = writable(0);
    let node: Owned<Readable<number>>;
    node = create(source, () => node.get());
    expect(() => node.get()).toThrow("loop detected");
    node.dispose();
    expect(() => source.set(1)).not.toThrow();
    const fresh = create(source, (value) => value + 1);
    expect(fresh.get()).toBe(2);
  });
});
