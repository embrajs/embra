// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { CONTRACT_SYMBOL, CONTRACT_VERSION, type EmbraGlobalBucket, getGlobalBucket } from "../../../src/base/global";
import { inspect, type NodeSnapshot, spy } from "../../../src/debug";
import { type DevRegistry, resolveDevScope } from "../../../src/disposable/dev";
import { scope } from "../../../src/disposable/scope";
import { scopeMap } from "../../../src/disposable/scope-map";
import { scopeOne } from "../../../src/disposable/scope-one";
import { scopeSet } from "../../../src/disposable/scope-set";
import {
  bindAttr,
  bindChecked,
  bindClassToggle,
  bindProp,
  bindStyle,
  bindText,
  bindValue,
  each,
  match,
  mount,
  view,
  when,
} from "../../../src/dom";
import type { DevState } from "../../../src/dom/shared";
import { reactiveList, reactiveMap, reactiveSet } from "../../../src/reactivity/collections";
import { computed, derived, flush, watch, withSetter, writable } from "../../../src/reactivity/reactivity";
import type { DevtoolsBridge, DevtoolsHook } from "../../../src/reactivity/runtime";
import { setDevMode } from "../../setup";

function getBucket(): EmbraGlobalBucket {
  return (globalThis as unknown as Record<PropertyKey, Record<string, EmbraGlobalBucket>>)[CONTRACT_SYMBOL][
    CONTRACT_VERSION
  ];
}

function getBridge(): DevtoolsBridge {
  return getBucket().__dev_devtools as DevtoolsBridge;
}

function getScopeRegistry(): DevRegistry {
  return getBucket().__dev_scope as DevRegistry;
}

function getDomState(): DevState {
  return getBucket().__dev_dom as DevState;
}

afterEach(() => {
  getBridge().setHook(null);
  getScopeRegistry().onChange = undefined;
});

describe("reactivity trimDependencies & flag settlement before spy *-end", () => {
  it("settles computed flags and trims dropped dynamic deps before compute-end", () => {
    const flag = writable(true, { name: "flag" });
    const a = writable(1, { name: "a" });
    const b = writable(2, { name: "b" });
    const c = computed(() => (flag.value ? a.value : b.value), { name: "c" });

    // Initial read connects flag and a
    const stop = c.subscribe(() => {}, { sync: true });

    let observedDeps: readonly unknown[] | undefined;
    let observedFlags: { dirty: boolean; pending: boolean; running: boolean; connected: boolean } | undefined;
    const unspy = spy((e) => {
      if (e.type === "compute-end" && e.node === c) {
        const snap = inspect(c)!;
        observedDeps = snap.deps;
        observedFlags = {
          dirty: snap.dirty,
          pending: snap.pending,
          running: snap.running,
          connected: snap.connected,
        };
      }
    });

    flag.set(false);
    unspy();
    stop();

    expect(observedDeps).toEqual([flag, b]);
    expect(observedFlags).toEqual({ dirty: false, pending: false, running: false, connected: true });
    flag.dispose();
    a.dispose();
    b.dispose();
    c.dispose();
  });

  it("trims deps and clears running flag before compute-end on error", () => {
    const boom = writable(false);
    const extra = writable(1);
    const c = computed(() => {
      if (boom.value) throw new Error("boom");
      return extra.value;
    });

    expect(c.get()).toBe(1);

    let errSnap: NodeSnapshot | null | undefined;
    const unspy = spy((e) => {
      if (e.type === "compute-end" && e.node === c && e.error) {
        errSnap = inspect(c);
      }
    });

    boom.set(true);
    expect(() => c.get()).toThrow("boom");
    unspy();

    expect(errSnap?.deps).toEqual([boom]);
    expect(errSnap?.dirty).toBe(true);
    expect(errSnap?.running).toBe(false);
    expect(errSnap?.pending).toBe(false);
    boom.dispose();
    extra.dispose();
    c.dispose();
  });

  it("trims dropped dynamic deps and clears running flag before watch effect-end", () => {
    const flag = writable(true);
    const a = writable(1);
    const b = writable(2);

    let depsOnEnd: readonly unknown[] | undefined;
    let runningOnEnd: boolean | undefined;

    const stop = watch(
      () => {
        void (flag.value ? a.value : b.value);
      },
      { sync: true },
    );

    const unspy = spy((e) => {
      if (e.type === "effect-end") {
        const snap = inspect(stop) as NodeSnapshot;
        depsOnEnd = snap.deps;
        runningOnEnd = snap.running;
      }
    });

    flag.set(false);
    unspy();
    stop();

    expect(depsOnEnd).toEqual([flag, b]);
    expect(runningOnEnd).toBe(false);
    flag.dispose();
    a.dispose();
    b.dispose();
  });

  it("emits effect-end before deferred disposal cleanup when watch self-disposes", () => {
    const x = writable(0);
    const order: string[] = [];

    const unspy = spy((e) => {
      if (e.type === "effect-end") {
        const snap = inspect(e.node) as NodeSnapshot | null;
        order.push(`effect-end:disposed=${snap?.disposed}:running=${snap?.running}`);
      }
    });

    const stop = watch(
      function selfStop() {
        const v = x.value;
        if (v === 1) {
          this.dispose();
        }
        return () => {
          order.push(`cleanup:${v}`);
        };
      },
      { sync: true },
    );

    order.length = 0;
    x.set(1);
    unspy();
    stop();

    expect(order).toEqual(["cleanup:0", "effect-end:disposed=true:running=false", "cleanup:1"]);
    x.dispose();
  });

  it("trims deps and clears running flag before effect-end when watch throws", () => {
    const flag = writable(false);
    const extra = writable(1);
    let snapOnErr: NodeSnapshot | null | undefined;

    const stop = watch(
      () => {
        if (flag.value) throw new Error("watch-err");
        void extra.value;
      },
      { sync: true },
    );

    const unspy = spy((e) => {
      if (e.type === "effect-end" && e.error) {
        snapOnErr = inspect(stop) as NodeSnapshot | null;
      }
    });

    expect(() => flag.set(true)).toThrow("watch-err");
    unspy();
    stop();

    expect(snapOnErr?.deps).toEqual([flag]);
    expect(snapOnErr?.running).toBe(false);
    flag.dispose();
    extra.dispose();
  });
});

describe("__dev_devtools bridge", () => {
  it("resolves all non-internal subscribers across signals, lenses, and collections", () => {
    const bridge = getBridge();
    expect(bridge.getSubscribers(null)).toEqual([]);
    expect(bridge.getSubscribers(123)).toEqual([]);
    expect(bridge.getSubscribers({})).toEqual([]);

    const a = writable(1);
    const lens = withSetter(a, (v: number) => a.set(v));
    const d = derived(a, (n) => n * 2);
    const stopSub = a.subscribe(() => {}, { sync: true });
    const stopWatch = watch(() => {
      void a.value;
      void d.value;
    });
    const watchNode = resolveDevScope(stopWatch)!;
    const subNode = resolveDevScope(stopSub)!;

    expect(bridge.getSubscribers(a)).toEqual([subNode, watchNode, d]);
    expect(bridge.getSubscribers(lens)).toEqual([subNode, watchNode, d]);
    expect(bridge.getSubscribers(watchNode)).toEqual([]);
    expect(bridge.getNodeId(a)).toBeGreaterThan(0);

    // Collections: unopened source_ === null, whole collection $, per-key tracking, and internal channels ignored
    const list = reactiveList([1, 2]);
    expect(bridge.getSubscribers(list)).toEqual([]);
    const stopDisposeVal = list.onDisposeValue(() => {});
    const stopListSub = list.$.subscribe(() => {}, { sync: true });
    expect(bridge.getSubscribers(list)).toEqual([resolveDevScope(stopListSub)!]);
    expect(bridge.getSubscribers(list.$)).toEqual([resolveDevScope(stopListSub)!]);

    const map = reactiveMap([["k1", 10]]);
    const stopChanged = map.onChanged(() => {});
    const stopKeyWatch = watch(() => {
      void map.get("k1");
    });
    const stopMapAll = watch(() => {
      void map.get("k1");
      void map.size;
    });
    const mapSubs = bridge.getSubscribers(map);
    expect(mapSubs).toContain(resolveDevScope(stopKeyWatch)!);
    expect(mapSubs).toContain(resolveDevScope(stopMapAll)!);
    expect(mapSubs).toHaveLength(2);

    const set = reactiveSet(["a"]);
    const stopSetSub = set.$.subscribe(() => {}, { sync: true });
    expect(bridge.getSubscribers(set)).toEqual([resolveDevScope(stopSetSub)!]);

    stopSub();
    stopWatch();
    stopDisposeVal();
    stopListSub();
    stopChanged();
    stopKeyWatch();
    stopMapAll();
    stopSetSub();
    a.dispose();
    d.dispose();
    list.dispose();
    map.dispose();
    set.dispose();
  });

  it("fires lazy sync flush, subscribe, and disposed-write error hooks", () => {
    const bridge = getBridge();
    const events: string[] = [];
    const errors: Array<{ node: unknown; error: unknown }> = [];

    const hook: DevtoolsHook = {
      onSyncFlushStart: () => events.push("sync-start"),
      onSyncFlushEnd: (err) => events.push(err ? `sync-end:${(err as Error).message}` : "sync-end"),
      onSubscribeStart: (src, sub, val, sync) =>
        events.push(`sub-start:${src === a ? "a" : "col"}:${typeof sub === "object"}:${val}:${sync}`),
      onSubscribeEnd: (_sub, err) => events.push(err ? `sub-end:${(err as Error).message}` : "sub-end"),
      onError: (node, error) => errors.push({ node, error }),
    };
    bridge.setHook(hook);

    const a = writable(1);
    const stopSync = a.subscribe(() => {}, { sync: true });
    expect(events).toEqual(["sub-start:a:true:1:true", "sub-end"]);
    events.length = 0;

    a.set(2);
    expect(events).toEqual(["sync-start", "sub-start:a:true:2:true", "sub-end", "sync-end"]);
    events.length = 0;

    // Throwing sync subscriber reports error on both onSubscribeEnd and onSyncFlushEnd
    const stopThrow = a.subscribe(
      (v) => {
        if (v === 3) throw new Error("sub-boom");
      },
      { sync: true, immediate: false },
    );
    expect(() => a.set(3)).toThrow("sub-boom");
    expect(events).toEqual([
      "sync-start",
      "sub-start:a:true:3:true",
      "sub-end",
      "sub-start:a:true:3:true",
      "sub-end:sub-boom",
      "sync-end:sub-boom",
    ]);
    stopSync();
    stopThrow();
    events.length = 0;

    // Collection subscribe reports canonical collection as source and skips internal onDisposeValue channel
    const list = reactiveList([1]);
    const stopInternal = list.onDisposeValue(() => {});
    const stopColSub = list.$.subscribe(() => {}, { sync: false });
    list.push(2);
    flush();
    expect(events.filter((e) => e.startsWith("sub-start:col"))).toHaveLength(2);
    stopInternal();
    stopColSub();

    // Disposed write on writable and collection notifies onError with the exact thrown Error
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      a.dispose();
      let caught: unknown;
      try {
        a.set(9);
      } catch (e) {
        caught = e;
      }
      expect(errors[0]).toEqual({ node: a, error: caught });

      list.dispose();
      let colCaught: unknown;
      try {
        list.push(3);
      } catch (e) {
        colCaught = e;
      }
      expect(errors[1]).toEqual({ node: list, error: colCaught });
    } finally {
      errSpy.mockRestore();
    }

    // Production branch smoke check for subscribeSource & flushSync
    bridge.setHook(null);
    setDevMode(false);
    const prod = writable(1);
    const prodSeen: number[] = [];
    const stopProd = prod.subscribe((v) => prodSeen.push(v), { sync: true });
    prod.set(2);
    stopProd();
    prod.dispose();
    expect(prodSeen).toEqual([1, 2]);
  });
});

describe("__dev_scope live tracking, onChange, and getOwned", () => {
  it("tracks live WeakRefs, fires onChange, and reads owned resources across all 4 scope kinds", () => {
    const reg = getScopeRegistry();
    let changes = 0;
    reg.onChange = () => {
      changes++;
    };

    const root = scope({ name: "Root" });
    const sig = root.use(writable(1));
    root.use(sig); // duplicate in array scope tests deduplication
    const child = root.use(scope({ name: "Child" }));
    const one = root.use(scopeOne({ name: "One" }));
    const setS = root.use(scopeSet({ name: "Set" }));
    const mapS = root.use(scopeMap<string>({ name: "Map" }));

    const s1 = one.use(writable(10));
    const s2 = setS.use(writable(20));
    setS.adopt({ tag: "adopted" }, () => {});
    const s3 = mapS.use("a", writable(30));
    mapS.use("b", s3); // duplicate value in map
    mapS.adopt("c", { tag: "adopted-map" }, () => {});

    const liveObjects = () => [...reg.live].map((r) => r.deref()).filter(Boolean);
    expect(liveObjects()).toContain(root);
    expect(liveObjects()).toContain(child);
    expect(changes).toBeGreaterThan(0);

    // getOwned works across all 4 scope kinds + disposers + primitives
    expect(reg.getOwned(null)).toEqual([]);
    expect(reg.getOwned(42)).toEqual([]);
    expect(reg.getOwned({})).toEqual([]);
    expect(reg.getOwned(root)).toEqual([sig, child, one, setS, mapS]);
    expect(reg.getOwned(root.dispose)).toEqual([sig, child, one, setS, mapS]);
    expect(reg.getOwned(one)).toEqual([s1]);
    expect(reg.getOwned(setS)).toEqual([s2]);
    expect(reg.getOwned(mapS)).toEqual([s3]);

    // scopeOne adopt + remove triggers unlink + empty getOwned
    one.adopt({ tag: "adopted-one" }, () => {});
    expect(reg.getOwned(one)).toEqual([]);
    one.use(child);
    one.remove();
    expect(reg.getOwned(one)).toEqual([]);

    // flush clears non-empty children & fires onChange; disposing removes from live
    const beforeFlush = changes;
    root.flush();
    expect(changes).toBeGreaterThan(beforeFlush);
    root.dispose();
    expect(liveObjects()).not.toContain(root);
    expect(liveObjects()).not.toContain(child);

    sig.dispose();
    s1.dispose();
    s2.dispose();
    s3.dispose();
  });
});

describe("__dev_dom scopeDom, nodeScopes, and dev_bindings", () => {
  it("tracks views, wrapper chains, static fragments, control flow anchors, and all 7 bind* helpers", () => {
    const domState = getDomState();
    const host = document.createElement("div");
    document.body.appendChild(host);

    // 1. Wrapper view preserves inner -> outer scope chain on shared root element
    const Inner = () => view((s) => s.h("button", "Click"));
    const Outer = () => view(() => Inner());
    const wrapped = Outer();
    const outerScope = resolveDevScope(wrapped)!;
    expect(domState.dev_scopeDom.get(outerScope)).toEqual({ kind: "el", el: wrapped.el });
    const chain = domState.dev_nodeScopes.get(wrapped.el)!;
    expect(chain).toHaveLength(2);
    expect(chain[1]).toBe(outerScope);
    wrapped.dispose();

    // 2. Static DocumentFragment + wrapper around static DocumentFragment + empty DocumentFragment
    const FragChild = () =>
      view((s) => {
        const f = document.createDocumentFragment();
        f.append(s.h("span", "a"), s.h("span", "b"));
        return f;
      });
    const FragWrap = () => view(() => FragChild());
    const fw = FragWrap();
    const fwScope = resolveDevScope(fw)!;
    const fwDom = domState.dev_scopeDom.get(fwScope);
    expect(fwDom?.kind).toBe("nodes");
    if (fwDom?.kind === "nodes") {
      expect(fwDom.nodes).toHaveLength(2);
      expect(domState.dev_nodeScopes.get(fwDom.nodes[0])?.includes(fwScope)).toBe(true);
    }
    fw.dispose();

    // 3. match() / when() anchor getNodes (empty, single element, multi-node fragment) + outer wrapper view
    const mode$ = writable<"off" | "one" | "many">("off");
    const MatchWrap = () =>
      view(() =>
        match(mode$, (s, m) => {
          if (m === "one") return s.h("p", "single");
          if (m === "many") {
            const f = document.createDocumentFragment();
            f.append(s.h("i", "1"), s.h("i", "2"));
            return f;
          }
          return null;
        }),
      );
    const ww = MatchWrap();
    const unmountW = mount(host, ww);
    const wwScope = resolveDevScope(ww)!;
    const wwDom = domState.dev_scopeDom.get(wwScope);
    expect(wwDom?.kind).toBe("anchor");
    if (wwDom?.kind === "anchor") {
      expect(wwDom.getNodes()).toEqual([]);
      mode$.set("one");
      flush();
      expect(wwDom.getNodes()).toHaveLength(1);
      mode$.set("many");
      flush();
      expect(wwDom.getNodes()).toHaveLength(2);
      expect(domState.dev_nodeScopes.get(wwDom.anchor)?.includes(wwScope)).toBe(true);
    }
    unmountW();

    const show$ = writable(false);
    const whenView = when(show$, (s) => s.h("b", "on"));
    const unmountWhen = mount(host, whenView);
    const whenDom = domState.dev_scopeDom.get(resolveDevScope(whenView)!);
    expect(whenDom?.kind).toBe("anchor");
    unmountWhen();
    show$.dispose();

    // 4. each() anchor getNodes (single-node row + fragment row + empty row)
    const rows$ = writable<Array<{ id: number; kind: "el" | "frag" | "empty" }>>([
      { id: 1, kind: "el" },
      { id: 2, kind: "frag" },
      { id: 3, kind: "empty" },
    ]);
    const listView = each(
      rows$,
      (r) => r.id,
      (s, item$) => {
        const k = item$.peek().kind;
        if (k === "el") return s.h("li", "row");
        if (k === "frag") {
          const f = document.createDocumentFragment();
          f.append(s.h("span", "x"), s.h("span", "y"));
          return f;
        }
        return null;
      },
    );
    const unmountE = mount(host, listView);
    const eachDom = domState.dev_scopeDom.get(resolveDevScope(listView)!);
    expect(eachDom?.kind).toBe("anchor");
    if (eachDom?.kind === "anchor") {
      expect(eachDom.getNodes()).toHaveLength(3);
    }
    unmountE();

    // 5. All 7 bind* helpers record DevBindingMeta keyed by WatchNode
    const text$ = writable("hi");
    const bool$ = writable(true);
    const div = document.createElement("div");
    const input = document.createElement("input");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";

    const stops = [
      bindText(div, text$),
      bindProp(input, "disabled", bool$),
      bindAttr(div, "data-x", text$),
      bindStyle(div, "color", text$),
      bindClassToggle(div, "active", bool$),
      bindValue(input, text$),
      bindChecked(checkbox, bool$),
    ];

    expect(domState.dev_bindings.get(resolveDevScope(stops[0])!)).toEqual({ kind: "text", node: div });
    expect(domState.dev_bindings.get(resolveDevScope(stops[1])!)).toEqual({
      kind: "prop",
      node: input,
      key: "disabled",
    });
    expect(domState.dev_bindings.get(resolveDevScope(stops[2])!)).toEqual({ kind: "attr", node: div, key: "data-x" });
    expect(domState.dev_bindings.get(resolveDevScope(stops[3])!)).toEqual({ kind: "style", node: div, key: "color" });
    expect(domState.dev_bindings.get(resolveDevScope(stops[4])!)).toEqual({ kind: "class", node: div, key: "active" });
    expect(domState.dev_bindings.get(resolveDevScope(stops[5])!)).toEqual({ kind: "value", node: input });
    expect(domState.dev_bindings.get(resolveDevScope(stops[6])!)).toEqual({ kind: "checked", node: checkbox });
    for (const s of stops) s();

    // Custom mock Readable without dev watch registration hits watchNode === undefined branch
    const fakeReadable = {
      [CONTRACT_SYMBOL]: CONTRACT_VERSION,
      get: () => "x",
      peek: () => "x",
      value: "x",
      subscribe: (cb: (v: string) => void) => {
        cb("x");
        return () => {};
      },
      toJSON: () => "x",
      toString: () => "x",
      valueOf: () => "x",
    };
    const fakeStop = bindText(document.createTextNode(""), fakeReadable as never);
    fakeStop();

    // Production branch check for static fragment view + bind*
    setDevMode(false);
    const prodFrag = view(() => {
      const f = document.createDocumentFragment();
      f.append(document.createElement("span"));
      return f;
    });
    prodFrag.dispose();
    const prodBindStop = bindText(document.createTextNode(""), text$);
    prodBindStop();

    mode$.dispose();
    rows$.dispose();
    text$.dispose();
    bool$.dispose();
    host.remove();
  });
});

describe("global bucket pre-existing devtools bridge", () => {
  it("keeps an existing __dev_devtools bridge and skips init in production mode", async () => {
    expect(getGlobalBucket().__dev_devtools).toBe(getBridge());
    const prev = getGlobalBucket().__dev_devtools;
    delete getGlobalBucket().__dev_devtools;
    vi.resetModules();
    setDevMode(false);
    try {
      await import("../../../src/reactivity/runtime");
      expect(getGlobalBucket().__dev_devtools).toBeUndefined();
    } finally {
      getGlobalBucket().__dev_devtools = prev;
    }
  });
});
