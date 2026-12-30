import {
  AbstractScope,
  type BaseScope,
  type OwnedScope,
  scope,
  scopeMap,
  scopeOne,
  scopeSet,
  toDetachable,
  watch,
  writable,
} from "embra";
import { formatTree, inspect, type ScopeSnapshot, trackLeaks } from "embra/debug";
import { describe, expect, it } from "vitest";
import { setDevMode } from "../setup";

function asScope(snap: ScopeSnapshot | { kind: string } | null | undefined): ScopeSnapshot {
  if (!snap || !("children" in snap)) {
    throw new Error(`Expected ScopeSnapshot, received ${JSON.stringify(snap)}`);
  }
  return snap as ScopeSnapshot;
}

describe("debug", () => {
  it("inspects scopes and formats deterministic plain-text trees", () => {
    const root = scope({ name: "App" });
    const modal = root.use(scopeSet({ name: "Modal" }));
    const timers = root.use(scopeMap<string>({ name: "Timers" }));
    const active = modal.use(scopeOne({ name: "Active" }));
    const unnamed = modal.use(scope());
    active.use(() => {});
    timers.use("t", () => {});

    const snap = inspect(root)!;
    expect(snap.name).toBe("App");
    expect(snap.kind).toBe("scope");
    expect(snap.disposed).toBe(false);
    expect(snap.size).toBe(2);
    expect(snap.createdAt).toBeDefined();
    expect(snap.disposedAt).toBeUndefined();
    expect(snap.children).toHaveLength(2);

    const tree = formatTree(root);
    expect(tree).toBe(
      [
        "App (scope) [alive, size=2]",
        "├── Modal (scopeSet) [alive, size=2]",
        "│   ├── Active (scopeOne) [alive, size=1]",
        "│   └── scope [alive, size=0]",
        "└── Timers (scopeMap) [alive, size=1]",
      ].join("\n"),
    );

    // Disposing a child unlinks it from the parent dev tree and detaches from scope
    unnamed.dispose();
    expect(formatTree(modal)).toBe(
      ["Modal (scopeSet) [alive, size=1]", "└── Active (scopeOne) [alive, size=1]"].join("\n"),
    );

    // Disposing updates status and disposedAt
    root.dispose();
    const after = inspect(root)!;
    expect(after.disposed).toBe(true);
    expect(after.disposedAt).toBeDefined();
    expect(formatTree(root)).toBe("App (scope) [disposed, size=0]");
  });

  it("tracks encapsulated scopes via .dispose and detached dispose callbacks", () => {
    class Logger {
      readonly #scope = scope({ name: "Logger" });
      readonly dispose = this.#scope.dispose;
    }

    const root = scope({ name: "App" });
    const logger = root.use(new Logger());
    const detached = scope({ name: "Detached" });
    root.use(detached.dispose);

    // Non-scope disposables & already-disposed scopes are not linked as children
    const dead = scope({ name: "Dead" });
    dead.dispose();
    root.use(dead);
    root.use({ dispose() {} });
    root.use({ [Symbol.dispose]() {} });

    expect(formatTree(root)).toBe(
      [
        "App (scope) [alive, size=4]",
        "├── Logger (scope) [alive, size=0]",
        "└── Detached (scope) [alive, size=0]",
      ].join("\n"),
    );

    // Early disposal of child unlinks it from dev tree and detaches from scope
    logger.dispose();
    expect(formatTree(root)).toBe(["App (scope) [alive, size=3]", "└── Detached (scope) [alive, size=0]"].join("\n"));

    root.dispose();
    expect(detached.disposed).toBe(true);
  });

  it("updates dev tree on remove(), prod-mode mutations, and prod-created scopes", () => {
    // remove() unlinks child scopes and handles adopted/non-scope entries
    const set = scopeSet({ name: "Set" });
    const setChild = set.use(scope({ name: "SetChild" }));
    const setFn = set.use(() => {});
    set.adopt("raw", () => {});
    set.remove(setChild);
    set.remove(setFn);
    set.remove("raw");
    expect(inspect(set)?.children).toHaveLength(0);
    setChild.dispose();
    set.dispose();

    const map = scopeMap<string>({ name: "Map" });
    const mapChild = map.use("k", scope({ name: "MapChild" }));
    expect(inspect(map)?.children).toHaveLength(1);
    map.remove("k");
    expect(inspect(map)?.children).toHaveLength(0);
    mapChild.dispose();
    map.dispose();

    const one = scopeOne({ name: "One" });
    const oneChild = one.use(scope({ name: "OneChild" }));
    expect(inspect(one)?.children).toHaveLength(1);
    one.remove();
    expect(inspect(one)?.children).toHaveLength(0);
    oneChild.dispose();
    one.dispose();

    // Prod-created scope mutated/inspected in dev mode has no dev meta
    setDevMode(false);
    const prodMap = scopeMap<string>();
    setDevMode(true);
    expect(inspect(prodMap)?.kind).toBe("unknown");
    const prodChild = prodMap.use("c", scope());
    prodMap.remove("c");
    prodMap.use("d", () => {});
    prodChild.dispose();
    prodMap.dispose();

    // Prod-mode branches for scopeMap and scopeOne
    setDevMode(false);
    const pm = scopeMap<string>();
    pm.use("a", () => {});
    pm.remove("a");
    pm.use("b", () => {});
    pm.dispose();

    const po = scopeOne();
    po.use(() => {});
    po.remove();
    po.use(() => {});
    po.dispose();
    setDevMode(true);
  });

  it("handles cyclic child links safely during inspect", () => {
    const a = scope({ name: "A" });
    const b = scope({ name: "B" });
    a.use(b);
    b.use(a);
    const snap = inspect(a)!;
    expect(snap.children).toHaveLength(1);
    expect(snap.children[0].children).toHaveLength(0);
    a.dispose();
  });

  it("tracks leaked scopes in callback and stateful modes", () => {
    const clean = trackLeaks(() => {
      const s = scope({ name: "temp" });
      s.use(() => {});
      s.dispose();
      return 42;
    });
    expect(clean.result).toBe(42);
    expect(clean.leaks).toEqual([]);
    expect(clean.total).toBe(0);
    expect(clean.text).toBe("No leaks.");

    let leaked1: OwnedScope<BaseScope> | undefined;
    let leaked2: OwnedScope<BaseScope> | undefined;
    const report = trackLeaks(() => {
      leaked1 = scope({ name: "LeakA" });
      leaked2 = scopeSet({ name: "LeakB" });
      return "done";
    });
    expect(report.result).toBe("done");
    expect(report.leaks).toHaveLength(2);
    expect(report.total).toBe(2);
    expect(report.text).toContain("Leaked 2 resources:");
    expect(report.text).toContain("├── LeakA (scope)");
    expect(report.text).toContain("└── LeakB (scopeSet)");
    leaked1?.dispose();
    leaked2?.dispose();

    // Single leak pluralization + stateful trackLeaks() (without [Symbol.dispose])
    let single: OwnedScope<BaseScope> | undefined;
    {
      const tracker = trackLeaks();
      expect(tracker.active).toBe(true);
      expect(Symbol.dispose in tracker).toBe(false);
      single = scope({ name: "Single" });
      expect(tracker.leaks()).toHaveLength(1);
      expect(tracker.size).toBe(1);
      expect(tracker.format()).toContain("Leaked 1 resource:");
      expect(tracker.format()).toContain("└── Single (scope)");
      tracker.stop();
      expect(tracker.active).toBe(false);
      tracker.stop(); // idempotent
      expect(tracker.active).toBe(false);
    }
    single?.dispose();

    // Sync throw stops tracker and rethrows
    let leakedBeforeThrow: OwnedScope | undefined;
    expect(() =>
      trackLeaks(() => {
        leakedBeforeThrow = scope({ name: "BeforeThrow" });
        throw new Error("sync-boom");
      }),
    ).toThrow("sync-boom");
    leakedBeforeThrow?.dispose();

    // Returning a plain function is treated as a synchronous value
    const fnReport = trackLeaks(() => () => 123);
    expect(fnReport.result()).toBe(123);
    expect(fnReport.total).toBe(0);
  });

  it("supports async trackLeaks callbacks and custom thenables in dev and prod", async () => {
    // 1. Clean async callback
    const cleanAsync = await trackLeaks(async () => {
      const s = scope({ name: "AsyncClean" });
      await Promise.resolve();
      s.dispose();
      return "ok";
    });
    expect(cleanAsync.result).toBe("ok");
    expect(cleanAsync.total).toBe(0);
    expect(cleanAsync.text).toBe("No leaks.");

    // 2. Async callback with leak + exclusion
    const host = scope({ name: "AsyncHost" });
    let asyncLeak: OwnedScope | undefined;
    const leakyAsync = await trackLeaks(
      async () => {
        host.use(scope({ name: "HostOwned" }));
        await Promise.resolve();
        asyncLeak = scope({ name: "AsyncLeak" });
        return 7;
      },
      { exclude: [host] },
    );
    expect(leakyAsync.result).toBe(7);
    expect(leakyAsync.total).toBe(1);
    expect(leakyAsync.leaks[0].name).toBe("AsyncLeak");
    asyncLeak?.dispose();
    host.dispose();

    // 3. Rejecting async callback stops tracker and rethrows
    await expect(
      trackLeaks(async () => {
        await Promise.resolve();
        throw new Error("async-boom");
      }),
    ).rejects.toThrow("async-boom");

    // 4. Custom thenable reads .then once and catches throwing .then
    let thenReads = 0;
    const singleReadThenable = {
      // biome-ignore lint/suspicious/noThenProperty: intentional single-read thenable test
      get then() {
        thenReads++;
        return (resolve: (v: string) => void) => resolve("thenable-ok");
      },
    };
    const thenableReport = await trackLeaks(() => singleReadThenable);
    expect(thenReads).toBe(1);
    expect(thenableReport.result).toBe("thenable-ok");

    const throwingThenable: PromiseLike<never> = {
      // biome-ignore lint/suspicious/noThenProperty: intentional throwing thenable test
      then() {
        throw new Error("then-boom");
      },
    };
    await expect(trackLeaks(() => throwingThenable)).rejects.toThrow("then-boom");

    // 5. Production async & function-return parity
    setDevMode(false);
    const prodAsync = await trackLeaks(async () => {
      await Promise.resolve();
      return 99;
    });
    expect(prodAsync).toEqual({ result: 99, leaks: [], total: 0, text: "No leaks." });
    const prodFn = trackLeaks(() => () => "fn");
    expect(prodFn.result()).toBe("fn");
    await expect(
      trackLeaks(async () => {
        throw new Error("prod-async-boom");
      }),
    ).rejects.toThrow("prod-async-boom");
  });

  it("excludes ownership subtrees transitively via trackLeaks({ exclude })", () => {
    const host = scope({ name: "Host" });
    const hostWidget = { dispose: host.dispose };
    const detachedHost = scope({ name: "DetachedHost" });
    const count$ = writable(0, { name: "count" });

    // 1. Direct child scopes, multi-level subtrees, late-linked scopes, and effects under excluded host
    const tracker = trackLeaks({
      exclude: [hostWidget, detachedHost.dispose, { dispose() {} }],
    });
    const toolScope = host.use(scope({ name: "Tool" }));
    const nested = toolScope.use(scopeSet({ name: "Nested" }));
    nested.use(count$.subscribe(() => {}));
    const lateLinked = scope({ name: "LateLinked" });
    lateLinked.use(
      watch(() => {
        count$.get();
      }),
    );
    detachedHost.use(lateLinked);

    // All created resources are owned by excluded hosts -> 0 leaks
    expect(tracker.size).toBe(0);
    expect(tracker.leaks()).toEqual([]);
    expect(tracker.format()).toBe("No leaks.");

    // 2. Unowned scene leak alongside excluded host resources -> only scene leak is reported
    const sceneLeak = scope({ name: "SceneLeak" });
    expect(tracker.size).toBe(1);
    expect(tracker.leaks().map((l) => l.name)).toEqual(["SceneLeak"]);

    // 3. Unlinking a tracked child from an excluded scope without disposing exposes it as a leak
    const removable = scope({ name: "Removable" });
    nested.use(removable);
    expect(tracker.size).toBe(1);
    nested.remove(removable);
    expect(tracker.size).toBe(2);
    expect(tracker.leaks().map((l) => l.name)).toEqual(["SceneLeak", "Removable"]);

    // 4. Cyclic scopes NOT owned by excluded host are safely detected without infinite recursion
    const cycA = scope({ name: "CycA" });
    const cycB = scope({ name: "CycB" });
    cycA.use(cycB);
    cycB.use(cycA);
    expect(tracker.size).toBe(4);

    // 5. Excluding a scope created inside the window excludes itself directly
    tracker.stop();
    cycA.dispose();
    removable.dispose();
    sceneLeak.dispose();
    detachedHost.dispose();
    host.dispose();

    const selfExcluded = scope({ name: "SelfExcluded" });
    const directTracker = trackLeaks({ exclude: [selfExcluded] });
    const directChild = selfExcluded.use(scope({ name: "DirectChild" }));
    expect(directTracker.size).toBe(0);
    directTracker.stop();
    directChild.dispose();
    selfExcluded.dispose();
    count$.dispose();
  });

  it("reports root-level leak forests across nesting, window boundaries, duplicates, DAGs, and cycles", () => {
    // 1. Parent & child both created in tracking window -> single root tree
    {
      const tracker = trackLeaks();
      const parent = scope({ name: "Parent" });
      parent.use(scope({ name: "Child" }));
      tracker.stop();

      const roots = tracker.leaks();
      expect(roots).toHaveLength(1);
      expect(tracker.size).toBe(2);
      const root0 = asScope(roots[0]);
      expect(root0.name).toBe("Parent");
      expect(root0.createdAt).toBeDefined();
      expect(root0.children).toHaveLength(1);
      expect(root0.children[0].name).toBe("Child");
      expect(root0.children[0].createdAt).toBeDefined();

      const text = tracker.format();
      const lines = text.split("\n");
      expect(lines[0]).toBe("Leaked 1 root (2 resources total):");
      expect(lines[1]).toBe("└── Parent (scope) [alive, size=1]");
      expect(lines[2]).toMatch(/^ {4}│ {3}at /);
      expect(lines[3]).toBe("    └── Child (scope) [alive, size=0]");
      expect(lines[4]).toMatch(/^ {12}at /);

      parent.dispose();
    }

    // 2. Parent outside window, child + grandchild inside -> child is root
    {
      const outerParent = scope({ name: "OuterParent" });
      let child: OwnedScope | undefined;
      const report = trackLeaks(() => {
        child = outerParent.use(scope({ name: "InnerChild" }));
        child.use(scope({ name: "InnerGrandchild" }));
      });
      expect(report.leaks).toHaveLength(1);
      expect(report.total).toBe(2);
      const root0 = asScope(report.leaks[0]);
      expect(root0.name).toBe("InnerChild");
      expect(root0.children).toHaveLength(1);
      expect(root0.children[0].name).toBe("InnerGrandchild");
      expect(report.text).toContain("Leaked 1 root (2 resources total):");
      outerParent.dispose();
    }

    // 3. Parent inside window holding a pre-existing child created outside
    {
      const preExisting = scope({ name: "ExternalChild" });
      let innerParent: OwnedScope | undefined;
      const report = trackLeaks(() => {
        innerParent = scope({ name: "InnerParent" });
        innerParent.use(preExisting);
      });
      expect(report.leaks).toHaveLength(1);
      expect(report.total).toBe(1);
      const root0 = asScope(report.leaks[0]);
      expect(root0.name).toBe("InnerParent");
      expect(root0.children).toHaveLength(1);
      expect(root0.children[0].name).toBe("ExternalChild");
      expect(report.text).toContain("Leaked 1 resource:");
      innerParent?.dispose();
    }

    // 4. Multiple independent scopes with the same name and creation stack are not merged
    {
      const createDup = () => scope({ name: "Dup" });
      const created: OwnedScope<BaseScope>[] = [];
      const report = trackLeaks(() => {
        for (let i = 0; i < 2; i++) {
          created.push(createDup());
        }
      });
      expect(report.leaks).toHaveLength(2);
      expect(report.total).toBe(2);
      expect(report.leaks[0]).not.toBe(report.leaks[1]);
      expect(report.leaks[0].createdAt).toBe(report.leaks[1].createdAt);
      for (const s of created) s.dispose();
    }

    // 5. Multi-parent DAG across two roots sharing a leaked child
    {
      let p1: OwnedScope | undefined;
      let p2: OwnedScope | undefined;
      let shared: OwnedScope | undefined;
      const report = trackLeaks(() => {
        p1 = scope({ name: "P1" });
        p2 = scope({ name: "P2" });
        shared = scope({ name: "Shared" });
        p1.use(shared);
        p2.use(shared);
      });
      expect(report.leaks).toHaveLength(2);
      expect(report.total).toBe(3);
      expect(asScope(report.leaks[0]).name).toBe("P1");
      expect(asScope(report.leaks[0]).children[0].name).toBe("Shared");
      expect(asScope(report.leaks[1]).name).toBe("P2");
      expect(asScope(report.leaks[1]).children[0].name).toBe("Shared");
      expect(report.text).toContain("Leaked 2 roots (3 resources total):");
      p1?.dispose();
      p2?.dispose();
    }

    // 6. Diamond DAG within a single root
    {
      let root: OwnedScope | undefined;
      const report = trackLeaks(() => {
        root = scope({ name: "Root" });
        const a = root.use(scope({ name: "A" }));
        const b = root.use(scope({ name: "B" }));
        const c = scope({ name: "C" });
        a.use(c);
        b.use(c);
      });
      expect(report.leaks).toHaveLength(1);
      expect(report.total).toBe(4);
      expect(report.text).toContain("Leaked 1 root (4 resources total):");
      root?.dispose();
    }

    // 7. Pure cycle inside tracking window is still reported
    {
      let a: OwnedScope | undefined;
      let b: OwnedScope | undefined;
      const report = trackLeaks(() => {
        a = scope({ name: "CycleA" });
        b = scope({ name: "CycleB" });
        a.use(b);
        b.use(a);
      });
      expect(report.leaks).toHaveLength(1);
      expect(report.total).toBe(2);
      const root0 = asScope(report.leaks[0]);
      expect(root0.name).toBe("CycleA");
      expect(root0.children).toHaveLength(1);
      expect(root0.children[0].name).toBe("CycleB");
      expect(report.text).toContain("Leaked 1 root (2 resources total):");
      a?.dispose();
    }

    // 8. Empty createdAt stack formatting branch
    {
      const origCapture = Error.captureStackTrace;
      let emptyStackScope: OwnedScope<BaseScope> | undefined;
      try {
        Error.captureStackTrace = (err: { stack?: string }) => {
          err.stack = "Error";
        };
        const report = trackLeaks(() => {
          emptyStackScope = scope({ name: "NoStack" });
        });
        expect(report.leaks).toHaveLength(1);
        expect(report.text).toBe(["Leaked 1 resource:", "└── NoStack (scope) [alive, size=0]"].join("\n"));
      } finally {
        Error.captureStackTrace = origCapture;
        emptyStackScope?.dispose();
      }
    }
  });

  it("prunes scopes disposed after tracker.stop()", () => {
    const tracker = trackLeaks();
    const parent = scope({ name: "Parent" });
    const child = parent.use(scope({ name: "Child" }));
    tracker.stop();

    // New scopes created after stop() are ignored
    const afterStop = scope({ name: "AfterStop" });
    expect(tracker.size).toBe(2);

    // Disposing child after stop() removes it instead of promoting a [disposed] root
    child.dispose();
    expect(tracker.size).toBe(1);
    const remaining = tracker.leaks();
    expect(remaining).toHaveLength(1);
    const root0 = asScope(remaining[0]);
    expect(root0.name).toBe("Parent");
    expect(root0.children).toHaveLength(0);
    expect(tracker.format()).toContain("Leaked 1 resource:");

    // Disposing remaining parent clears leaks via leaks() directly too
    parent.dispose();
    expect(tracker.leaks()).toEqual([]);
    expect(tracker.size).toBe(0);
    expect(tracker.format()).toBe("No leaks.");

    afterStop.dispose();
  });

  it("degrades to pure no-op stubs in production mode", () => {
    setDevMode(false);
    const s1 = scope();
    const s2 = scopeSet();
    const s3 = scopeMap();
    const s4 = scopeOne();
    const custom: BaseScope = {
      disposed: false,
      size: 0,
      signal: new AbortController().signal,
    };

    expect(inspect(s1)).toBeNull();
    expect(inspect(s2)).toBeNull();
    expect(inspect(s3)).toBeNull();
    expect(inspect(s4)).toBeNull();
    expect(inspect(custom)).toBeNull();
    expect(formatTree(s1)).toBe("");

    const report = trackLeaks(() => {
      const leaked = scope();
      return leaked;
    });
    expect(report.leaks).toEqual([]);
    expect(report.total).toBe(0);
    expect(report.text).toBe("No leaks.");

    const prodTracker = trackLeaks();
    const prodLeaked = scope();
    expect(prodTracker.active).toBe(false);
    expect(prodTracker.size).toBe(0);
    expect(prodTracker.leaks()).toEqual([]);
    expect(prodTracker.format()).toBe("No leaks.");
    prodTracker.stop();
    prodLeaked.dispose();

    s1.dispose();
    s2.dispose();
    s3.dispose();
    s4.dispose();
    report.result.dispose();
  });

  it("lazily infers caller names across classes, functions, and methods", () => {
    class SearchBox {
      readonly #s = scope();
      readonly #set = scopeSet();
      readonly #map = scopeMap();
      readonly #one = scopeOne();

      inspectAll() {
        return [inspect(this.#s)!, inspect(this.#set)!, inspect(this.#map)!, inspect(this.#one)!];
      }

      mount() {
        return scope();
      }

      dispose() {
        this.#s.dispose();
        this.#set.dispose();
        this.#map.dispose();
        this.#one.dispose();
      }
    }

    class SubSearchBox extends SearchBox {}

    class CtorBox {
      readonly s: OwnedScope<BaseScope>;
      constructor() {
        this.s = scope();
      }
    }

    function createFeature() {
      return scope();
    }

    const createArrow = () => scope();

    const box = new SearchBox();
    const [sSnap, setSnap, mapSnap, oneSnap] = box.inspectAll();
    expect(sSnap.name).toBe("SearchBox");
    expect(setSnap.name).toBe("SearchBox");
    expect(mapSnap.name).toBe("SearchBox");
    expect(oneSnap.name).toBe("SearchBox");

    // Repeated inspect() hits cached name & createdAt
    expect(box.inspectAll()[0].name).toBe("SearchBox");
    expect(box.inspectAll()[0].createdAt).toBe(sSnap.createdAt);

    const mounted = box.mount();
    expect(inspect(mounted)?.name).toBe("SearchBox.mount");
    mounted.dispose();
    box.dispose();

    // Subclass field uses definition-site class name
    const sub = new SubSearchBox();
    expect(sub.inspectAll()[0].name).toBe("SearchBox");
    sub.dispose();

    // Constructor-created scope
    const ctorBox = new CtorBox();
    expect(inspect(ctorBox.s)?.name).toBe("CtorBox");
    ctorBox.s.dispose();

    // Named function & arrow function
    const fnScope = createFeature();
    const arrowScope = createArrow();
    expect(inspect(fnScope)?.name).toBe("createFeature");
    expect(inspect(arrowScope)?.name).toBe("createArrow");

    // Explicit name overrides inferred name
    function namedWithExplicit() {
      return scope({ name: "ExplicitName" });
    }
    const explicit = namedWithExplicit();
    expect(inspect(explicit)?.name).toBe("ExplicitName");
    explicit.dispose();

    // Disposed error uses inferred name & lazily formatted disposedAt
    fnScope.dispose();
    expect(inspect(fnScope)?.disposedAt).toBeDefined();
    expect(inspect(fnScope)?.disposedAt).toBe(inspect(fnScope)?.disposedAt);
    expect(() => fnScope.use(() => {})).toThrow('Cannot use disposed scope "createFeature".');

    arrowScope.dispose();
  });

  it("handles non-V8 stack fallbacks and unparseable frames", () => {
    const origCapture = Error.captureStackTrace;
    try {
      // Fallback without Error.captureStackTrace
      (Error as { captureStackTrace?: unknown }).captureStackTrace = undefined;
      class CustomScope extends AbstractScope {}
      class FallbackBox {
        readonly s = scope();
        readonly m = scopeMap();
        readonly c = new CustomScope();
      }
      const fb = new FallbackBox();
      expect(inspect(fb.s)?.name).toBe("FallbackBox");
      expect(inspect(fb.m)?.name).toBe("FallbackBox");
      expect(inspect(fb.c)?.name).toBe("FallbackBox");
      fb.s.dispose();
      fb.m.dispose();
      fb.c.dispose();
      expect(inspect(fb.s)?.disposedAt).toBeDefined();

      // Synthetic stack formats via captureStackTrace stub
      const mockStack = (stack: string) => {
        Error.captureStackTrace = (err: { stack?: string }) => {
          err.stack = stack;
        };
        const s = scope();
        const name = inspect(s)?.name;
        s.dispose();
        return name;
      };

      expect(mockStack("Error\n    at <anonymous> (file.ts:1:1)")).toBeUndefined();
      expect(mockStack("Error\n    at <instance_members_initializer> (file.ts:1:1)")).toBeUndefined();
      expect(mockStack("Error")).toBeUndefined();
      expect(mockStack("createWidget@https://example.com/app.js:10:2")).toBe("createWidget");
      expect(mockStack("anonymous@https://example.com/app.js:10:2")).toBeUndefined();
      expect(mockStack("@https://example.com/app.js:10:2")).toBeUndefined();
    } finally {
      Error.captureStackTrace = origCapture;
    }
  });

  it("inspects, nests, infers caller names, and tracks leaks for AbstractScope subclasses", () => {
    class DomScope extends AbstractScope {
      register(fn: () => void) {
        return this.use(fn);
      }
    }

    class AppDomScope extends DomScope {}

    class Panel {
      readonly s = new DomScope();
      mount() {
        return new AppDomScope();
      }
    }

    const panel = new Panel();
    const mounted = panel.mount();
    expect(inspect(panel.s)?.name).toBe("Panel");
    expect(inspect(panel.s)?.kind).toBe("scope");
    expect(inspect(mounted)?.name).toBe("Panel.mount");

    const root = scope({ name: "App" });
    const child = root.use(new DomScope({ name: "DomChild" }));
    child.register(() => {});
    expect(formatTree(root)).toBe(["App (scope) [alive, size=1]", "└── DomChild (scope) [alive, size=1]"].join("\n"));

    let leaked: OwnedScope<BaseScope> | undefined;
    const report = trackLeaks(() => {
      leaked = new DomScope({ name: "LeakedDom" });
    });
    expect(report.leaks).toHaveLength(1);
    expect(report.text).toContain("LeakedDom (scope)");

    leaked?.dispose();
    mounted.dispose();
    panel.s.dispose();
    root.dispose();
  });

  it("tracks unowned watch() and subscribe() leaks, inspects effect handles, and supports LeakSnapshot/IDisposable formatting", () => {
    const count$ = writable(0, { name: "count" });

    // 1. Orphan watch() and source.subscribe() are caught as EffectLeakSnapshots
    let stopOrphanWatch: (() => void) | undefined;
    let stopOrphanSub: (() => void) | undefined;
    const orphanReport = trackLeaks(() => {
      stopOrphanWatch = watch(function orphanEffect() {
        count$.get();
      });
      stopOrphanSub = count$.subscribe(function orphanSub() {});
    });
    expect(orphanReport.total).toBe(2);
    expect(orphanReport.leaks).toHaveLength(2);
    expect(orphanReport.leaks[0]).toMatchObject({ kind: "watch", name: "orphanEffect", disposed: false });
    expect("size" in orphanReport.leaks[0]).toBe(false);
    expect("children" in orphanReport.leaks[0]).toBe(false);
    expect(orphanReport.leaks[1]).toMatchObject({ kind: "subscribe", name: "orphanSub", disposed: false });
    expect(orphanReport.text).toContain("orphanEffect (watch) [alive]");
    expect(orphanReport.text).toContain("orphanSub (subscribe) [alive]");
    expect(formatTree(orphanReport.leaks[0])).toBe("orphanEffect (watch) [alive]");
    expect(formatTree(orphanReport.leaks[1])).toBe("orphanSub (subscribe) [alive]");

    // inspect() on a watch/subscribe handle returns a NodeSnapshot with kind "watch" / "subscribe"
    const watchSnap = inspect(stopOrphanWatch);
    expect(watchSnap).toMatchObject({ kind: "watch", name: "orphanEffect", disposed: false, deps: [count$] });
    const subSnap = inspect(stopOrphanSub);
    expect(subSnap).toMatchObject({ kind: "subscribe", name: "orphanSub", disposed: false, deps: [count$] });

    stopOrphanWatch?.();
    stopOrphanSub?.();

    const disposedWatchSnap = inspect(stopOrphanWatch);
    expect(disposedWatchSnap?.disposed).toBe(true);
    expect(disposedWatchSnap?.disposedAt).toBeTypeOf("string");
    const disposedSubSnap = inspect(stopOrphanSub);
    expect(disposedSubSnap?.disposed).toBe(true);
    expect(disposedSubSnap?.disposedAt).toBeTypeOf("string");

    // 2. Effects owned by a leaked scope roll under the scope without double-counting or polluting formatTree
    let leakedScope: OwnedScope | undefined;
    const ownedReport = trackLeaks(() => {
      leakedScope = scope({ name: "Owner" });
      leakedScope.use(
        watch(() => {
          count$.get();
        }),
      );
      leakedScope.use(count$.subscribe(() => {}));
    });
    expect(ownedReport.total).toBe(1);
    expect(ownedReport.leaks).toHaveLength(1);
    const ownerSnap = asScope(ownedReport.leaks[0]);
    expect(ownerSnap.name).toBe("Owner");
    expect(ownerSnap.children).toEqual([]);
    expect(formatTree(leakedScope!)).toBe("Owner (scope) [alive, size=2]");
    expect(formatTree(ownedReport.leaks[0])).toBe("Owner (scope) [alive, size=2]");
    leakedScope?.dispose();

    // 3. Disposing an orphan effect after tracker.stop() prunes it cleanly
    const tracker = trackLeaks();
    const stopLate = watch(() => {
      count$.get();
    });
    tracker.stop();
    expect(tracker.size).toBe(1);
    stopLate();
    expect(tracker.size).toBe(0);
    expect(tracker.leaks()).toEqual([]);

    // 4. Inspecting an encapsulated scope-backed IDisposable and formatting it directly
    const inner = scope({ name: "WidgetScope" });
    const widget = { dispose: inner.dispose };
    expect(inspect(widget)?.name).toBe("WidgetScope");
    expect(formatTree(widget)).toBe("WidgetScope (scope) [alive, size=0]");
    widget.dispose();

    // 5. Non-snapshot objects with disposed boolean are not confused with LeakSnapshot
    expect(formatTree({ disposed: false, kind: "watch", deps: [] })).toBe("");
    expect(formatTree({ disposed: false, size: 0, children: [] })).toBe("");

    count$.dispose();
  });

  it("does not inspect unrelated entries when removing a uniquely registered child", () => {
    const host = scopeMap();
    const child = host.use("child", scope());
    host.use("alias", toDetachable(child.dispose));
    const sibling = scope();
    let reads = 0;
    host.use("sibling", {
      get dispose() {
        reads++;
        return sibling.dispose;
      },
    });
    host.use("unique", scope());
    reads = 0;
    host.flush("unique");
    expect(reads).toBe(0);
    host.remove("alias");
    expect(inspect(host)?.children).toHaveLength(2);
    host.remove("child");
    host.use("child", child);
    reads = 0;
    host.flush("child");
    expect(reads).toBe(0);
    host.dispose();
  });

  it("keeps debug ownership until the last scopeMap registration is removed", () => {
    const host = scopeMap();
    const tracker = trackLeaks({ exclude: [host] });
    const child = host.use("a", scope());
    host.use("b", child);
    host.remove("a");
    expect(inspect(host)?.children).toHaveLength(1);
    expect(tracker.size).toBe(0);
    host.remove("b");
    expect(tracker.size).toBe(1);
    child.dispose();
    tracker.stop();
    host.dispose();
  });
});
