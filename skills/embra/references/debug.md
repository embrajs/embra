# Unified Debugging & Leak Detection (`embra/debug`)

Single debugging surface covering scopes, `View`s, reactive signals, and collections with zero production overhead (`getNodes`, `trackLeaks`, `createLeakTracker`, `spy`, `trace`, and `record` degrade to no-ops / empty results in production builds).

## 1. Unified Inspection & Tree Formatting (`inspect` / `formatTree`)

- **`inspect()`** (no args): inspects the currently executing `computed` or `watch` observer (`NodeSnapshot | null`).
- **`inspect(target)`**:
  - `BaseScope` (`scope`, `scopeOne`, `scopeSet`, `scopeMap`, `viewScope`) or `View` (`view()`, `when()`, `match()`, `each()`, or widget exposing `.dispose`) -> `ScopeSnapshot`.
  - `Readable`, `Writable`, `withSetter` lens, `WatchNode`, or reactive collection -> `NodeSnapshot | null` (non-intrusive; does not trigger lazy evaluation or tracking; includes `staticDeps` on undisposed `derived()` nodes).
- **`formatTree(target, direction?)`**:
  - Scope, `View`, or `ScopeSnapshot` -> deterministic ASCII scope hierarchy (`├──` / `└──`).
  - Reactive node, collection, or `GraphTreeNode` -> ASCII dependency (`"deps"`, default) or observer (`"subs"`) graph (cycle-safe).

```ts
import { derived, scope, writable } from "embra";
import { formatTree, getNodeId, getNodes, inspect } from "embra/debug";

const s = scope({ name: "App" });
const a$ = s.use(writable(1, { name: "a" }));
const b$ = derived(a$, (n) => n * 2, { name: "b" });

console.log(inspect(s)); // ScopeSnapshot
console.log(formatTree(s)); // App (scope) [alive, size=1]
console.log(inspect(b$)); // NodeSnapshot (with staticDeps: [a$])
console.log(formatTree(b$)); // dependency tree
console.log(formatTree(a$, "subs")); // observer tree
console.log(getNodeId(b$), getNodes().length);
s.dispose();
```

## 2. Unified Leak Tracking (`trackLeaks` / `createLeakTracker`)

`trackLeaks(fn)` and `createLeakTracker()` track **both** undisposed scopes (`scope`, `scopeOne`, `scopeSet`, `scopeMap`, `viewScope`) and unowned active effects (`watch()`, `source.subscribe()`, including forgotten `s.use(bindText(...))` calls):

- Active effects owned by a leaked scope in the same tracking window are rolled under that scope so root counts stay exact.
- Orphan effects (never registered in a scope, or left alive after their view/scope disposed) are reported directly with `kind: "watch" | "subscribe"` and their creation stack trace.
- `LeakTracker` exposes `leaks()`, `size`, `format()`, and `stop()` (call `tracker.stop()` in `finally` or `afterEach`).

```ts
import { flush, writable } from "embra";
import { mount } from "embra/dom";
import { createLeakTracker, trackLeaks } from "embra/debug";

// Sync leak check
const report = trackLeaks(() => {
  const unmount = mount(document.body, MyView());
  flush();
  unmount();
});
// report.total === 0, report.leaks === [], report.text === "No leaks."

// Async / hook leak tracker
const tracker = createLeakTracker();
try {
  // ...async steps...
} finally {
  tracker.stop();
}
console.log(tracker.size, tracker.format());
```

## 3. Recording, Tracing & Spying (`record` / `spy` / `trace` / `untrace` / `customFormatter`)

- **`record(fn, options?)`**: captures all reactivity events (sync or async) and returns `{ result, error?, events, stats, text }` (deterministic plain-text timeline; `timing: false` by default).
- **`spy(listenerOrConsoleOptions?, options?)`**: live reactivity lifecycle events (`batch-start`/`end`, `flush-start`/`end`, `set`, `compute-start`/`end`, `effect-start`/`end`, `subscribe`, `dispose`) with multi-source `causes` and latest `cause`; returns a scope-detachable cleanup in development builds.
- **`trace(target, config?)` / `untrace(target)`**: passive tracing for nodes/collections (preserves `computed` laziness and auto-disconnect) or callback wrapper for `watch`/`computed` functions with dependency diffs.
- **`customFormatter()`**: idempotently registers Chrome DevTools custom object formatters for reactive nodes and collections.
