import { describe, expect, it, vi } from "vitest";
import {
  DETACHED_DISPOSER,
  type EventChannel,
  type EventListenOptions,
  event,
  type Listener,
  type Owned,
  type ReadonlyEventChannel,
  scope,
} from "../../src";
import { setDevMode } from "../setup";

describe("event (single-channel)", () => {
  it("subscribes, emits payloads and dataless events, and tracks has()", () => {
    const ping = event();
    let pings = 0;
    expect(ping.has()).toBe(false);
    const stopPing = ping.on(() => {
      pings++;
    });
    expect(ping.has()).toBe(true);
    ping.emit();
    expect(pings).toBe(1);
    stopPing();
    expect(ping.has()).toBe(false);
    ping.emit();
    expect(pings).toBe(1);

    const msg = event<string>();
    const seen: string[] = [];
    const fn = (v: string) => seen.push(v);
    // Registering the same function twice creates two independent subscriptions
    const stop1 = msg.on(fn);
    const stop2 = msg.on(fn);
    expect(msg.has()).toBe(true);
    msg.emit("a");
    expect(seen).toEqual(["a", "a"]);

    stop1();
    // Idempotent unsubscribe
    stop1();
    expect(msg.has()).toBe(true);
    msg.emit("b");
    expect(seen).toEqual(["a", "a", "b"]);

    stop2();
    expect(msg.has()).toBe(false);
    msg.emit("c");
    expect(seen).toEqual(["a", "a", "b"]);
  });

  it("unlinks head, middle, and tail listeners cleanly", () => {
    const ev = event<number>();
    const order: string[] = [];
    const s1 = ev.on(() => order.push("1"));
    const s2 = ev.on(() => order.push("2"));
    const s3 = ev.on(() => order.push("3"));
    const s4 = ev.on(() => order.push("4"));

    // Remove middle
    s2();
    // Remove tail
    s4();
    // Remove head
    s1();
    ev.emit(0);
    expect(order).toEqual(["3"]);
    expect(ev.has()).toBe(true);

    // Append again to verify tail pointer integrity
    const s5 = ev.on(() => order.push("5"));
    ev.emit(1);
    expect(order).toEqual(["3", "3", "5"]);

    s3();
    s5();
    expect(ev.has()).toBe(false);
  });

  it("supports { once: true } with re-entrant safety and scope auto-detachment", () => {
    const s = scope();
    const ev = s.use(event<number>());
    const seen: number[] = [];

    const stopOnce = s.use(
      ev.on(
        (n) => {
          seen.push(n);
          // Re-entrant emit must NOT trigger the once listener again
          ev.emit(n + 100);
        },
        { once: true },
      ),
    );
    expect(s.size).toBe(2);
    expect(ev.has()).toBe(true);

    ev.emit(1);
    expect(seen).toEqual([1]);
    expect(ev.has()).toBe(false);
    // Detached from parent scope automatically on fire
    expect(s.size).toBe(1);
    // Manual stop after fire is a no-op
    stopOnce();

    // Unsubscribing a once listener before it fires prevents execution
    const early = ev.on(() => seen.push(999), { once: true });
    early();
    ev.emit(2);
    expect(seen).toEqual([1]);

    s.dispose();
  });

  it("enforces strict re-entrancy snapshots on add, remove, tail replacement, nested emit, clear, and dispose", () => {
    // 1. Adding during emit does not fire in current wave
    const ev1 = event<number>();
    const log1: string[] = [];
    ev1.on((n) => {
      log1.push(`a:${n}`);
      if (n === 1) {
        ev1.on((m) => log1.push(`late:${m}`));
      }
    });
    ev1.on((n) => log1.push(`b:${n}`));
    ev1.emit(1);
    ev1.emit(2);
    expect(log1).toEqual(["a:1", "b:1", "a:2", "b:2", "late:2"]);

    // 2. Deleting old tail AND adding new listener during emit must NOT fire the new listener
    const ev2 = event<number>();
    const log2: string[] = [];
    let stopTail!: () => void;
    ev2.on((n) => {
      log2.push(`head:${n}`);
      stopTail();
      ev2.on((m) => log2.push(`new:${m}`));
    });
    stopTail = ev2.on((n) => log2.push(`tail:${n}`));
    ev2.emit(1);
    expect(log2).toEqual(["head:1"]);

    // 3. Self-removal + nested emit preserves outer traversal and drains deferred dead stack
    const ev3 = event<number>();
    const log3: string[] = [];
    let stopA!: () => void;
    let stopB!: () => void;
    stopA = ev3.on((n) => {
      log3.push(`A:${n}`);
      if (n === 1) {
        stopA();
        ev3.emit(2);
      }
    });
    stopB = ev3.on((n) => {
      log3.push(`B:${n}`);
      if (n === 2) {
        stopB();
      }
    });
    ev3.on((n) => log3.push(`C:${n}`));
    ev3.emit(1);
    // In emit(1): A removes itself, runs emit(2) -> B removes itself, C runs; back in emit(1): B is dead (skipped), C runs
    expect(log3).toEqual(["A:1", "B:2", "C:2", "C:1"]);

    // 4. clear() mid-emit skips remaining listeners and keeps channel usable
    const ev4 = event<number>();
    const log4: string[] = [];
    ev4.on((n) => {
      log4.push(`first:${n}`);
      ev4.clear();
    });
    ev4.on((n) => log4.push(`second:${n}`));
    ev4.emit(1);
    expect(log4).toEqual(["first:1"]);
    expect(ev4.has()).toBe(false);
    ev4.on((n) => log4.push(`after:${n}`));
    ev4.emit(2);
    expect(log4).toEqual(["first:1", "after:2"]);

    // 5. dispose() mid-emit skips remaining listeners
    const ev5 = event<number>();
    const log5: string[] = [];
    ev5.on((n) => {
      log5.push(`first:${n}`);
      ev5.dispose();
    });
    ev5.on((n) => log5.push(`second:${n}`));
    ev5.emit(1);
    expect(log5).toEqual(["first:1"]);
    expect(ev5.has()).toBe(false);

    // 6. Nested cross-channel emit clearing both outer and inner channels
    const outer = event<number>();
    const inner = event<number>();
    const crossLog: string[] = [];
    outer.on((n) => {
      crossLog.push(`outer1:${n}`);
      inner.emit(n * 10);
    });
    outer.on((n) => crossLog.push(`outer2:${n}`));
    inner.on((n) => {
      crossLog.push(`inner1:${n}`);
      outer.clear();
      inner.clear();
    });
    inner.on((n) => crossLog.push(`inner2:${n}`));
    outer.emit(1);
    expect(crossLog).toEqual(["outer1:1", "inner1:10"]);
    expect(outer.has()).toBe(false);
    expect(inner.has()).toBe(false);
  });

  it("propagates single errors directly and aggregates multiple listener errors", () => {
    // Single-listener fast path throws directly
    const evFast = event<void>();
    const eFast = new Error("fast");
    evFast.on(() => {
      throw eFast;
    });
    expect(() => evFast.emit()).toThrow(eFast);

    // Multi-listener isolates errors and rethrows single error directly
    const evSingle = event<void>();
    const ran: string[] = [];
    const e1 = new Error("e1");
    evSingle.on(() => {
      ran.push("a");
      throw e1;
    });
    evSingle.on(() => {
      ran.push("b");
    });
    expect(() => evSingle.emit()).toThrow(e1);
    expect(ran).toEqual(["a", "b"]);

    // Multiple throws aggregate into AggregateError
    const evMulti = event<void>();
    const e2 = new Error("e2");
    evMulti.on(() => {
      throw e1;
    });
    evMulti.on(() => {
      throw e2;
    });
    try {
      evMulti.emit();
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(AggregateError);
      expect((err as AggregateError).errors).toEqual([e1, e2]);
    }
  });

  it("clear() and dispose() detach from scopes and enforce post-dispose semantics in dev and prod", () => {
    const parent = scope();
    const subScope = scope();
    const ev = parent.use(event<number>());

    // clear() on empty channel is a no-op
    ev.clear();

    const stop = subScope.use(ev.on(() => {}));
    expect(subScope.size).toBe(1);
    ev.clear();
    expect(ev.has()).toBe(false);
    expect(subScope.size).toBe(0);
    // Calling stale stop after clear is safe no-op
    stop();

    subScope.use(ev.on(() => {}));
    expect(parent.size).toBe(1);
    expect(subScope.size).toBe(1);

    // Early dispose detaches both ev from parent and listeners from subScope
    ev.dispose();
    // Idempotent dispose
    ev.dispose();
    expect(parent.size).toBe(0);
    expect(subScope.size).toBe(0);
    expect(ev.has()).toBe(false);

    // Post-dispose on() returns DETACHED_DISPOSER (not retained by scope)
    const noop = subScope.use(ev.on(() => {}));
    expect(noop).toBe(DETACHED_DISPOSER);
    expect(subScope.size).toBe(0);

    // Post-dispose clear() is a no-op
    ev.clear();

    // Post-dispose emit() throws in __DEV__ and logs stack
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => ev.emit(1)).toThrow("disposed");
    expect(errSpy).toHaveBeenCalledWith("EventChannel disposed at:", expect.any(Error));
    errSpy.mockRestore();

    // Post-dispose emit() is a silent no-op in prod
    setDevMode(false);
    const evProd = event<number>();
    evProd.dispose();
    expect(evProd.on(() => {})).toBe(DETACHED_DISPOSER);
    expect(() => evProd.emit(1)).not.toThrow();

    // Disposed in prod (no __dev_disposed_at), then emitted in dev throws without logging undefined stack
    setDevMode(true);
    const errSpy2 = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => evProd.emit(1)).toThrow("disposed");
    expect(errSpy2).not.toHaveBeenCalled();
    errSpy2.mockRestore();

    parent.dispose();
    subScope.dispose();
  });

  it("supports lazy prototype forwarding and readonly narrowing cleanly", () => {
    class Editor {
      readonly #s = scope();
      #save?: Owned<EventChannel<string>>;

      onSave(fn: Listener<string>, options?: EventListenOptions) {
        return (this.#save ??= this.#s.use(event<string>())).on(fn, options);
      }

      get saveChannel(): ReadonlyEventChannel<string> {
        return (this.#save ??= this.#s.use(event<string>()));
      }

      save(id: string) {
        if (this.#save?.has()) {
          this.#save.emit(id);
        }
      }

      dispose() {
        this.#s.dispose();
      }
    }

    const editor = new Editor();
    // Cold emit without any subscribers does nothing
    editor.save("cold");

    const seen: string[] = [];
    const onceSeen: string[] = [];
    const s = scope();
    s.use(editor.onSave((id) => seen.push(id)));
    s.use(editor.onSave((id) => onceSeen.push(id), { once: true }));
    expect(editor.saveChannel.has()).toBe(true);

    editor.save("doc-1");
    editor.save("doc-2");
    expect(seen).toEqual(["doc-1", "doc-2"]);
    expect(onceSeen).toEqual(["doc-1"]);

    s.dispose();
    expect(editor.saveChannel.has()).toBe(false);
    editor.dispose();
  });
});
