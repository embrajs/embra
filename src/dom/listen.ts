import { DETACHED_DISPOSER, type Disposer, detach, detachable } from "embra";

type TypedListener<T extends EventTarget, Events> = <K extends keyof Events>(
  target: T,
  type: K,
  listener: (event: Events[K]) => void,
  options?: boolean | AddEventListenerOptions,
) => Disposer;

type GenericListener = (
  target: EventTarget,
  type: string,
  listener: EventListenerOrEventListenerObject,
  options?: boolean | AddEventListenerOptions,
) => Disposer;

type Listen = TypedListener<Window, WindowEventMap> &
  TypedListener<Document, DocumentEventMap> &
  TypedListener<HTMLElement, HTMLElementEventMap> &
  TypedListener<SVGElement, SVGElementEventMap> &
  TypedListener<MediaQueryList, MediaQueryListEventMap> &
  TypedListener<AbortSignal, AbortSignalEventMap> &
  TypedListener<VisualViewport, VisualViewportEventMap> &
  TypedListener<ShadowRoot, ShadowRootEventMap> &
  TypedListener<WebSocket, WebSocketEventMap> &
  TypedListener<EventSource, EventSourceEventMap> &
  GenericListener;

/**
 * Registers a DOM event listener on `target` and returns an idempotent, scope-detachable cleanup
 * function that removes it. Automatically detaches from containing scopes when cancelled early,
 * after firing under `{ once: true }`, or when aborted via `{ signal }`. Composes directly into
 * disposal scopes (`scope.use(listen(...))`).
 *
 * @param target - The DOM `Window`, `Document`, `Element`, or generic `EventTarget`.
 * @param type - The DOM event name.
 * @param listener - Event listener callback or listener object.
 * @param options - Optional capture boolean or `AddEventListenerOptions` (forwarded to both add and remove).
 * @returns An idempotent, scope-detachable `Disposer` function that removes the registered listener.
 *
 * @example
 * ```ts
 * import { scope } from "embra";
 * import { listen } from "embra/dom";
 *
 * const s = scope();
 * s.use(listen(window, "keydown", (e) => {
 *   if (e.key === "Escape") {
 *     s.dispose();
 *   }
 * }));
 * ```
 *
 * @function
 * @category Events & Observers
 */
export const listen: Listen = (
  target: EventTarget,
  type: string,
  listener: ((event: any) => void) | EventListenerObject,
  options?: boolean | AddEventListenerOptions,
) => {
  const signal = (options as AddEventListenerOptions | undefined)?.signal;
  if (signal?.aborted) {
    return DETACHED_DISPOSER;
  }

  let handler = listener;
  const stop = detachable(() => {
    if (detach(stop)) {
      target.removeEventListener(type, handler, options);
      signal?.removeEventListener("abort", stop);
    }
  });

  if ((options as AddEventListenerOptions | undefined)?.once) {
    handler = function (this: EventTarget, e: Event) {
      stop();
      if (typeof listener === "function") {
        listener.call(this, e);
      } else {
        listener.handleEvent(e);
      }
    };
  }

  target.addEventListener(type, handler, options);
  signal?.addEventListener("abort", stop, { once: true });
  return stop;
};
