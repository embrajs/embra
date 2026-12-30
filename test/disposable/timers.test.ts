import { interval, scope, timeout } from "embra";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("timers", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("timeout", () => {
    it("fires after delay and auto-detaches from scope", () => {
      const s = scope();
      const fn = vi.fn();
      const stop = s.use(timeout(fn, 100));
      expect(s.size).toBe(1);

      vi.advanceTimersByTime(99);
      expect(fn).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1);
      expect(fn).toHaveBeenCalledTimes(1);
      expect(s.size).toBe(0);

      const clearSpy = vi.spyOn(globalThis, "clearTimeout");
      stop(); // idempotent after firing; must not clear a potentially reused timer ID
      expect(clearSpy).not.toHaveBeenCalled();
      clearSpy.mockRestore();
      s.dispose();
    });

    it("cancels before firing on early stop() or scope.dispose()", () => {
      const s = scope();
      const fn1 = vi.fn();
      const fn2 = vi.fn();
      const stop1 = s.use(timeout(fn1, 100));
      s.use(timeout(fn2));

      const clearSpy = vi.spyOn(globalThis, "clearTimeout");
      stop1();
      stop1(); // idempotent; only clears once
      expect(clearSpy).toHaveBeenCalledTimes(1);
      clearSpy.mockRestore();
      expect(s.size).toBe(1);

      s.dispose();
      vi.advanceTimersByTime(200);
      expect(fn1).not.toHaveBeenCalled();
      expect(fn2).not.toHaveBeenCalled();
    });
  });

  describe("interval", () => {
    it("fires repeatedly and stops on early cancel or scope.dispose()", () => {
      const s = scope();
      const fn1 = vi.fn();
      const fn2 = vi.fn();
      const stop1 = s.use(interval(fn1, 100));
      s.use(interval(fn2, 100));
      expect(s.size).toBe(2);

      vi.advanceTimersByTime(250);
      expect(fn1).toHaveBeenCalledTimes(2);
      expect(fn2).toHaveBeenCalledTimes(2);

      const clearSpy = vi.spyOn(globalThis, "clearInterval");
      stop1();
      stop1(); // idempotent; only clears once
      expect(clearSpy).toHaveBeenCalledTimes(1);
      clearSpy.mockRestore();
      expect(s.size).toBe(1);
      vi.advanceTimersByTime(200);
      expect(fn1).toHaveBeenCalledTimes(2);
      expect(fn2).toHaveBeenCalledTimes(4);

      s.dispose();
      vi.advanceTimersByTime(200);
      expect(fn2).toHaveBeenCalledTimes(4);
    });
  });
});
