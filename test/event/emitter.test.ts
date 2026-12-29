import { describe, expect, it, vi } from "vitest";
import { type AnyEventData, DETACHED_DISPOSER, emitter, type ReadonlyEmitter, scope } from "../../src";
import { setDevMode } from "../setup";

interface TestEvents {
  ping: void;
  msg: string;
  count: number;
}

describe("emitter (multi-channel)", () => {
  it("subscribes, emits named and symbol events, distinguishes 0 vs '0', and tracks has()", () => {
    const sym = Symbol("sym");
    const bus = emitter<TestEvents & { [sym]: boolean }>();
    expect(bus.has()).toBe(false);
    expect(bus.has("ping")).toBe(false);

    // Emit with zero listeners is a no-op
    bus.emit("ping");
    bus.emit("msg", "nobody");

    const log: unknown[] = [];
    const stopPing = bus.on("ping", () => log.push("ping"));
    const stopMsg = bus.on("msg", (m) => log.push(`msg:${m}`));
    const stopSym = bus.on(sym, (b) => log.push(`sym:${b}`));

    expect(bus.has()).toBe(true);
    expect(bus.has("ping")).toBe(true);
    expect(bus.has("count")).toBe(false);

    bus.emit("ping");
    bus.emit("msg", "hi");
    bus.emit(sym, true);
    expect(log).toEqual(["ping", "msg:hi", "sym:true"]);

    stopPing();
    stopPing(); // idempotent
    stopMsg();
    stopSym();
    expect(bus.has()).toBe(false);

    // Map-backed emitter distinguishes numeric key 0 from string key "0"
    const dynBus = emitter<Record<PropertyKey, string>>();
    const dynLog: string[] = [];
    const sNum = dynBus.on(0, (v) => dynLog.push(`num:${v}`));
    const sStr = dynBus.on("0", (v) => dynLog.push(`str:${v}`));
    dynBus.emit(0, "a");
    dynBus.emit("0", "b");
    expect(dynLog).toEqual(["num:a", "str:b"]);
    sNum();
    sStr();
  });

  it("unlinks head, middle, and tail on named channels and onAny", () => {
    const bus = emitter<{ a: number }>();
    const out: string[] = [];
    const a1 = bus.on("a", () => out.push("a1"));
    const a2 = bus.on("a", () => out.push("a2"));
    const a3 = bus.on("a", () => out.push("a3"));
    const w1 = bus.onAny(() => out.push("w1"));
    const w2 = bus.onAny(() => out.push("w2"));
    const w3 = bus.onAny(() => out.push("w3"));
    expect(bus.has()).toBe(true);

    a2();
    a1();
    w2();
    w3();
    bus.emit("a", 1);
    expect(out).toEqual(["a3", "w1"]);
    expect(bus.has("a")).toBe(true);

    a3();
    w1();
    expect(bus.has()).toBe(false);
    expect(bus.has("a")).toBe(false);
  });

  it("delivers discriminated payloads to onAny, reflects onAny in has(key), and supports { once: true }", () => {
    const s = scope();
    const bus = s.use(emitter<{ open: void; data: number }>());
    const ro: ReadonlyEmitter<{ open: void; data: number }> = bus;
    const anySeen: AnyEventData<{ open: void; data: number }>[] = [];
    const onceSeen: number[] = [];

    const stopAny = s.use(ro.onAny((e) => anySeen.push(e)));
    expect(ro.has("data")).toBe(true);
    expect(ro.has("open")).toBe(true);
    expect(ro.has()).toBe(true);

    s.use(ro.on("data", (n) => onceSeen.push(n), { once: true }));

    bus.emit("open");
    bus.emit("data", 7);
    bus.emit("data", 8);

    expect(onceSeen).toEqual([7]);
    expect(anySeen).toEqual([
      { event: "open", data: undefined },
      { event: "data", data: 7 },
      { event: "data", data: 8 },
    ]);
    expect(ro.has()).toBe(true);

    // onAny with { once: true }
    const anyOnce: unknown[] = [];
    s.use(ro.onAny((e) => anyOnce.push(e), { once: true }));
    bus.emit("data", 9);
    bus.emit("data", 10);
    expect(anyOnce).toEqual([{ event: "data", data: 9 }]);

    stopAny();
    expect(ro.has("data")).toBe(false);
    expect(ro.has()).toBe(false);
    s.dispose();
  });

  it("enforces strict snapshots and cross-channel error isolation between named and onAny", () => {
    // 1. Named listener (single fast path) adding onAny mid-emit does NOT fire onAny in same emit
    const bus1 = emitter<{ x: number }>();
    const log1: string[] = [];
    bus1.on("x", (n) => {
      log1.push(`named:${n}`);
      if (n === 1) {
        bus1.onAny((e) => log1.push(`any:${e.event}:${e.data}`));
      }
    });
    bus1.emit("x", 1);
    bus1.emit("x", 2);
    expect(log1).toEqual(["named:1", "named:2", "any:x:2"]);

    // 2. Multi-listener named pass adding onAny mid-emit does NOT fire onAny in same emit
    const bus2 = emitter<{ x: number }>();
    const log2: string[] = [];
    bus2.on("x", (n) => {
      log2.push(`n1:${n}`);
      if (n === 1) {
        bus2.onAny((e) => log2.push(`any:${e.data}`));
      }
    });
    bus2.on("x", (n) => log2.push(`n2:${n}`));
    bus2.emit("x", 1);
    bus2.emit("x", 2);
    expect(log2).toEqual(["n1:1", "n2:1", "n1:2", "n2:2", "any:2"]);

    // 3. Named listener removing onAny mid-emit skips onAny
    const bus3 = emitter<{ x: number }>();
    const log3: string[] = [];
    let stopAny!: () => void;
    bus3.on("x", () => {
      log3.push("named");
      stopAny();
    });
    stopAny = bus3.onAny(() => log3.push("any"));
    bus3.emit("x", 1);
    expect(log3).toEqual(["named"]);

    // 4. Named throws E1, onAny STILL runs; if onAny throws E2 -> AggregateError([E1, E2])
    const bus4 = emitter<{ x: number }>();
    const e1 = new Error("named-err");
    const e2 = new Error("any-err");
    const log4: string[] = [];
    bus4.on("x", () => {
      log4.push("named");
      throw e1;
    });
    bus4.onAny(() => {
      log4.push("any");
      throw e2;
    });
    try {
      bus4.emit("x", 1);
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(AggregateError);
      expect((err as AggregateError).errors).toEqual([e1, e2]);
    }
    expect(log4).toEqual(["named", "any"]);
  });

  it("clear(event) and clear() detach from scopes and leave unaffected channels intact", () => {
    const s = scope();
    const bus = emitter<{ a: number; b: number }>();
    // No-op clears on empty emitter
    bus.clear();
    bus.clear("a");

    s.use(bus.on("a", () => {}));
    s.use(bus.on("a", () => {}));
    s.use(bus.on("b", () => {}));
    s.use(bus.onAny(() => {}));
    expect(bus.has()).toBe(true);
    expect(s.size).toBe(4);

    // Clear only "a": drops 2 listeners, leaves "b" and onAny
    bus.clear("a");
    expect(s.size).toBe(2);
    expect(bus.has("a")).toBe(true); // onAny still active
    // Clear missing key is a no-op
    bus.clear("a");
    expect(s.size).toBe(2);

    // Clear all: drops "b" and onAny
    bus.clear();
    expect(bus.has()).toBe(false);
    expect(s.size).toBe(0);

    // Clear only named when no onAny exists
    s.use(bus.on("b", () => {}));
    bus.clear();
    expect(bus.has()).toBe(false);

    // Clear only onAny when no map exists
    s.use(bus.onAny(() => {}));
    bus.clear();
    expect(bus.has()).toBe(false);

    s.dispose();
  });

  it("dispose() detaches from scopes and enforces post-dispose behavior in dev and prod", () => {
    const parent = scope();
    const child = scope();
    const bus = parent.use(emitter<{ a: number }>());

    const stopA = child.use(bus.on("a", () => {}));
    const stopAny = child.use(bus.onAny(() => {}));
    expect(parent.size).toBe(1);
    expect(child.size).toBe(2);

    bus.dispose();
    bus.dispose(); // idempotent
    expect(parent.size).toBe(0);
    expect(child.size).toBe(0);
    expect(bus.has()).toBe(false);
    expect(bus.has("a")).toBe(false);

    // Calling stale stops after dispose is a safe no-op
    stopA();
    stopAny();

    // Post-dispose subscriptions return DETACHED_DISPOSER
    expect(child.use(bus.on("a", () => {}))).toBe(DETACHED_DISPOSER);
    expect(child.use(bus.onAny(() => {}))).toBe(DETACHED_DISPOSER);
    expect(child.size).toBe(0);

    // Post-dispose clear() is a no-op
    bus.clear();
    bus.clear("a");

    // Post-dispose emit() throws in dev
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => bus.emit("a", 1)).toThrow("disposed");
    expect(errSpy).toHaveBeenCalledWith("Emitter disposed at:", expect.any(Error));
    errSpy.mockRestore();

    // Post-dispose emit() is a no-op in prod
    setDevMode(false);
    const busProd = emitter<{ a: number }>();
    busProd.onAny(() => {});
    busProd.dispose();
    expect(busProd.on("a", () => {})).toBe(DETACHED_DISPOSER);
    expect(busProd.onAny(() => {})).toBe(DETACHED_DISPOSER);
    expect(() => busProd.emit("a", 1)).not.toThrow();

    // Also test disposing empty emitter without map or anyHead
    const emptyBus = emitter<{ a: number }>();
    emptyBus.dispose();
    expect(emptyBus.has()).toBe(false);

    parent.dispose();
    child.dispose();
  });

  it("caps cached empty slots for ephemeral keys and handles slot replacement during once", () => {
    const bus = emitter<Record<string, number>>();
    // Warm up >16 distinct ephemeral keys and unsubscribe each
    for (let i = 0; i < 25; i++) {
      const stop = bus.on(`k-${i}`, () => {});
      expect(bus.has(`k-${i}`)).toBe(true);
      expect(bus.has()).toBe(true);
      stop();
      expect(bus.has(`k-${i}`)).toBe(false);
    }
    expect(bus.has()).toBe(false);
    // clear() on bus with only cached empty slots is a no-op
    bus.clear();
    expect(bus.has()).toBe(false);

    // clear(key) + re-subscribe inside { once: true } replaces the slot while >16 keys exist
    const seen: number[] = [];
    const liveStops: (() => void)[] = [];
    for (let i = 0; i < 17; i++) {
      liveStops.push(bus.on(`live-${i}`, () => {}));
    }
    bus.on(
      "swap",
      (v) => {
        seen.push(v);
        bus.clear("swap");
        bus.on("swap", (v2) => seen.push(v2 * 10));
      },
      { once: true },
    );
    bus.emit("swap", 2);
    bus.emit("swap", 3);
    expect(seen).toEqual([2, 30]);

    // clear() inside { once: true } leaves map null cleanly
    bus.on(
      "wipe",
      () => {
        bus.clear();
      },
      { once: true },
    );
    bus.emit("wipe", 1);
    expect(bus.has()).toBe(false);
    for (const s of liveStops) {
      s();
    }
    bus.dispose();
  });
});
