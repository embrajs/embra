import { describe, expect, it, vi } from "vitest";
import { DETACHED_DISPOSER, emitter, event, remit, scope, until, writable } from "../../src";
import { createLeakTracker, trackLeaks } from "../../src/debug";
import { setDevMode } from "../setup";

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("remit (lazy bridges for event and emitter)", () => {
  it("activates single-channel remit on 0->1, tears down on 1->0, supports Scope/IDisposable/void, and restarts", () => {
    const ev = event<number>();
    let starts = 0;
    let stops = 0;
    let trigger!: (n: number) => void;

    const stopRemit = remit(ev, (emit, ctx) => {
      starts++;
      expect(ctx.aborted).toBe(false);
      trigger = emit;
      const inner = scope();
      inner.use(() => {
        stops++;
      });
      return inner;
    });

    expect(starts).toBe(0);
    const seen: number[] = [];
    const s1 = ev.on((n) => seen.push(n));
    expect(starts).toBe(1);
    expect(stops).toBe(0);

    const s2 = ev.on((n) => seen.push(n * 10));
    expect(starts).toBe(1); // 1->2 does not restart

    trigger(3);
    expect(seen).toEqual([3, 30]);

    s1();
    expect(stops).toBe(0); // 2->1 stays active

    s2();
    expect(stops).toBe(1); // 1->0 tears down
    // Stale emit after deactivation is ignored
    trigger(99);
    expect(seen).toEqual([3, 30]);

    // Re-subscribing restarts
    const s3 = ev.on((n) => seen.push(n));
    expect(starts).toBe(2);
    trigger(4);
    expect(seen).toEqual([3, 30, 4]);

    // Early stopRemit tears down and detaches
    stopRemit();
    stopRemit(); // idempotent
    expect(stops).toBe(2);
    trigger(5);
    expect(seen).toEqual([3, 30, 4]);

    // New subscriber no longer triggers removed remit
    s3();
    const s4 = ev.on(() => {});
    expect(starts).toBe(2);

    // Remit returning undefined/void on already-active channel starts immediately
    let voidStarts = 0;
    const stopVoid = remit(ev, () => {
      voidStarts++;
    });
    expect(voidStarts).toBe(1);
    s4();
    stopVoid();
    ev.dispose();
  });

  it("keeps remit registered across clear() and permanently tears down & detaches on dispose()", () => {
    const s = scope();
    const ev = event<string>();
    let starts = 0;
    let stops = 0;

    const stopRemit = s.use(
      remit(ev, (emit) => {
        starts++;
        emit("boot");
        return () => {
          stops++;
        };
      }),
    );

    const seen: string[] = [];
    ev.on((v) => seen.push(v));
    expect(starts).toBe(1);
    expect(seen).toEqual(["boot"]);

    // clear() stops active relay but keeps it registered
    ev.clear();
    expect(stops).toBe(1);
    expect(s.size).toBe(1);

    ev.on((v) => seen.push(v));
    expect(starts).toBe(2);
    expect(seen).toEqual(["boot", "boot"]);

    // dispose() permanently tears down and detaches stopRemit from scope
    ev.dispose();
    expect(stops).toBe(2);
    expect(s.size).toBe(0);
    stopRemit(); // safe no-op

    s.dispose();
  });

  it("defers 1->0 remit teardown until after { once: true } callback, avoids 1->0->1 flap, and aggregates errors", () => {
    const order: string[] = [];
    const ev = event<number>();
    let fire!: (n: number) => void;
    let stops = 0;

    remit(ev, (emit) => {
      order.push("start");
      fire = emit;
      return () => {
        stops++;
        order.push("stop");
      };
    });

    // 1. Re-subscribing inside once callback prevents 1->0->1 flap
    ev.on(
      (n) => {
        order.push(`once:${n}`);
        ev.on((m) => order.push(`next:${m}`));
      },
      { once: true },
    );
    fire(1);
    expect(stops).toBe(0);
    expect(order).toEqual(["start", "once:1"]);

    // 2. Without re-subscribing, callback runs before teardown
    ev.clear();
    order.length = 0;
    ev.on((n) => order.push(`once:${n}`), { once: true });
    fire(2);
    expect(order).toEqual(["start", "once:2", "stop"]);

    // 3. Both listener and remit teardown throw -> AggregateError (listener still ran!)
    const evErr = event<number>();
    const eListener = new Error("listener");
    const eTeardown = new Error("teardown");
    let fireErr!: (n: number) => void;
    remit(evErr, (emit) => {
      fireErr = emit;
      return () => {
        throw eTeardown;
      };
    });
    evErr.on(
      () => {
        throw eListener;
      },
      { once: true },
    );
    try {
      fireErr(1);
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(AggregateError);
      expect((err as AggregateError).errors).toEqual([eListener, eTeardown]);
    }

    // 4. Sync emit inside setup fires last once listener -> sync returned disposer is immediately disposed
    const evSync = event<number>();
    let syncDisposed = false;
    const syncSeen: number[] = [];
    remit(evSync, (emit, ctx) => {
      emit(42);
      expect(ctx.aborted).toBe(true);
      // Reading signal after abort returns an already-aborted signal
      expect(ctx.signal.aborted).toBe(true);
      return () => {
        syncDisposed = true;
      };
    });
    evSync.on((n) => syncSeen.push(n), { once: true });
    expect(syncSeen).toEqual([42]);
    expect(syncDisposed).toBe(true);
    expect(evSync.has()).toBe(false);
  });

  it("atomically rolls back synchronous activation errors on event and emitter", () => {
    // 1. EventChannel: R1 succeeds, R2 throws -> listener rolled back and R1 torn down
    const ev = event<number>();
    let r1Stopped = 0;
    const r2Err = new Error("r2-boom");
    let abortObserved = false;
    remit(ev, () => () => {
      r1Stopped++;
    });
    remit(ev, (_emit, ctx) => {
      ctx.signal.addEventListener("abort", () => {
        abortObserved = true;
      });
      throw r2Err;
    });
    expect(() => ev.on(() => {})).toThrow(r2Err);
    expect(ev.has()).toBe(false);
    expect(r1Stopped).toBe(1);
    expect(abortObserved).toBe(true);

    // 2. Rollback aggregates both setup error and rollback teardown error
    const ev2 = event<number>();
    const tdErr = new Error("td-err");
    remit(ev2, () => () => {
      throw tdErr;
    });
    remit(ev2, () => {
      throw r2Err;
    });
    try {
      ev2.on(() => {});
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(AggregateError);
      expect((err as AggregateError).errors).toEqual([r2Err, tdErr]);
    }
    expect(ev2.has()).toBe(false);

    // 3. Re-entrant clear() before throw (sub already removed) still rethrows cleanly
    const ev3 = event<number>();
    remit(ev3, () => {
      ev3.clear();
      throw r2Err;
    });
    expect(() => ev3.on(() => {})).toThrow(r2Err);
    expect(ev3.has()).toBe(false);

    // 4. remit() on already-active channel throwing synchronously rolls back the relay
    const ev4 = event<number>();
    ev4.on(() => {});
    expect(() =>
      remit(ev4, () => {
        throw r2Err;
      }),
    ).toThrow(r2Err);
    // Subsequent clear + re-subscribe must not invoke the rolled-back relay
    ev4.clear();
    expect(() => ev4.on(() => {})).not.toThrow();

    // 5. Re-entrant 1->0->1 inside setup before throwing does NOT clobber newer activation
    const ev5 = event<number>();
    let calls = 0;
    let gen2Stopped = false;
    remit(ev5, () => {
      calls++;
      if (calls === 1) {
        ev5.clear();
        ev5.on(() => {}); // triggers calls === 2
        throw r2Err;
      }
      return () => {
        gen2Stopped = true;
      };
    });
    expect(() => ev5.on(() => {})).toThrow(r2Err);
    expect(calls).toBe(2);
    expect(gen2Stopped).toBe(false);
    ev5.dispose();
    expect(gen2Stopped).toBe(true);

    // 6. Same rollback for Emitter.on and Emitter.onAny (including teardown error aggregation)
    const bus = emitter<{ a: number; b: number }>();
    let aStopped = 0;
    remit(bus, "a", () => () => {
      aStopped++;
    });
    remit(bus, "a", () => {
      throw r2Err;
    });
    expect(() => bus.on("a", () => {})).toThrow(r2Err);
    expect(bus.has()).toBe(false);
    expect(aStopped).toBe(1);

    const busTd = emitter<{ a: number }>();
    remit(busTd, "a", () => () => {
      throw tdErr;
    });
    remit(busTd, "a", () => {
      throw r2Err;
    });
    try {
      busTd.on("a", () => {});
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(AggregateError);
      expect((err as AggregateError).errors).toEqual([r2Err, tdErr]);
    }

    const busAny = emitter<{ a: number }>();
    let anyStopped = 0;
    remit(busAny, "a", () => () => {
      anyStopped++;
    });
    remit(busAny, () => {
      throw r2Err;
    });
    expect(() => busAny.onAny(() => {})).toThrow(r2Err);
    expect(busAny.has()).toBe(false);
    expect(anyStopped).toBe(1);

    const busAnyTd = emitter<{ a: number }>();
    remit(busAnyTd, "a", () => () => {
      throw tdErr;
    });
    remit(busAnyTd, () => {
      throw r2Err;
    });
    try {
      busAnyTd.onAny(() => {});
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(AggregateError);
      expect((err as AggregateError).errors).toEqual([r2Err, tdErr]);
    }

    // 7. Re-entrant dispose() during already-active remit() setup before throwing
    const ev6 = event<number>();
    ev6.on(() => {});
    expect(() =>
      remit(ev6, () => {
        ev6.dispose();
        throw r2Err;
      }),
    ).toThrow(r2Err);
    expect(ev6.has()).toBe(false);

    // 8. Partial rollback preserves relays kept alive by re-entrant subscriptions (Trace C)
    const evPartial = event<number>();
    let r1PartialStopped = 0;
    remit(evPartial, (emit) => {
      emit(1);
      return () => {
        r1PartialStopped++;
      };
    });
    remit(evPartial, () => {
      throw r2Err;
    });
    expect(() =>
      evPartial.on(() => {
        evPartial.on(() => {});
      }),
    ).toThrow(r2Err);
    expect(evPartial.has()).toBe(true);
    expect(r1PartialStopped).toBe(0);
    evPartial.dispose();
    expect(r1PartialStopped).toBe(1);

    // Same partial rollback & cleared-before-throw for Emitter.on and Emitter.onAny
    const busPartial = emitter<{ a: number }>();
    let busR1Stopped = 0;
    remit(busPartial, "a", (emit) => {
      emit(1);
      return () => {
        busR1Stopped++;
      };
    });
    remit(busPartial, "a", () => {
      throw r2Err;
    });
    expect(() =>
      busPartial.on("a", () => {
        busPartial.on("a", () => {});
      }),
    ).toThrow(r2Err);
    expect(busPartial.has("a")).toBe(true);
    expect(busR1Stopped).toBe(0);
    busPartial.dispose();

    const busCleared = emitter<{ a: number }>();
    remit(busCleared, "a", () => {
      busCleared.clear();
      throw r2Err;
    });
    expect(() => busCleared.on("a", () => {})).toThrow(r2Err);
    expect(busCleared.has()).toBe(false);

    const busAnyPartial = emitter<{ a: number }>();
    let anyR1Stopped = 0;
    remit(busAnyPartial, (emit) => {
      emit("a", 1);
      return () => {
        anyR1Stopped++;
      };
    });
    remit(busAnyPartial, () => {
      throw r2Err;
    });
    expect(() =>
      busAnyPartial.onAny(() => {
        busAnyPartial.onAny(() => {});
      }),
    ).toThrow(r2Err);
    expect(busAnyPartial.has()).toBe(true);
    expect(anyR1Stopped).toBe(0);
    busAnyPartial.dispose();

    const busAnyCleared = emitter<{ a: number }>();
    remit(busAnyCleared, () => {
      busAnyCleared.clear();
      throw r2Err;
    });
    expect(() => busAnyCleared.onAny(() => {})).toThrow(r2Err);
    expect(busAnyCleared.has()).toBe(false);
  });

  it("handles async Promise remit with immediate unwrap, lazy AbortSignal, until() zero-leak, and 0->1->0->1 races", async () => {
    // 1. Resolved async remit cleans up SYNCHRONOUSLY on dispose (0 leaks in trackLeaks)
    const d1 = deferred<() => void>();
    let cleaned1 = false;
    const ev1 = event<number>();
    let emit1!: (n: number) => void;
    remit(ev1, async (emit) => {
      emit1 = emit;
      return await d1.promise;
    });
    const seen1: number[] = [];
    const stop1 = ev1.on((n) => seen1.push(n));
    d1.resolve(() => {
      cleaned1 = true;
    });
    await d1.promise;
    await Promise.resolve();
    emit1(10);
    expect(seen1).toEqual([10]);
    stop1();
    // Synchronous teardown!
    expect(cleaned1).toBe(true);

    // 2. Real Embra until() cancellation via lazy ctx.signal leaves 0 leaks!
    const report = await (async () => {
      const trackerReport = trackLeaks(() => {
        const s = scope();
        const ready$ = s.use(writable(false));
        const ev = s.use(event<string>());
        remit(ev, async (emit, ctx) => {
          await until(ready$.get, { signal: ctx.signal });
          emit("ready");
        });
        const stop = ev.on(() => {});
        // Cancel before ready$ becomes truthy!
        stop();
        s.dispose();
      });
      await Promise.resolve();
      await Promise.resolve();
      return trackerReport;
    })();
    expect(report.total).toBe(0);

    // 3. 0->1->0->1 flap: gen1 resolves late -> immediately disposed & stale emit suppressed; gen2 works
    const evFlap = event<string>();
    const defA = deferred<() => void>();
    const defB = deferred<() => void>();
    let emitA!: (v: string) => void;
    let emitB!: (v: string) => void;
    let disposedA = false;
    let disposedB = false;
    let call = 0;

    remit(evFlap, async (emit, ctx) => {
      call++;
      if (call === 1) {
        emitA = emit;
        const cleanup = await defA.promise;
        expect(ctx.aborted).toBe(true);
        return cleanup;
      }
      emitB = emit;
      return await defB.promise;
    });

    const received: string[] = [];
    const u1 = evFlap.on((v) => received.push(v));
    u1(); // 1 -> 0 while defA pending
    const u2 = evFlap.on((v) => received.push(v)); // 0 -> 1 starts defB

    defA.resolve(() => {
      disposedA = true;
    });
    defB.resolve(() => {
      disposedB = true;
    });
    await Promise.all([defA.promise, defB.promise]);
    await Promise.resolve();

    expect(disposedA).toBe(true);
    expect(disposedB).toBe(false);
    // Stale emitA is ignored; live emitB delivers
    emitA("ghost");
    emitB("live");
    expect(received).toEqual(["live"]);

    u2();
    expect(disposedB).toBe(true);

    // 4. Async remit returning Promise<void>
    const evVoid = event<void>();
    const defV = deferred<void>();
    remit(evVoid, async () => {
      await defV.promise;
    });
    const uV = evVoid.on(() => {});
    defV.resolve();
    await defV.promise;
    await Promise.resolve();
    uV();

    // 5. Genuine async rejection resets state so next 0->1 can retry (and propagates rejection)
    const evRej = event<void>();
    const genuineErr = new Error("network-down");
    let attempt = 0;
    let retrySucceeded = false;

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      remit(evRej, async () => {
        attempt++;
        if (attempt === 1) {
          throw genuineErr;
        }
        retrySucceeded = true;
      });
      const uRej1 = evRej.on(() => {});
      await new Promise((r) => setTimeout(r, 10));
      expect(unhandled).toEqual([genuineErr]);
      uRej1();

      // Next 0->1 cleanly retries
      const uRej2 = evRej.on(() => {});
      await new Promise((r) => setTimeout(r, 10));
      expect(retrySucceeded).toBe(true);
      uRej2();
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }

    // 6. Async rejection after deactivation with non-abort reason does NOT clobber newer activation
    const evRej2 = event<void>();
    const dOld = deferred<void>();
    const dNew = deferred<void>();
    let nAttempt = 0;
    const unhandled2: unknown[] = [];
    const onUnhandled2 = (reason: unknown) => unhandled2.push(reason);
    process.on("unhandledRejection", onUnhandled2);
    try {
      remit(evRej2, async () => {
        nAttempt++;
        await (nAttempt === 1 ? dOld.promise : dNew.promise);
      });
      const a1 = evRej2.on(() => {});
      a1();
      const a2 = evRej2.on(() => {});
      dOld.reject(genuineErr);
      await new Promise((r) => setTimeout(r, 10));
      expect(unhandled2).toEqual([genuineErr]);
      dNew.resolve();
      await Promise.resolve();
      a2();
    } finally {
      process.off("unhandledRejection", onUnhandled2);
    }

    // 7. Genuine async rejection while active aborts ctx.signal, releases signal-bound resources, and disables stale emit
    const evFail = event<string>();
    const failErr = new Error("setup-boom");
    const dFail = deferred<void>();
    const failSeen: string[] = [];
    let failEmit!: (v: string) => void;
    let failCtxAborted = false;
    let signalAbortedCount = 0;
    const unhandledFail: unknown[] = [];
    const onUnhandledFail = (reason: unknown) => unhandledFail.push(reason);
    process.on("unhandledRejection", onUnhandledFail);
    const failTracker = createLeakTracker();
    try {
      const s = scope();
      const blocker$ = s.use(writable(false));
      let failAttempt = 0;
      let capturedCtx!: { readonly aborted: boolean; readonly signal: AbortSignal };

      remit(evFail, async (emit, ctx) => {
        failAttempt++;
        if (failAttempt === 1) {
          failEmit = emit;
          capturedCtx = ctx;
          ctx.signal.addEventListener("abort", () => {
            signalAbortedCount++;
            failCtxAborted = ctx.aborted;
          });
          // Parallel signal-bound until() must be aborted and release its watch() on rejection
          void until(blocker$.get, { signal: ctx.signal }).catch(() => {});
          await dFail.promise;
        }
      });
      evFail.on((v) => failSeen.push(v));
      dFail.reject(failErr);

      await new Promise((r) => setTimeout(r, 10));
      expect(unhandledFail).toEqual([failErr]);
      expect(capturedCtx.aborted).toBe(true);
      expect(capturedCtx.signal.aborted).toBe(true);
      expect(signalAbortedCount).toBe(1);
      expect(failCtxAborted).toBe(true);

      // Stale emit from the rejected activation must be suppressed even while subscribed and in next generation
      failEmit("ghost-same-gen");
      evFail.clear();
      const stopNext = evFail.on((v) => failSeen.push(v));
      failEmit("ghost-next-gen");
      expect(failSeen).toEqual([]);
      stopNext();
      evFail.dispose();
      s.dispose();
      expect(failTracker.size).toBe(0);
    } finally {
      failTracker.stop();
      process.off("unhandledRejection", onUnhandledFail);
    }

    // 8. Multi-step async remit reading ctx.signal for the FIRST time after deactivation caches signal & suppresses AbortError
    const unhandledPostAbort: unknown[] = [];
    const onUnhandledPostAbort = (reason: unknown) => unhandledPostAbort.push(reason);
    process.on("unhandledRejection", onUnhandledPostAbort);
    const stepTracker = createLeakTracker();
    try {
      const s = scope();
      const ready$ = s.use(writable(false));
      const evStep = s.use(event<string>());
      const step1 = deferred<void>();
      let sig1!: AbortSignal;
      let sig2!: AbortSignal;

      remit(evStep, async (emit, ctx) => {
        await step1.promise;
        // First read of ctx.signal happens AFTER 1 -> 0 deactivation
        sig1 = ctx.signal;
        sig2 = ctx.signal;
        await until(ready$.get, { signal: ctx.signal });
        emit("unreachable");
      });
      const stop = evStep.on(() => {});
      stop(); // 1 -> 0 while step1 is pending and ctx.signal has never been read

      step1.resolve();
      await new Promise((r) => setTimeout(r, 10));
      expect(sig1).toBe(sig2);
      expect(sig1.aborted).toBe(true);
      expect(unhandledPostAbort).toEqual([]);

      // Also verify throwIfAborted() on post-dispose first read suppresses AbortError cleanly
      const evThrow = s.use(event<void>());
      const step2 = deferred<void>();
      remit(evThrow, async (_emit, ctx) => {
        await step2.promise;
        ctx.signal.throwIfAborted();
      });
      evThrow.on(() => {});
      evThrow.dispose();
      step2.resolve();
      await new Promise((r) => setTimeout(r, 10));
      expect(unhandledPostAbort).toEqual([]);

      s.dispose();
      expect(stepTracker.size).toBe(0);
    } finally {
      stepTracker.stop();
      process.off("unhandledRejection", onUnhandledPostAbort);
    }
  });

  it("coordinates named remits, bus-wide remits, onAny, clear, once, and dispose on Emitter", () => {
    const bus = emitter<{ a: number; b: string; ping: void }>();
    let aStarts = 0;
    let aStops = 0;
    let bStarts = 0;
    let bStops = 0;
    let wideStarts = 0;
    let wideStops = 0;
    let emitA!: (n: number) => void;
    let emitWide!: (event: any, data?: any) => void;

    remit(bus, "a", (emit) => {
      aStarts++;
      emitA = emit;
      return () => {
        aStops++;
      };
    });
    remit(bus, "b", () => {
      bStarts++;
      return () => {
        bStops++;
      };
    });
    remit(bus, (emit) => {
      wideStarts++;
      emitWide = emit;
      return () => {
        wideStops++;
      };
    });

    // Activating "a" starts "a" + bus-wide, NOT "b"
    const seen: unknown[] = [];
    const sA = bus.on("a", (n) => seen.push(`a:${n}`));
    expect([aStarts, bStarts, wideStarts]).toEqual([1, 0, 1]);

    emitA(1);
    emitWide("ping");
    emitWide("a", 2);
    expect(seen).toEqual(["a:1", "a:2"]);

    // Adding onAny activates "b" too without restarting "a" or bus-wide
    const sAny = bus.onAny((e) => seen.push(`any:${e.event}:${e.data}`));
    expect([aStarts, bStarts, wideStarts]).toEqual([1, 1, 1]);

    // Clearing "a" while onAny is active keeps "a" remit alive
    bus.clear("a");
    expect([aStops, bStops, wideStops]).toEqual([0, 0, 0]);
    sA(); // already cleared

    // Adding named "b" then removing onAny keeps "b" and bus-wide alive, stops "a"
    const sB = bus.on("b", (v) => seen.push(`b:${v}`));
    sAny();
    expect([aStops, bStops, wideStops]).toEqual([1, 0, 0]);

    // Removing last listener "b" stops "b" and bus-wide; stale emits ignored
    sB();
    expect([aStops, bStops, wideStops]).toEqual([1, 1, 1]);
    emitA(999);
    emitWide("b", "ghost");
    expect(seen).toEqual(["a:1", "a:2"]);

    // clear() all stops all active relays
    bus.onAny(() => {});
    expect([aStarts, bStarts, wideStarts]).toEqual([2, 2, 2]);
    bus.clear();
    expect([aStops, bStops, wideStops]).toEqual([2, 2, 2]);

    // Emitter once deferred teardown for named and onAny (including re-subscribing to avoid flap)
    const busOnce = emitter<{ x: number }>();
    let xStops = 0;
    let xFire!: (n: number) => void;
    remit(busOnce, "x", (emit) => {
      xFire = emit;
      return () => {
        xStops++;
      };
    });
    busOnce.on(
      "x",
      () => {
        busOnce.on("x", () => {});
      },
      { once: true },
    );
    xFire(1);
    expect(xStops).toBe(0);
    busOnce.clear("x");
    expect(xStops).toBe(1);

    busOnce.on("x", () => {}, { once: true });
    xFire(2);
    expect(xStops).toBe(2);

    // onAny once re-subscribing avoids teardown flap; without re-subscribing tears down
    const busAnyOnce = emitter<{ x: number }>();
    let anyWStops = 0;
    remit(busAnyOnce, () => () => {
      anyWStops++;
    });
    busAnyOnce.onAny(
      () => {
        busAnyOnce.onAny(() => {});
      },
      { once: true },
    );
    busAnyOnce.emit("x", 1);
    expect(anyWStops).toBe(0);
    busAnyOnce.clear();
    expect(anyWStops).toBe(1);

    busAnyOnce.onAny(() => {}, { once: true });
    busAnyOnce.emit("x", 2);
    expect(anyWStops).toBe(2);

    // dispose() aggregates multiple relay teardown errors
    const busErr = emitter<{ a: void; b: void }>();
    const e1 = new Error("d1");
    const e2 = new Error("d2");
    remit(busErr, "a", () => () => {
      throw e1;
    });
    remit(busErr, "b", () => () => {
      throw e2;
    });
    busErr.onAny(() => {});
    try {
      busErr.dispose();
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(AggregateError);
      expect((err as AggregateError).errors).toEqual([e1, e2]);
    }
  });

  it("handles remit() on already-disposed event and emitter in dev and prod", () => {
    const ev = event<void>();
    ev.dispose();
    const bus = emitter<{ a: void }>();
    bus.dispose();

    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => remit(ev, () => {})).toThrow("disposed");
    expect(() => remit(bus, "a", () => {})).toThrow("disposed");
    expect(() => remit(bus, () => {})).toThrow("disposed");
    errSpy.mockRestore();

    setDevMode(false);
    let called = false;
    expect(
      remit(ev, () => {
        called = true;
      }),
    ).toBe(DETACHED_DISPOSER);
    expect(
      remit(bus, "a", () => {
        called = true;
      }),
    ).toBe(DETACHED_DISPOSER);
    expect(called).toBe(false);
  });

  it("handles removing a relay during active hook iteration and stopping teardown errors in clear()", () => {
    const ev = event<void>();
    let r2Started = false;
    let stopR2!: () => void;
    remit(ev, () => {
      stopR2();
    });
    stopR2 = remit(ev, () => {
      r2Started = true;
    });
    ev.on(() => {});
    expect(r2Started).toBe(false);
    ev.dispose();

    // clear() aggregates relay teardown errors
    const evErr = event<void>();
    const e1 = new Error("c1");
    const e2 = new Error("c2");
    remit(evErr, () => () => {
      throw e1;
    });
    remit(evErr, () => () => {
      throw e2;
    });
    evErr.on(() => {});
    try {
      evErr.clear();
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(AggregateError);
      expect((err as AggregateError).errors).toEqual([e1, e2]);
    }
  });
});
