import { batch, computed, derived, reactiveList, reactiveMap, reactiveSet, watch, withSetter, writable } from "embra";
import { formatTree, inspect, type NodeSnapshot, spy } from "embra/debug";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setDevMode } from "../../setup";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("inspect", () => {
  it("inspects current observer when called with no arguments, and returns null for inspect(undefined)", () => {
    expect(inspect()).toBeNull();
    expect(inspect(undefined)).toBeNull();
    expect(inspect(null)).toBeNull();
    expect(inspect(42)).toBeNull();
    expect(inspect({})).toBeNull();

    const a$ = writable(1, { name: "a" });
    let insideComputed: NodeSnapshot | null = null;
    let explicitUndefinedInsideComputed: NodeSnapshot | null = null;
    const b$ = computed(
      () => {
        explicitUndefinedInsideComputed = inspect(undefined);
        const val = a$.get() * 2;
        insideComputed = inspect();
        return val;
      },
      { name: "b" },
    );
    expect(b$.get()).toBe(2);
    expect(explicitUndefinedInsideComputed).toBeNull();
    expect(insideComputed).toMatchObject({
      kind: "computed",
      name: "b",
      running: true,
      deps: [a$],
    });

    let insideWatch: NodeSnapshot | null = null;
    const stop = watch(function myWatch() {
      b$.get();
      insideWatch = inspect();
    });
    expect(insideWatch).toMatchObject({
      kind: "watch",
      initialized: true,
      value: undefined,
      name: "myWatch",
      running: true,
      connected: true,
      deps: [b$],
    });
    stop();
  });

  it("inspects subscriptions by handle, never as the current observer", () => {
    const source = writable(0);
    const snapshots: unknown[] = [];
    const stopSpy = spy((event) => {
      if (event.type === "subscribe") snapshots.push(inspect());
    });
    const stop = source.subscribe(() => snapshots.push(inspect()), { sync: true });
    try {
      source.set(1);
      // The initial delivery and the update each run the spy and subscriber.
      expect(snapshots).toEqual([null, null, null, null]);
      expect(inspect(stop)?.kind).toBe("subscribe");
    } finally {
      stop();
      stopSpy();
      source.dispose();
    }
  });

  it("preserves a computed node's kind and cached value from compute-end through disposal", () => {
    const input = writable(21);
    const c = computed(() => 42);
    const d = derived(input, (n) => n * 2);
    const unused = derived(input, (n) => n);
    const completed: unknown[] = [];
    const stop = spy((event) => {
      if (event.type === "compute-end") completed.push(inspect(event.node));
    });
    try {
      c.get();
      d.get();
    } finally {
      stop();
      c.dispose();
      d.dispose();
      unused.dispose();
      input.dispose();
    }
    const cached = [
      { kind: "computed", initialized: true, value: 42 },
      { kind: "derived", initialized: true, value: 42 },
    ];
    expect(completed).toMatchObject(cached);
    expect([inspect(c), inspect(d)]).toMatchObject(cached);
    expect(inspect(unused)).toMatchObject({ kind: "derived", initialized: false, value: undefined });
  });

  it("inspects writable, computed, and derived without triggering lazy evaluation", () => {
    const computeSpy = vi.fn(() => 10);
    const w$ = writable(1, { name: "w" });
    const c$ = computed(computeSpy, { name: "c" });
    const d$ = derived(w$, (v) => v + 1, { name: "d" });

    expect(inspect(w$)).toMatchObject({
      kind: "writable",
      name: "w",
      value: 1,
      initialized: true,
      dirty: false,
      connected: false,
      disposed: false,
    });
    expect(inspect(c$)).toMatchObject({
      kind: "computed",
      name: "c",
      value: undefined,
      initialized: false,
      dirty: true,
      connected: false,
    });
    expect(inspect(d$)).toMatchObject({
      kind: "derived",
      name: "d",
      value: undefined,
      initialized: false,
      dirty: true,
      deps: [],
    });
    expect(computeSpy).not.toHaveBeenCalled();

    expect(c$.get()).toBe(10);
    expect(inspect(c$)).toMatchObject({
      initialized: true,
      dirty: false,
      value: 10,
    });
    expect(d$.get()).toBe(2);
    expect(inspect(d$)).toMatchObject({
      initialized: true,
      dirty: false,
      deps: [w$],
    });
  });

  it("inspects reactive collections and canonicalizes collection.$ without triggering tracking", () => {
    const list = reactiveList([1, 2]);
    const map = reactiveMap([["a", 1]]);
    const set = reactiveSet(["x"]);

    expect(inspect(list)).toMatchObject({
      kind: "list",
      name: undefined,
      value: [1, 2],
      connected: false,
      disposed: false,
    });
    expect(inspect(map)).toMatchObject({ kind: "map", name: undefined, connected: false, disposed: false });
    expect(inspect(map)?.value.get("a")).toBe(1);
    expect(inspect(set)?.value.has("x")).toBe(true);

    // Inspecting inside a computed must not track the collection
    let runs = 0;
    const c$ = computed(() => {
      runs++;
      inspect(list);
      inspect(map);
      inspect(set);
      return 1;
    });
    expect(c$.get()).toBe(1);
    expect(runs).toBe(1);
    list.push(3);
    map.set("b", 2);
    set.add("y");
    expect(c$.get()).toBe(1);
    expect(runs).toBe(1);

    // Canonicalizes list.$ in inspect, derived staticDeps, and deps
    const len$ = derived(list.$, (l) => l.length, { name: "len" });
    expect(inspect(list.$)).toMatchObject({ kind: "list", value: [1, 2, 3] });
    expect(inspect(len$)?.staticDeps).toEqual([list]);
    expect(len$.get()).toBe(3);
    expect(inspect(len$)?.deps).toEqual([list]);

    // With per-key tracking on ReactiveMap and ReactiveSet (deduplicated across multiple keys & .$)
    const mapKey$ = computed(() => (map.get("a") ?? 0) + (map.get("b") ?? 0) + map.size, { name: "mapKey" });
    expect(mapKey$.get()).toBe(5);
    expect(inspect(map)).toMatchObject({ connected: true, subs: [mapKey$] });
    expect(inspect(mapKey$)?.deps).toEqual([map]);
    expect(formatTree(mapKey$)).toMatch(/^computed\(mapKey\) = 5\n└── map#\d+ = Map\(2\)$/);
    expect(formatTree(map, "subs")).toMatch(/^map#\d+ = Map\(2\)\n└── computed\(mapKey\) = 5$/);

    const setKey$ = computed(() => set.has("x"), { name: "setKey" });
    expect(setKey$.get()).toBe(true);
    expect(inspect(set)).toMatchObject({ connected: true, subs: [setKey$] });
    expect(inspect(setKey$)?.deps).toEqual([set]);
    expect(formatTree(setKey$)).toMatch(/^computed\(setKey\) = true\n└── set#\d+ = Set\(2\)$/);
    mapKey$.dispose();
    setKey$.dispose();
    expect(inspect(map)).toMatchObject({ connected: false, subs: [] });
    expect(inspect(set)).toMatchObject({ connected: false, subs: [] });

    // With subscriber on .$
    const stop = list.$.subscribe(function onList() {});
    expect(inspect(list)).toMatchObject({ connected: true, asyncSubscriberCount: 1, syncSubscriberCount: 0 });
    expect(inspect(stop)).toMatchObject({ kind: "subscribe", name: "onList", deps: [list], disposed: false });
    expect(formatTree(stop)).toMatch(/^subscribe\(onList\)\n└── list#\d+ = Array\(3\) \[async:1\]$/);
    stop();
    len$.dispose();
    c$.dispose();
    list.dispose();
    map.dispose();
    set.dispose();
  });

  it("reports disposed state and formatted disposedAt stack string in dev, and returns null in prod", () => {
    const w$ = writable(1);
    expect(inspect(w$)?.disposedAt).toBeUndefined();
    w$.dispose();
    const wSnap = inspect(w$)!;
    expect(wSnap.disposed).toBe(true);
    expect(wSnap.disposedAt).toBeTypeOf("string");
    expect(wSnap.disposedAt).not.toMatch(/^Error\n/);

    const list = reactiveList([1]);
    list.dispose();
    const listSnap = inspect(list)!;
    expect(listSnap.disposed).toBe(true);
    expect(listSnap.disposedAt).toBeTypeOf("string");
    expect(listSnap.disposedAt).not.toMatch(/^Error\n/);

    const c$ = computed(() => 1);
    c$.dispose();
    expect(inspect(c$)?.disposed).toBe(true);
    expect(inspect(c$)?.disposedAt).toBeUndefined();

    setDevMode(false);
    const wProd$ = writable(2);
    wProd$.dispose();
    expect(inspect(wProd$)).toBeNull();
    expect(formatTree(wProd$)).toBe("");
    expect(inspect()).toBeNull();
  });

  it("formats dependency and observer trees with unified 4-char box connectors", () => {
    const a$ = writable(1, { name: "a" });
    const b$ = computed(() => a$.get() * 2, { name: "b" });
    const c$ = derived([a$, b$], (a, b) => a + b, { name: "c" });
    const stopSub = c$.subscribe(function syncSub() {}, { sync: true });
    const stopAsyncSub = c$.subscribe(() => {});

    const formattedDep = formatTree(c$);
    expect(formattedDep).toBe(
      [
        "derived(c) = 3 [sync:1, async:1]",
        "├── writable(a) = 1",
        "└── computed(b) = 2",
        "    └── writable(a) = 1",
      ].join("\n"),
    );

    const formattedObs = formatTree(a$, "subs");
    expect(formattedObs).toBe(
      [
        "writable(a) = 1",
        "├── derived(c) = 3 [sync:1, async:1]",
        "└── computed(b) = 2",
        "    └── derived(c) = 3 [sync:1, async:1]",
      ].join("\n"),
    );

    expect(formatTree(null)).toBe("");
    expect(formatTree(undefined)).toBe("");

    // compute_.name fallback (preserved after dispose, respects explicit empty name) and stable numeric handles
    const namedFnComputed$ = computed(function calcTotal() {
      return a$.get();
    });
    const explicitEmptyComputed$ = computed(
      function ignoredComputed() {
        return 1;
      },
      { name: "" },
    );
    expect(inspect(namedFnComputed$)?.name).toBe("calcTotal");
    expect(inspect(explicitEmptyComputed$)?.name).toBeUndefined();
    expect(formatTree(namedFnComputed$)).toContain("computed(calcTotal)");
    explicitEmptyComputed$.dispose();

    const anon1$ = writable(1);
    const anon2$ = writable(2);
    expect(inspect(anon1$)?.name).toBeUndefined();
    const tree1 = formatTree(anon1$);
    const tree2 = formatTree(anon1$);
    const tree3 = formatTree(anon2$);
    expect(tree1).toMatch(/^writable#\d+ = 1$/);
    expect(tree1).toBe(tree2);
    expect(tree3).toMatch(/^writable#\d+ = 2$/);

    // Mark dirty & pending to cover tree status tags and various value summaries
    a$.set(2);
    const fnVal$ = writable(function namedFn() {}, { name: "fn" });
    const anonFn$ = writable(() => {});
    const arr$ = writable([1, 2]);
    const map$ = writable(new Map([["k", 1]]));
    const set$ = writable(new Set([1]));
    const obj$ = writable({ x: 1 });
    const str$ = writable("abc");
    const nullProto$ = writable(Object.create(null));
    const root$ = derived([fnVal$, anonFn$, arr$, map$, set$, obj$, str$, nullProto$], () => 0);
    root$.get();
    const formattedValues = formatTree(root$);
    expect(formattedValues).toContain("[Function: namedFn]");
    expect(formattedValues).toContain("Array(2)");
    expect(formattedValues).toContain("Map(1)");
    expect(formattedValues).toContain("Set(1)");
    expect(formattedValues).toContain("Object");
    expect(formattedValues).toContain('"abc"');

    // Watch & subscribe handles in inspect and formatTree, plus pending & running tags
    const stopWatch = watch(() => {
      c$.get();
    });
    expect(formatTree(stopWatch)).toMatch(/^watch#\d+\n└── derived\(c\)/);
    batch(() => {
      a$.set(3);
      expect(formatTree(a$, "subs")).toContain("watch#");
      expect(formatTree(a$, "subs")).toContain("[dirty, pending]");
    });

    let runningFormatted = "";
    const running$ = computed(() => {
      runningFormatted = formatTree(running$);
      return 1;
    });
    expect(running$.get()).toBe(1);
    expect(runningFormatted).toContain("[dirty, running]");

    const list = reactiveList([1]);
    const stopListSub = list.$.subscribe(() => {});
    expect(formatTree(list, "subs")).toMatch(/list#\d+ = Array\(1\)/);
    expect(formatTree(list.$, "subs")).toMatch(/list#\d+ = Array\(1\)/);
    stopListSub();

    stopWatch();
    expect(inspect(stopWatch)).toMatchObject({ kind: "watch", name: undefined, disposed: true });
    const stopNamedWatch = watch(function namedWatch() {
      c$.get();
    });
    expect(inspect(stopNamedWatch)).toMatchObject({ kind: "watch", name: "namedWatch", disposed: false });
    stopNamedWatch();
    expect(inspect(stopNamedWatch)).toMatchObject({ kind: "watch", name: "namedWatch", disposed: true });
    expect(inspect(stopSub)).toMatchObject({ kind: "subscribe", name: "syncSub", disposed: false });
    stopSub();
    stopAsyncSub();
    expect(inspect(stopSub)).toMatchObject({ kind: "subscribe", name: "syncSub", disposed: true });
    expect(formatTree(c$)).toContain("[dirty]");
    c$.dispose();
    expect(formatTree(c$)).toContain("[disposed]");

    list.dispose();
    root$.dispose();
    namedFnComputed$.dispose();
    expect(inspect(namedFnComputed$)).toMatchObject({ kind: "computed", name: "calcTotal", disposed: true });
    anon1$.dispose();
    anon2$.dispose();
    b$.dispose();
    a$.dispose();
  });

  it("exposes staticDeps, preserves derived compute.name, marks cycles in formatTree, and prunes prod paths", () => {
    const a$ = writable(1, { name: "a" });
    const b$ = writable(2, { name: "b" });
    const c$ = writable(3, { name: "c" });
    const lens$ = withSetter(a$, (v: number) => a$.set(v));

    const d1$ = derived(null, (v) => v);
    const d2$ = derived([lens$, null], function calcPair(x) {
      return x;
    });
    const d2b$ = derived([null, b$], (x, y) => [x, y]);
    const d3$ = derived([a$, b$, null, c$], (x, y, _n, z) => x + y + z);
    const dExplicitEmpty$ = derived(
      a$,
      function ignoredName(x) {
        return x;
      },
      { name: "" },
    );

    expect(inspect(d1$)?.staticDeps).toEqual([]);
    expect(inspect(d2$)?.name).toBe("calcPair");
    expect(inspect(d2$)?.staticDeps).toEqual([a$]);
    expect(inspect(d2b$)?.staticDeps).toEqual([b$]);
    expect(inspect(d3$)?.staticDeps).toEqual([a$, b$, c$]);
    expect(inspect(withSetter(d3$, () => {}))?.staticDeps).toEqual([a$, b$, c$]);
    expect(inspect(dExplicitEmpty$)?.name).toBeUndefined();

    // Cleared on dispose alongside compute_
    d2$.dispose();
    expect(inspect(d2$)?.staticDeps).toBeUndefined();

    // Cycle guard in formatTree marks back-edge with [cycle]
    const cycA$ = computed(() => 1, { name: "cycA" });
    const cycB$ = computed(() => 2, { name: "cycB" });
    const fakeLink = {
      source_: cycA$,
      observer_: cycB$,
      depNext_: null,
      subNext_: null,
      subPrev_: null,
      flags_: 0,
      value_: null,
    };
    (cycB$ as any).depHead_ = fakeLink;
    const fakeBack = {
      source_: cycB$,
      observer_: cycA$,
      depNext_: null,
      subNext_: null,
      subPrev_: null,
      flags_: 0,
      value_: null,
    };
    (cycA$ as any).depHead_ = fakeBack;
    expect(formatTree(cycA$)).toBe(
      [
        "computed(cycA) = undefined [dirty]",
        "└── computed(cycB) = undefined [dirty]",
        "    └── computed(cycA) = undefined [dirty, cycle]",
      ].join("\n"),
    );
    (cycA$ as any).depHead_ = null;
    (cycB$ as any).depHead_ = null;
    cycA$.dispose();
    cycB$.dispose();

    // Production mode returns null/"" and skips dev hooks in derived/flushEffects/collections
    setDevMode(false);
    const pA$ = writable(1);
    const pB$ = writable(2);
    const pList = reactiveList([1]);
    expect(inspect(pA$)).toBeNull();
    expect(inspect(pList)).toBeNull();
    expect(formatTree(pA$)).toBe("");
    pList.dispose();
    const pD$ = derived([pA$, pB$], (x, y) => x + y);
    expect(pD$.get()).toBe(3);
    const pStop = watch(
      () => {
        if (pA$.get() > 1) throw new Error("prod-eff-err");
      },
      { sync: true },
    );
    expect(() => pA$.set(2)).toThrow("prod-eff-err");
    pStop();
    pD$.dispose();
    pA$.dispose();
    pB$.dispose();

    d1$.dispose();
    d2b$.dispose();
    d3$.dispose();
    dExplicitEmpty$.dispose();
    a$.dispose();
    b$.dispose();
    c$.dispose();
  });
});
