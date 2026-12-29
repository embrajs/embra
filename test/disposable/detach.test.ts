import {
  computed,
  DETACHED_DISPOSER,
  detach,
  detachable,
  dispose,
  isDisposable,
  reactiveList,
  reactiveMap,
  scope,
  scopeMap,
  scopeOne,
  scopeSet,
  toDetachable,
  watch,
  writable,
} from "embra";
import { formatTree } from "embra/debug";
import { describe, expect, it, vi } from "vitest";
import { setDevMode } from "../setup";

describe("detachable / detach", () => {
  it("marks a callback in place without wrapping and supports idempotent NFE cleanup", () => {
    const cleanup = vi.fn();
    function raw() {
      if (detach(raw)) {
        cleanup();
      }
    }

    const stop = detachable(raw);
    expect(stop).toBe(raw);

    stop();
    stop();
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(detach(stop)).toBe(false);
  });

  it("auto-detaches from scope, scopeSet, scopeMap, and scopeOne on early disposal", () => {
    const makeStop = () => {
      const cleaned = vi.fn();
      const stop = detachable(function stop() {
        if (detach(stop)) {
          cleaned();
        }
      });
      return { stop, cleaned };
    };

    const s = scope();
    const r1 = makeStop();
    const r2 = makeStop();
    s.use(r1.stop);
    s.use(r2.stop);
    expect(s.size).toBe(2);
    r1.stop();
    expect(r1.cleaned).toHaveBeenCalledTimes(1);
    expect(s.size).toBe(1);
    s.dispose();
    expect(r2.cleaned).toHaveBeenCalledTimes(1);
    expect(s.size).toBe(0);

    const ss = scopeSet();
    const rs1 = makeStop();
    const rs2 = makeStop();
    ss.use(rs1.stop);
    ss.use(rs2.stop);
    rs1.stop();
    expect(ss.size).toBe(1);
    expect(ss.has(rs1.stop)).toBe(false);
    ss.dispose();
    expect(rs2.cleaned).toHaveBeenCalledTimes(1);

    const sm = scopeMap<string>();
    const rm1 = makeStop();
    const rm2 = makeStop();
    sm.use("a", rm1.stop);
    sm.use("b", rm2.stop);
    rm1.stop();
    expect(sm.size).toBe(1);
    expect(sm.has("a")).toBe(false);
    sm.dispose();
    expect(rm2.cleaned).toHaveBeenCalledTimes(1);

    const so = scopeOne();
    const ro = makeStop();
    so.use(ro.stop);
    expect(so.size).toBe(1);
    ro.stop();
    expect(so.size).toBe(0);
    expect(so.current).toBeUndefined();

    // Single-scope remove resets slot back to alive (0 scopes)
    const rSingle = makeStop();
    so.use(rSingle.stop);
    expect(so.remove()).toBe(rSingle.stop);
    expect(so.size).toBe(0);
    s.dispose();
    const sNext = scope();
    sNext.use(rSingle.stop);
    expect(sNext.size).toBe(1);
    rSingle.stop();
    expect(sNext.size).toBe(0);
    sNext.dispose();
    so.dispose();
  });

  it("supports multi-scope registration, selective remove, duplicate keys, and adopt separation", () => {
    const cleaned = vi.fn();
    const stop = detachable(function stop() {
      if (detach(stop)) {
        cleaned();
      }
    });

    const s1 = scope();
    const s2 = scopeSet();
    const s3 = scopeMap<string>();
    const s4 = scopeOne();

    s1.use(stop);
    s2.use(stop);
    s3.use("k1", stop);
    s3.use("k2", stop);
    s4.use(stop);

    expect(s2.remove(stop)).toBe(true);
    expect(s4.remove()).toBe(stop);
    expect(s3.remove("k1")).toBe(stop);

    stop();
    expect(cleaned).toHaveBeenCalledTimes(1);
    expect(s1.size).toBe(0);
    expect(s3.size).toBe(0);

    s1.dispose();
    s2.dispose();
    s3.dispose();
    s4.dispose();

    // Flushing one key in scopeMap while the same callback is registered under another key
    const cleaned2 = vi.fn();
    const stop2 = detachable(function stop2() {
      if (detach(stop2)) {
        cleaned2();
      }
    });
    const sm = scopeMap<string>();
    const custom = vi.fn();
    sm.adopt("adopted", stop2, custom);
    sm.use("a", stop2);
    sm.use("b", stop2);
    sm.remove("a");
    sm.flush("b");
    expect(cleaned2).toHaveBeenCalledTimes(1);
    expect(custom).not.toHaveBeenCalled();
    expect(sm.size).toBe(1);
    sm.dispose();
    expect(custom).toHaveBeenCalledTimes(1);

    // remove() on an adopted detachable entry in scopeOne does not detach it
    const soAdopted = scopeOne();
    const stop3 = detachable(function stop3() {
      detach(stop3);
    });
    soAdopted.adopt(stop3, vi.fn());
    expect(soAdopted.remove()).toBe(stop3);
    soAdopted.dispose();
  });

  it("skips already-detached callbacks and flushes previous slot on scopeOne / scopeMap", () => {
    const dead = detachable(function dead() {
      detach(dead);
    });
    dead();

    const s = scope();
    const ss = scopeSet();
    const sm = scopeMap<string>();
    const so = scopeOne();

    const prevMap = vi.fn();
    const prevOne = vi.fn();
    sm.use("k", prevMap);
    so.use(prevOne);

    expect(s.use(dead)).toBe(dead);
    expect(ss.use(dead)).toBe(dead);
    expect(sm.use("k", dead)).toBe(dead);
    expect(so.use(dead)).toBe(dead);

    expect(prevMap).toHaveBeenCalledTimes(1);
    expect(prevOne).toHaveBeenCalledTimes(1);
    expect(s.size).toBe(0);
    expect(ss.size).toBe(0);
    expect(sm.size).toBe(0);
    expect(so.size).toBe(0);

    s.dispose();
    ss.dispose();
    sm.dispose();
    so.dispose();
  });

  it("supports encapsulated objects exposing .dispose = detachable(...) across all scopes", () => {
    const cleaned = vi.fn();
    const obj = {
      dispose: detachable(function stop() {
        if (detach(stop)) {
          cleaned();
        }
      }),
    };

    const s = scope();
    const ss = scopeSet();
    const sm = scopeMap<string>();
    const so = scopeOne();
    s.use(obj);
    ss.use(obj);
    sm.use("k", obj);
    so.use(obj);
    expect([s.size, ss.size, sm.size, so.size]).toEqual([1, 1, 1, 1]);

    obj.dispose();
    expect(cleaned).toHaveBeenCalledTimes(1);
    expect([s.size, ss.size, sm.size, so.size]).toEqual([0, 0, 0, 0]);
    s.dispose();
    ss.dispose();
    sm.dispose();
    so.dispose();
  });

  it("throws in dev when detach() is called on an unmarked callback and runs cleanly in prod", () => {
    const plain = () => {};
    expect(() => detach(plain)).toThrow("detach() target was not marked with detachable().");

    setDevMode(false);
    const cleaned = vi.fn();
    const s = scope();
    const stop = s.use(
      detachable(function stop() {
        if (detach(stop)) {
          cleaned();
        }
      }),
    );
    expect(s.size).toBe(1);
    stop();
    stop();
    expect(cleaned).toHaveBeenCalledTimes(1);
    expect(s.size).toBe(0);
    s.dispose();
    setDevMode(true);
  });

  it("exports DETACHED_DISPOSER as a pre-detached sentinel skipped by all scopes", () => {
    expect(isDisposable(DETACHED_DISPOSER)).toBe(true);
    expect(() => DETACHED_DISPOSER()).not.toThrow();
    expect(() => dispose(DETACHED_DISPOSER)).not.toThrow();
    expect(detach(DETACHED_DISPOSER)).toBe(false);

    const s = scope();
    const ss = scopeSet();
    const sm = scopeMap<string>();
    const so = scopeOne();
    const prevMap = vi.fn();
    const prevOne = vi.fn();
    sm.use("k", prevMap);
    so.use(prevOne);

    expect(s.use(DETACHED_DISPOSER)).toBe(DETACHED_DISPOSER);
    expect(ss.use(DETACHED_DISPOSER)).toBe(DETACHED_DISPOSER);
    expect(sm.use("k", DETACHED_DISPOSER)).toBe(DETACHED_DISPOSER);
    expect(so.use(DETACHED_DISPOSER)).toBe(DETACHED_DISPOSER);
    expect(prevMap).toHaveBeenCalledTimes(1);
    expect(prevOne).toHaveBeenCalledTimes(1);
    expect([s.size, ss.size, sm.size, so.size]).toEqual([0, 0, 0, 0]);
    expect(so.current).toBeUndefined();

    // Disposed collections also return DETACHED_DISPOSER so scopes do not retain dead slots
    const map = reactiveMap<string, number>();
    map.dispose();
    const lateStop = map.onChanged(() => {});
    expect(lateStop).toBe(DETACHED_DISPOSER);
    s.use(lateStop);
    expect(s.size).toBe(0);

    s.dispose();
    ss.dispose();
    sm.dispose();
    so.dispose();
  });
});

describe("toDetachable", () => {
  it("wraps an external callback idempotently in dev and prod", () => {
    const fn = vi.fn();
    const d = toDetachable(fn);
    d();
    d();
    expect(fn).toHaveBeenCalledTimes(1);

    setDevMode(false);
    const fn2 = vi.fn();
    const d2 = toDetachable(fn2);
    d2();
    d2();
    expect(fn2).toHaveBeenCalledTimes(1);
    setDevMode(true);
  });

  it("auto-detaches across scopes, supports re-attaching after remove, and detaches even if cleanup throws", () => {
    const d = toDetachable(vi.fn());
    const a = scopeSet();
    const b = scopeSet();
    const c = scopeSet();
    a.use(d);
    b.use(d);
    c.use(d);
    b.remove(d);
    c.remove(d);
    a.remove(d);

    const so = scopeOne();
    so.use(d);
    expect(so.size).toBe(1);
    d();
    expect(so.size).toBe(0);
    a.dispose();
    b.dispose();
    c.dispose();
    so.dispose();

    const s = scope();
    const boom = s.use(
      toDetachable(() => {
        throw new Error("boom");
      }),
    );
    expect(() => boom()).toThrow("boom");
    expect(s.size).toBe(0);
    expect(() => boom()).not.toThrow();
    s.dispose();
  });

  it("supports encapsulated classes with .dispose = toDetachable(...) and links dev tree", () => {
    class Logger {
      readonly #scope = scope({ name: "Logger" });
      readonly dispose = toDetachable(this.#scope.dispose);
    }

    const app = scope({ name: "App" });
    const logger = app.use(new Logger());

    expect(app.size).toBe(1);
    expect(formatTree(app)).toBe(["App (scope) [alive, size=1]", "└── Logger (scope) [alive, size=0]"].join("\n"));

    logger.dispose();
    expect(app.size).toBe(0);
    expect(formatTree(app)).toBe("App (scope) [alive, size=0]");
    app.dispose();
  });

  it("does not detach newly registered items when scope.flush() re-entrantly calls use()", () => {
    const s = scope();
    const newRes = vi.fn();
    const d1 = s.use(toDetachable(vi.fn()));
    s.use(() => {
      s.use(newRes);
    });

    s.flush();

    expect(d1).toBeDefined();
    expect(s.size).toBe(1);
    expect(newRes).not.toHaveBeenCalled();

    s.dispose();
    expect(newRes).toHaveBeenCalledTimes(1);
    expect(s.size).toBe(0);
  });

  it("handles duplicate registrations and adopt() separation on scope", () => {
    const s = scope();
    const fn = vi.fn();
    const custom = vi.fn();
    const d = toDetachable(fn);

    s.use(d);
    s.adopt(d, custom);
    s.use(d);
    expect(s.size).toBe(3);

    d();
    expect(fn).toHaveBeenCalledTimes(1);
    expect(custom).not.toHaveBeenCalled();
    expect(s.size).toBe(1);

    s.dispose();
    expect(custom).toHaveBeenCalledTimes(1);
    expect(custom).toHaveBeenCalledWith(d);
    expect(s.size).toBe(0);
  });

  it("auto-detaches watch() and source.subscribe() from scopes on early stop or this.dispose()", () => {
    const count$ = writable(0);

    // 1. Early stop() on watch() detaches from scope / scopeSet / scopeMap / scopeOne
    const s = scope();
    const ss = scopeSet();
    const sm = scopeMap<string>();
    const so = scopeOne();
    const stopWatch = watch(() => {
      count$.get();
    });
    s.use(stopWatch);
    ss.use(stopWatch);
    sm.use("w", stopWatch);
    so.use(stopWatch);
    expect([s.size, ss.size, sm.size, so.size]).toEqual([1, 1, 1, 1]);

    stopWatch();
    expect([s.size, ss.size, sm.size, so.size]).toEqual([0, 0, 0, 0]);

    // 2. Self-disposal via this.dispose() inside watch() detaches from containing scope
    let seen = 0;
    s.use(
      watch(
        function () {
          seen = count$.get();
          if (seen >= 2) {
            this.dispose();
          }
        },
        { sync: true },
      ),
    );
    expect(s.size).toBe(1);
    count$.set(1);
    expect(s.size).toBe(1);
    count$.set(2);
    expect(seen).toBe(2);
    expect(s.size).toBe(0);

    // 3. Self-disposal via this.dispose() inside source.subscribe() detaches from containing scope
    let subVal = 0;
    s.use(
      count$.subscribe(
        function (v) {
          subVal = v;
          if (v >= 3) {
            this.dispose();
          }
        },
        { sync: true },
      ),
    );
    expect(s.size).toBe(1);
    count$.set(3);
    expect(subVal).toBe(3);
    expect(s.size).toBe(0);

    // 4. Synchronously self-disposing watch / already-disposed source.subscribe() is skipped by scope.use()
    const immediateStop = watch(function () {
      this.dispose();
    });
    s.use(immediateStop);
    expect(s.size).toBe(0);

    const dead$ = writable(1);
    dead$.dispose();
    s.use(dead$.subscribe(() => {}));
    expect(s.size).toBe(0);

    s.dispose();
    ss.dispose();
    sm.dispose();
    so.dispose();
    count$.dispose();
  });

  it("auto-detaches child scopes on early disposal across all registration forms", () => {
    const s = scope();
    const ss = scopeSet();
    const sm = scopeMap<string>();
    const so = scopeOne();

    const child = scope();
    s.use(child);
    ss.use(child);
    sm.use("c", child);
    so.use(child);
    expect([s.size, ss.size, sm.size, so.size]).toEqual([1, 1, 1, 1]);

    child.dispose();
    expect([s.size, ss.size, sm.size, so.size]).toEqual([0, 0, 0, 0]);
    expect(so.current).toBeUndefined();

    // Direct .dispose callback and encapsulated wrapper both auto-detach
    const req = scope();
    const wrapped = { dispose: scope().dispose };
    s.use(req.dispose);
    s.use(wrapped);
    expect(s.size).toBe(2);

    req.dispose();
    expect(s.size).toBe(1);
    wrapped.dispose();
    expect(s.size).toBe(0);

    // Dual-registering both bare .dispose and the owning scope/object in the same scopeSet detaches both
    const dual = scope();
    ss.use(dual.dispose);
    ss.use(dual);
    expect(ss.size).toBe(2);
    dual.dispose();
    expect(ss.size).toBe(0);
    expect(ss.remove(dual)).toBe(false);
    expect(ss.remove(dual.dispose)).toBe(false);

    // Already-disposed child scope is skipped and flushes scopeOne / scopeMap
    const prev = scope();
    so.use(prev);
    so.use(child);
    expect(prev.disposed).toBe(true);
    expect(so.size).toBe(0);

    s.dispose();
    ss.dispose();
    sm.dispose();
    so.dispose();
  });

  it("cascades source.dispose() and collection.dispose() to detach active subscribe() handles without disposing multi-dep watch()", () => {
    const s = scope();
    const a$ = writable(1);
    const b$ = writable(2);
    const doubled$ = computed(() => a$.get() * 2);

    const watchSpy = vi.fn();
    s.use(
      watch(
        () => {
          watchSpy(a$.get(), b$.get());
        },
        { sync: true },
      ),
    );
    s.use(a$.subscribe(() => {}, { immediate: false }));
    s.use(doubled$.subscribe(() => {}, { immediate: false }));
    expect(s.size).toBe(3);

    doubled$.dispose();
    expect(s.size).toBe(2);

    a$.dispose();
    expect(s.size).toBe(1); // only watch remains alive
    b$.set(3);
    expect(watchSpy).toHaveBeenCalledTimes(2);

    // Re-entrant source.dispose() inside subscribe callback still detaches
    const self$ = writable(0);
    s.use(
      self$.subscribe(
        (v) => {
          if (v === 1) {
            self$.dispose();
          }
        },
        { sync: true },
      ),
    );
    expect(s.size).toBe(2);
    self$.set(1);
    expect(s.size).toBe(1);

    // Reactive collections detach $.subscribe, onChanged, and onDisposeValue on collection.dispose()
    const list = reactiveList([1, 2]);
    const map = reactiveMap([["k", 1]]);
    const removed: number[] = [];
    s.use(list.$.subscribe(() => {}, { immediate: false }));
    s.use(list.onDisposeValue((v) => removed.push(v)));
    s.use(map.onChanged(() => {}));
    s.use(map.onDisposeValue(() => {}));
    expect(s.size).toBe(5);

    list.dispose();
    expect(removed).toEqual([1, 2]);
    expect(s.size).toBe(3);

    map.clear();
    map.dispose();
    expect(s.size).toBe(1);

    s.dispose();
    b$.dispose();
  });
});
