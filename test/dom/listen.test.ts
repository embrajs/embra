// @vitest-environment jsdom
import { DETACHED_DISPOSER, scope, scopeMap, scopeOne, scopeSet } from "embra";
import { el, listen } from "embra/dom";
import { describe, expect, expectTypeOf, it, vi } from "vitest";

describe("listen", () => {
  it("attaches and detaches DOM event listeners", () => {
    const btn = el("button");
    const calls: number[] = [];
    const off = listen(btn, "click", () => calls.push(1));

    btn.click();
    expect(calls).toEqual([1]);

    off();
    btn.click();
    expect(calls).toEqual([1]);
  });

  it("composes cleanly with scope and forwards options", () => {
    const s = scope();
    const div = el("div");
    let count = 0;
    s.use(
      listen(
        div,
        "custom",
        () => {
          count++;
        },
        { capture: true },
      ),
    );

    div.dispatchEvent(new Event("custom"));
    expect(count).toBe(1);

    s.dispose();
    div.dispatchEvent(new Event("custom"));
    expect(count).toBe(1);
  });

  it("infers socket messages and supports listener objects for custom events", () => {
    const socket = new EventTarget() as WebSocket;
    const messages: string[] = [];
    const stop = listen(socket, "message", (event) => {
      expectTypeOf(event).toEqualTypeOf<MessageEvent>();
      messages.push(event.data);
    });
    const stopCustom = listen(socket, "ready", {
      handleEvent(event) {
        messages.push(event.type);
      },
    });
    socket.dispatchEvent(new MessageEvent("message", { data: "hello" }));
    socket.dispatchEvent(new Event("ready"));
    stop();
    stopCustom();
    socket.dispatchEvent(new Event("ready"));
    expect(messages).toEqual(["hello", "ready"]);
  });

  it("infers MediaQueryListEvent on MediaQueryList targets", () => {
    const mql = new EventTarget() as MediaQueryList;
    let calls = 0;
    const off = listen(mql, "change", (e) => {
      expectTypeOf(e).toEqualTypeOf<MediaQueryListEvent>();
      calls++;
    });

    mql.dispatchEvent(new Event("change"));
    expect(calls).toBe(1);

    off();
    mql.dispatchEvent(new Event("change"));
    expect(calls).toBe(1);
  });

  it("auto-detaches from scopes on early stop, { once: true }, and { signal }", () => {
    const btn = el("button");
    const s = scope();
    const ss = scopeSet();
    const sm = scopeMap<string>();
    const so = scopeOne();

    // 1. Early stop detaches across all scope types and is idempotent
    const fn = vi.fn();
    const stop = listen(btn, "click", fn);
    s.use(stop);
    ss.use(stop);
    sm.use("click", stop);
    so.use(stop);
    expect([s.size, ss.size, sm.size, so.size]).toEqual([1, 1, 1, 1]);

    stop();
    stop();
    expect([s.size, ss.size, sm.size, so.size]).toEqual([0, 0, 0, 0]);
    btn.click();
    expect(fn).not.toHaveBeenCalled();

    // 2. { once: true } detaches on fire (preserving `this` for functions and supporting EventListenerObject)
    let boundThis: unknown;
    const onceFn = vi.fn(function (this: unknown) {
      boundThis = this;
      expect(s.size).toBe(0);
    });
    const stopOnce = s.use(listen(btn, "click", onceFn, { once: true }));
    expect(s.size).toBe(1);
    btn.click();
    expect(onceFn).toHaveBeenCalledTimes(1);
    expect(boundThis).toBe(btn);
    expect(s.size).toBe(0);
    stopOnce(); // no-op after firing

    const objCalls: string[] = [];
    s.use(
      listen(
        btn,
        "custom",
        {
          handleEvent(e) {
            objCalls.push(e.type);
          },
        },
        { once: true },
      ),
    );
    expect(s.size).toBe(1);
    btn.dispatchEvent(new Event("custom"));
    expect(objCalls).toEqual(["custom"]);
    expect(s.size).toBe(0);

    // Early stop on { once: true } prevents firing and detaches
    const cancelledOnce = vi.fn();
    const stopEarlyOnce = s.use(listen(btn, "click", cancelledOnce, { once: true }));
    expect(s.size).toBe(1);
    stopEarlyOnce();
    expect(s.size).toBe(0);
    btn.click();
    expect(cancelledOnce).not.toHaveBeenCalled();

    // 3. { signal } already aborted returns DETACHED_DISPOSER and is skipped by scopes
    const deadCtrl = new AbortController();
    deadCtrl.abort();
    const deadFn = vi.fn();
    const deadStop = listen(btn, "click", deadFn, { signal: deadCtrl.signal });
    expect(deadStop).toBe(DETACHED_DISPOSER);
    s.use(deadStop);
    expect(s.size).toBe(0);
    btn.click();
    expect(deadFn).not.toHaveBeenCalled();

    // 4. { signal } aborting later detaches from scope
    const ctrl1 = new AbortController();
    const sigFn1 = vi.fn();
    s.use(listen(btn, "click", sigFn1, { signal: ctrl1.signal }));
    expect(s.size).toBe(1);
    ctrl1.abort();
    expect(s.size).toBe(0);
    btn.click();
    expect(sigFn1).not.toHaveBeenCalled();

    // 5. Early stop before { signal } abort detaches and removes abort listener
    const ctrl2 = new AbortController();
    const removeSpy = vi.spyOn(ctrl2.signal, "removeEventListener");
    const stopSig2 = s.use(listen(btn, "click", vi.fn(), { signal: ctrl2.signal }));
    expect(s.size).toBe(1);
    stopSig2();
    expect(s.size).toBe(0);
    expect(removeSpy).toHaveBeenCalledWith("abort", expect.any(Function));
    ctrl2.abort();

    // 6. Combined { once: true, signal } removes abort listener when event fires first
    const ctrl3 = new AbortController();
    const removeSpy3 = vi.spyOn(ctrl3.signal, "removeEventListener");
    const comboFn = vi.fn();
    s.use(listen(btn, "click", comboFn, { once: true, signal: ctrl3.signal }));
    expect(s.size).toBe(1);
    btn.click();
    expect(comboFn).toHaveBeenCalledTimes(1);
    expect(s.size).toBe(0);
    expect(removeSpy3).toHaveBeenCalledWith("abort", expect.any(Function));

    s.dispose();
    ss.dispose();
    sm.dispose();
    so.dispose();
  });
});
