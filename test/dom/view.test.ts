// @vitest-environment jsdom
import { DETACHED_DISPOSER, flush, scope, scopeOne, scopeSet, writable } from "embra";
import { formatTree, inspect, trackLeaks } from "embra/debug";
import { bindText, el, isView, listen, mount, type View, type ViewScope, view, when } from "embra/dom";
import { describe, expect, it, vi } from "vitest";
import { dev_getState, dev_state } from "../../src/dom/shared";
import { setDevMode } from "../setup";

class SearchBox implements View<HTMLDivElement> {
  readonly #s = scope({ name: "SearchBox" });
  readonly #input: HTMLInputElement;
  readonly el: HTMLDivElement;
  readonly dispose = this.#s.dispose;

  constructor(initial = "") {
    this.#input = el("input", { type: "search", value: initial });
    this.el = el("div", { className: "search-box" }, this.#input);
  }

  get value(): string {
    return this.#input.value;
  }

  reset(): void {
    this.#input.value = "";
  }
}

describe("isView", () => {
  it("identifies View objects across all value shapes", () => {
    const v = view(() => el("div"));
    expect(isView(v)).toBe(true);
    expect(isView(null)).toBe(false);
    expect(isView(undefined)).toBe(false);
    expect(isView(el("div"))).toBe(false);
    expect(isView({ el: el("div") })).toBe(false);
    expect(isView({ el: "not-a-node", dispose: () => {} })).toBe(false);
    v.dispose();
  });
});

describe("view & ViewScope", () => {
  it("composes child Views via s.h(), widgets via s.use(), returns child View directly, and disposes cleanly", () => {
    const report = trackLeaks(() => {
      const disposed: string[] = [];

      const Child = (label: string) =>
        view(
          (s) => {
            s.use(() => disposed.push(label));
            return el("span", label);
          },
          { name: `Child:${label}` },
        );

      const Parent = () =>
        view(function ParentSetup(s) {
          const box = s.use(new SearchBox("init"));
          const show = false;
          const extra: View<HTMLSpanElement> | undefined = undefined;
          const root = el("section", box.el, s.h(Child("A")), s.h(show && Child("never")), s.h(null), s.h(extra));
          s.useAll([() => disposed.push("parent-useAll")]);
          s.adopt(root, () => disposed.push("parent-adopt"));
          box.reset();
          expect(box.value).toBe("");
          return root;
        });

      const rootScope = scope({ name: "Root" });
      const app = rootScope.use(Parent());
      expect(app.el.querySelectorAll("span")).toHaveLength(1);
      expect(app.el.textContent).toBe("A");
      const tree = formatTree(rootScope);
      expect(tree).toContain("ParentSetup");
      expect(tree).toContain("SearchBox");
      expect(tree).toContain("Child:A");
      expect(inspect(app)?.name).toBe("ParentSetup");
      expect(formatTree(app)).toContain("ParentSetup");

      rootScope.dispose();
      expect(disposed).toEqual(["parent-adopt", "parent-useAll", "A"]);

      // Returning a child View directly from view() adopts it and unwraps its el
      let innerDisposed = false;
      const Wrapper = () =>
        view(() =>
          view((s) => {
            s.use(() => {
              innerDisposed = true;
            });
            return el("p", "wrapped");
          }),
        );
      const wrapped = Wrapper();
      expect(wrapped.el).toBeInstanceOf(HTMLParagraphElement);
      expect(wrapped.el.textContent).toBe("wrapped");
      wrapped.dispose();
      expect(innerDisposed).toBe(true);
    });

    expect(report.leaks).toEqual([]);
  });

  it("rolls back registered resources when view() callback throws", () => {
    const report = trackLeaks(() => {
      const cleaned = vi.fn();
      expect(() =>
        view((s) => {
          s.use(cleaned);
          throw new Error("boom");
        }),
      ).toThrow("boom");
      expect(cleaned).toHaveBeenCalledTimes(1);
    });
    expect(report.leaks).toEqual([]);
  });

  it("enforces dev guards (sealed scope, outer scope leak, invalid s.view arg) and disables them in prod", () => {
    const report = trackLeaks(() => {
      let staleS!: ViewScope;
      let dynamicCleanup = 0;

      const v = view(
        (s) => {
          staleS = s;
          const slot = s.use(scopeOne());
          const pool = s.use(scopeSet());
          const btn = el("button", "run");
          s.use(
            listen(btn, "click", () => {
              slot.use(() => {
                dynamicCleanup++;
              });
              pool.use(() => {
                dynamicCleanup++;
              });
              expect(s.disposed).toBe(false);
              expect(s.signal.aborted).toBe(false);
              expect(inspect(s)?.name).toBe("GuardedComp");
            }),
          );
          return btn;
        },
        { name: "GuardedComp" },
      );

      v.el.click();

      // Post-setup calls on sealed scope throw
      expect(() => staleS.use(() => {})).toThrow(/Cannot register resources on `s` after/);
      expect(() => staleS.useAll([() => {}])).toThrow(/Cannot register resources on `s` after/);
      expect(() => staleS.adopt({}, () => {})).toThrow(/Cannot register resources on `s` after/);
      expect(() => staleS.h(null)).toThrow(/Cannot register resources on `s` after/);

      v.dispose();
      expect(dynamicCleanup).toBe(2);

      // Invalid s.h() argument in dev mode
      expect(() =>
        view((s) => {
          s.h(el("div") as any);
          return el("div");
        }),
      ).toThrow(/s\.h\(\) expects a View/);

      // Outer ViewScope used inside nested view() throws
      expect(() =>
        view((outer) => {
          const inner = view(() => {
            outer.use(() => {});
            return el("span");
          });
          return el("div", outer.h(inner));
        }),
      ).toThrow(/Outer `ViewScope` cannot register/);

      // ViewScope hides dispose/flush at compile time
      const _typeCheck = (s: ViewScope) => {
        // @ts-expect-error dispose hidden on ViewScope
        s.dispose();
        // @ts-expect-error flush hidden on ViewScope
        s.flush();
      };
      expect(_typeCheck).toBeTypeOf("function");
    });

    expect(report.leaks).toEqual([]);

    // Production mode uses bare ViewScopeImpl (covers ViewScopeImpl.h for both truthy and falsy)
    setDevMode(false);
    const prodDisposed = vi.fn();
    let prodS!: ViewScope;
    const prodApp = view((s) => {
      prodS = s;
      const child = view((cs) => {
        cs.use(prodDisposed);
        return el("span", "prod");
      });
      return el("div", s.h(child), s.h(null), s.h(false), s.h(undefined));
    });
    expect(prodApp.el.textContent).toBe("prod");
    // Prod mode does not seal
    prodS.use(() => {});
    prodApp.dispose();
    expect(prodDisposed).toHaveBeenCalledTimes(1);
  });

  it("auto-detaches bindText() from scope on early stop and catches forgotten s.use(bindText) in trackLeaks", () => {
    const label$ = writable("hi");
    const s = scope();
    const span = el("span");
    const stop = s.use(bindText(span, label$));
    expect(s.size).toBe(1);
    stop();
    expect(s.size).toBe(0);
    s.dispose();

    // Forgotten s.use(bindText(...)) inside view() is caught by trackLeaks()
    let leakedStop: (() => void) | undefined;
    const report = trackLeaks(() => {
      const v = view((vs) => {
        const node = vs.h("span");
        leakedStop = bindText(node, label$);
        return node;
      });
      v.dispose();
    });
    expect(report.total).toBe(1);
    expect(report.leaks[0].kind).toBe("subscribe");
    leakedStop?.();
    label$.dispose();
  });

  it("auto-detaches child View from containing scope on early dispose", () => {
    const parent = scope();
    const child = parent.use(view((s) => s.h("div", "child")));
    expect(parent.size).toBe(1);
    child.dispose();
    expect(parent.size).toBe(0);
    parent.dispose();
  });
});

describe("mount", () => {
  it("mounts Nodes, Fragments, Views, and null/false into Element, ShadowRoot, DocumentFragment, and Comment", () => {
    const report = trackLeaks(() => {
      // Null / undefined / false target -> pre-detached no-op disposer
      const host = el("div");
      const noopScope = scope();
      const noop = noopScope.use(mount(host, null));
      expect(noop).toBe(DETACHED_DISPOSER);
      expect(noopScope.size).toBe(0);
      noop();
      noopScope.dispose();
      expect(host.childNodes.length).toBe(0);

      // Raw Node + ShadowRoot host (idempotent unmount + auto-detach from scope)
      const shadowHost = el("div");
      const shadow = shadowHost.attachShadow({ mode: "open" });
      const portalScope = scope();
      const unmountShadow = portalScope.use(mount(shadow, el("p", "shadow")));
      expect(shadow.textContent).toBe("shadow");
      expect(portalScope.size).toBe(1);
      unmountShadow();
      unmountShadow();
      expect(portalScope.size).toBe(0);
      expect(shadow.childNodes.length).toBe(0);
      portalScope.dispose();

      // Static DocumentFragment + Comment anchor
      const anchor = document.createComment("slot");
      host.append(anchor);
      const frag = document.createDocumentFragment();
      frag.append(el("span", "a"), el("span", "b"));
      const unmountFrag = mount(anchor, frag);
      expect(host.textContent).toBe("ab");
      unmountFrag();
      expect(host.textContent).toBe("");
      expect(host.childNodes.length).toBe(1); // anchor remains

      // Empty DocumentFragment
      const emptyFrag = document.createDocumentFragment();
      const unmountEmpty = mount(host, emptyFrag);
      unmountEmpty();

      // View into DocumentFragment host
      const fragHost = document.createDocumentFragment();
      let viewDisposed = false;
      const unmountView = mount(
        fragHost,
        view((s) => {
          s.use(() => {
            viewDisposed = true;
          });
          return el("b", "bold");
        }),
      );
      expect(fragHost.childNodes.length).toBe(1);
      unmountView();
      expect(viewDisposed).toBe(true);
      expect(fragHost.childNodes.length).toBe(0);
    });

    expect(report.leaks).toEqual([]);
  });

  it("mounts control-flow dynamicFrags without pinning initial nodes, including Comment host and view(() => when(...))", () => {
    const report = trackLeaks(() => {
      const host = el("div");
      const flag$ = writable(true);
      const label$ = writable("first");

      // Mount control-flow wrapped in view() via s.h()
      const wrapped = view((s) =>
        s.h(
          when(flag$, (bs) => {
            const p = el("p");
            bs.use(bindText(p, label$));
            return p;
          }),
        ),
      );
      const unmount = mount(host, wrapped);
      const initialP = host.querySelector("p") as HTMLParagraphElement;
      expect(initialP.textContent).toBe("first");

      // Spy on initialP.remove: switching flag$ removes initialP once; unmount must NOT touch initialP again
      const removeSpy = vi.spyOn(initialP, "remove");
      flag$.set(false);
      flush();
      expect(removeSpy).toHaveBeenCalledTimes(1);
      expect(host.querySelector("p")).toBe(null);

      unmount();
      // Proves mount() did not snapshot initialP in a nodes[] closure
      expect(removeSpy).toHaveBeenCalledTimes(1);
      expect(host.childNodes.length).toBe(0);
      removeSpy.mockRestore();

      // Mount dynamicFrag before a connected Comment anchor
      const anchor = document.createComment("mount-anchor");
      host.append(anchor);
      const show$ = writable(true);
      const unmountBeforeComment = mount(
        anchor,
        when(show$, () => el("span", "before-comment")),
      );
      expect(host.textContent).toBe("before-comment");
      unmountBeforeComment();
      expect(host.textContent).toBe("");
      expect(host.childNodes.length).toBe(1);
    });

    expect(report.leaks).toEqual([]);
  });

  it("rejects detached Comment anchors, raw control-flow fragments, and mixed fragments in dev mode", () => {
    const report = trackLeaks(() => {
      // Detached Comment throws even when target is null
      const detached = document.createComment("detached");
      expect(() => mount(detached, null)).toThrow(/detached Comment anchor/);

      const host = el("div");
      const show$ = writable(true);

      // Raw control-flow DocumentFragment without View throws
      const rawWhen = when(show$, () => el("span", "x"));
      expect(() => mount(host, rawWhen.el)).toThrow(/raw control-flow DocumentFragment/);
      rawWhen.dispose();

      // Manually mixed DocumentFragment containing a control-flow anchor throws
      const mixedFrag = document.createDocumentFragment();
      const innerWhen = when(show$, () => el("span", "y"));
      mixedFrag.append(el("h1", "header"), innerWhen.el);
      expect(() => mount(host, mixedFrag)).toThrow(/containing a control-flow anchor mixed/);
      innerWhen.dispose();

      // view() also rejects returning a mixed DocumentFragment containing a control-flow anchor and rolls back cleanly
      expect(() =>
        view((s) => {
          const frag = document.createDocumentFragment();
          frag.append(el("h1", "header"), s.h(when(show$, () => el("span", "z"))));
          return frag;
        }),
      ).toThrow(/view\(\) cannot return a DocumentFragment containing a control-flow anchor mixed/);

      // Wrapping control flow inside an Element in a DocumentFragment is valid
      const safeFrag = document.createDocumentFragment();
      const safeWhen = when(show$, () => el("span", "ok"));
      safeFrag.append(el("div", safeWhen.el));
      const unmountSafe = mount(host, safeFrag);
      expect(host.textContent).toBe("ok");
      unmountSafe();
      safeWhen.dispose();
    });

    expect(report.leaks).toEqual([]);

    // Production mode skips dev checks
    setDevMode(false);
    const host = el("div");
    const show$ = writable(true);
    const w = when(show$, () => el("span", "p"));
    const unmount = mount(host, w.el);
    expect(host.textContent).toBe("p");
    unmount();
    w.dispose();
  });

  it("enforces View<DocumentFragment> self-cleanup contract, unified global dev registry, and zero prod DOM globals", () => {
    const contractSym = Symbol.for("embra");
    const globals = globalThis as Record<
      symbol,
      | Record<
          string,
          {
            __dev_dom?: {
              dev_dynamicFrags?: WeakSet<Node>;
              dev_adoptedDynamicFrags?: WeakMap<Node, unknown>;
            };
          }
        >
      | undefined
    >;
    const savedDom = globals[contractSym]?.v1?.__dev_dom;
    const host = el("div");

    try {
      // 1. view() automatically adopts static DocumentFragment nodes (non-empty and empty)
      const staticView = view(() => {
        const frag = document.createDocumentFragment();
        frag.append(el("span", "a"), el("span", "b"));
        return frag;
      });
      const wrappedStatic = view((s) => s.h("div", s.h(staticView)));
      const unmountWrapped = mount(host, wrappedStatic);
      expect(host.textContent).toBe("ab");
      unmountWrapped();
      expect(host.textContent).toBe("");

      const emptyStaticView = view(() => document.createDocumentFragment());
      const unmountEmptyStatic = mount(host, emptyStaticView);
      unmountEmptyStatic();

      // 2. Unified globalThis[Symbol.for("embra")].v1.__dev_dom registry
      expect(dev_getState()).toBe(dev_state);
      expect(globals[contractSym]?.v1?.__dev_dom).toBe(dev_state);
      expect(globals[contractSym]?.v1?.__dev_dom?.dev_dynamicFrags).toBeInstanceOf(WeakSet);

      // 3. Different contract version (v2) is isolated from v1
      const v2Frag = document.createDocumentFragment();
      v2Frag.append(el("span", "v2"));
      (globals[contractSym] ??= {}).v2 = { __dev_dom: { dev_dynamicFrags: new WeakSet([v2Frag]) } };
      const unmountV2 = mount(host, v2Frag);
      expect(host.textContent).toBe("v2");
      unmountV2();
      expect(host.textContent).toBe("");
      delete globals[contractSym]?.v2;

      // 4. Dev mode catches a custom View<DocumentFragment> that forgets to clean up in dispose()
      const leakyFrag = document.createDocumentFragment();
      leakyFrag.append(el("span", "leaky"));
      const unmountLeaky = mount(host, { el: leakyFrag, dispose: () => {} });
      expect(host.textContent).toBe("leaky");
      expect(() => unmountLeaky()).toThrow(/did not remove its mounted DOM nodes in dispose\(\)/);
      host.textContent = "";

      const leakyNested = document.createDocumentFragment();
      leakyNested.append(el("span", "nested-leaky"));
      const parentScopeView = view((s) => s.h("div", s.h({ el: leakyNested, dispose: () => {} })));
      const unmountParent = mount(host, parentScopeView);
      expect(() => unmountParent()).toThrow(/did not remove its mounted DOM nodes in dispose\(\)/);

      // Disposing an unmounted custom View<DocumentFragment> does not false-positive
      const unmountedFrag = document.createDocumentFragment();
      unmountedFrag.append(el("span", "unmounted"));
      const unmountedWrap = view((s) => {
        s.h({ el: unmountedFrag, dispose: () => {} });
        return s.h("div");
      });
      unmountedWrap.dispose();

      // 5. Custom/foreign View<DocumentFragment> works across copies in prod with zero DOM globalThis writes
      setDevMode(false);
      delete globals[contractSym]?.v1?.__dev_dom;
      const foreignFrag = document.createDocumentFragment();
      const foreignAnchor = document.createComment("foreign");
      const initialChild = el("span", "initial");
      foreignFrag.append(initialChild, foreignAnchor);
      expect(Object.getOwnPropertySymbols(foreignFrag)).toEqual([]);

      const foreignView = {
        el: foreignFrag,
        dispose: () => {
          foreignAnchor.remove();
        },
      };
      const wrapped = view((s) => s.h(foreignView));
      const unmountForeign = mount(host, wrapped);
      expect(host.textContent).toBe("initial");
      expect(globals[contractSym]?.v1?.__dev_dom).toBeUndefined();

      // Simulate custom branch teardown removing initialChild before unmount; mount() did not snapshot it
      const removeSpy = vi.spyOn(initialChild, "remove");
      initialChild.remove();
      expect(removeSpy).toHaveBeenCalledTimes(1);
      unmountForeign();
      expect(removeSpy).toHaveBeenCalledTimes(1);
      removeSpy.mockRestore();

      // Custom View<DocumentFragment> inside when() branch in prod also skips snapshotting
      const show$ = writable(true);
      const branchFrag = document.createDocumentFragment();
      const branchAnchor = document.createComment("branch");
      const branchChild = el("b", "branch-init");
      branchFrag.append(branchChild, branchAnchor);
      const branchView = {
        el: branchFrag,
        dispose: () => {
          branchAnchor.remove();
        },
      };
      const outerWhen = when(show$, () => branchView);
      const unmountOuter = mount(host, outerWhen);
      expect(host.textContent).toBe("branch-init");
      const branchRemoveSpy = vi.spyOn(branchChild, "remove");
      branchChild.remove();
      expect(branchRemoveSpy).toHaveBeenCalledTimes(1);
      unmountOuter();
      expect(branchRemoveSpy).toHaveBeenCalledTimes(1);
      branchRemoveSpy.mockRestore();
      expect(globals[contractSym]?.v1?.__dev_dom).toBeUndefined();
    } finally {
      if (globals[contractSym]?.v1) {
        globals[contractSym].v1.__dev_dom = savedDom;
      }
    }
  });
});
