// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CONTRACT_SYMBOL, CONTRACT_VERSION } from "../../src/base/global";
import { getDevRegistry } from "../../src/disposable/dev";
import { Reactive, useValue, useWatch } from "../../src/react";
import { writable } from "../../src/reactivity/reactivity";
import { setDevMode } from "../setup";

describe("React hooks dev managed markers", () => {
  it("marks useValue, useWatch, and Reactive subscriptions in reactManaged", () => {
    const reg = getDevRegistry();
    const count$ = writable(1);
    const seen: number[] = [];

    function Demo() {
      const n = useValue(count$);
      useWatch(() => {
        seen.push(count$.value);
      });
      return (
        <div>
          <span>{n}</span>
          <Reactive>{() => count$.value * 2}</Reactive>
        </div>
      );
    }

    const before = new Set([...reg.live].map((r) => r.deref()).filter(Boolean));
    const { unmount } = render(<Demo />);
    const created = [...reg.live].map((r) => r.deref()).filter((x): x is object => Boolean(x) && !before.has(x));

    expect(created.length).toBeGreaterThanOrEqual(3);
    for (const effect of created) {
      expect(reg.reactManaged.has(effect)).toBe(true);
    }

    unmount();
    count$.dispose();
  });

  it("handles custom mock Readable and production mode cleanly", () => {
    const fakeReadable = {
      [CONTRACT_SYMBOL]: CONTRACT_VERSION,
      get: () => 42,
      peek: () => 42,
      value: 42,
      subscribe: () => () => {},
      toJSON: () => 42,
      toString: () => "42",
      valueOf: () => 42,
    };

    function FakeReader() {
      const v = useValue(fakeReadable as never);
      return <span>{String(v)}</span>;
    }

    const { unmount: unmountFake } = render(<FakeReader />);
    unmountFake();

    setDevMode(false);
    const prod$ = writable(7);
    function ProdDemo() {
      const n = useValue(prod$);
      useWatch(() => {
        void prod$.value;
      });
      return <span>{n}</span>;
    }

    const { unmount: unmountProd } = render(<ProdDemo />);
    unmountProd();
    prod$.dispose();
  });
});
