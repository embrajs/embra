import { detach, detachable } from "./detach";
import type { Disposer } from "./types";

/**
 * Schedule a one-shot timer (`setTimeout`) returning an idempotent disposer that cancels the timer
 * and automatically detaches from any containing scopes once it fires or is cancelled early.
 *
 * @category Lifecycle
 */
export function timeout(fn: () => void, ms?: number): Disposer {
  const stop = detachable(function stop() {
    if (detach(stop)) {
      clearTimeout(id);
    }
  });
  const id = setTimeout(() => {
    detach(stop);
    fn();
  }, ms);
  return stop;
}

/**
 * Schedule a repeating timer (`setInterval`) returning an idempotent disposer that clears the interval
 * and automatically detaches from any containing scopes if cancelled early.
 *
 * @category Lifecycle
 */
export function interval(fn: () => void, ms?: number): Disposer {
  const id = setInterval(fn, ms);
  return detachable(function stop() {
    if (detach(stop)) {
      clearInterval(id);
    }
  });
}
