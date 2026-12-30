# Unified Debugging & Leak Detection (`embra/debug`)

Single debugging surface with 5 exports (`inspect`, `formatTree`, `spy`, `record`, `trackLeaks`) covering scopes, `View`s, reactive signals, collections, and active effects with zero runtime globals in production builds.

## 1. Unified Inspection & Tree Formatting (`inspect` / `formatTree`)

- **`inspect()`** (no args): inspects the currently executing `computed` or `watch` observer (`NodeSnapshot | null`).
- **`inspect(target)`** (always returns `null` in production builds):
  - `BaseScope` (`scope`, `scopeOne`, `scopeSet`, `scopeMap`, `viewScope`) or `View` (`view()`, `when()`, `match()`, `each()`, or widget exposing `.dispose`) -> `ScopeSnapshot | null` (`kind`: `"scope" | "scopeSet" | "scopeMap" | "scopeOne" | "unknown"`).
  - `Readable`, `Writable`, `withSetter` lens, reactive collection (including `collection.$`), or `watch()` / `subscribe()` cleanup handle -> `NodeSnapshot | null` (`kind`: `"writable" | "computed" | "derived" | "lens" | "watch" | "subscribe" | "list" | "map" | "set"`; non-intrusive; includes `staticDeps` on undisposed `derived()` nodes and formatted `disposedAt` stack strings).
- **`formatTree(target, direction?)`** (always returns `""` in production builds):
  - Scope, `View`, or `LeakSnapshot` -> deterministic ASCII tree (`├── ` / `└── `).
  - Reactive node, collection, or `watch()` / `subscribe()` handle -> ASCII dependency (`"deps"`, default) or observer (`"subs"`) graph (marks cycles as `[cycle]`).

```ts
import { derived, scope, watch, writable } from "embra";
import { formatTree, inspect } from "embra/debug";

const s = scope({ name: "App" });
const a$ = s.use(writable(1, { name: "a" }));
const b$ = derived(a$, (n) => n * 2, { name: "b" });
const stop = s.use(
  watch(function render() {
    b$.get();
  }),
);

console.log(inspect(s)); // ScopeSnapshot | null
console.log(formatTree(s)); // App (scope) [alive, size=2]
console.log(inspect(b$)); // NodeSnapshot (with staticDeps: [a$])
console.log(inspect(stop)); // NodeSnapshot (kind: "watch", deps: [b$])
console.log(formatTree(b$)); // dependency tree
console.log(formatTree(a$, "subs")); // observer tree
s.dispose();
```

## 2. Unified Leak Tracking (`trackLeaks`)

`trackLeaks` operates in two modes and tracks **both** undisposed scopes (`scope`, `scopeOne`, `scopeSet`, `scopeMap`, `viewScope`) and unowned active effects (`watch()`, `source.subscribe()`, including forgotten `s.use(bindText(...))` calls):

- **Callback mode**: `trackLeaks(fn, options?)` — runs sync or async `fn`, stops tracking on completion or error (always rethrowing errors), and returns `LeakReport<T>` or `Promise<LeakReport<Awaited<T>>>`.
- **Stateful mode**: `trackLeaks(options?)` — returns a `LeakTracker` (`active`, `leaks()`, `size`, `format()`, `stop()`) for `beforeEach` / `afterEach` hooks or live test harnesses (`active === false` in production builds).
- **Ownership exclusion (`options.exclude`)**: pass long-lived host scopes (`{ exclude: [hostScope] }`) to exclude their entire ownership subtrees (including transitively owned child scopes and effects) from leak reports.
- Active effects owned by a leaked scope in the same tracking window are rolled under that scope so root counts stay exact; orphan effects are reported as `EffectLeakSnapshot` (`kind: "watch" | "subscribe"`).

```ts
import { flush, scope } from "embra";
import { mount } from "embra/dom";
import { trackLeaks } from "embra/debug";

// Sync or async leak check
const report = await trackLeaks(async () => {
  const unmount = mount(document.body, MyView());
  flush();
  await Promise.resolve();
  unmount();
});
// report.total === 0, report.leaks === [], report.text === "No leaks."

// Stateful tracker with host scope exclusion
const host = scope({ name: "Host" });
const tracker = trackLeaks({ exclude: [host] });
try {
  // Resources owned by `host` are excluded; scene leaks are caught
} finally {
  tracker.stop();
}
console.log(tracker.active, tracker.size, tracker.format());
host.dispose();
```

## 3. Live Spying & Recording (`spy` / `record`)

- **`spy(listenerOrConsoleOptions?, options?)`**: live reactivity lifecycle events (`batch-start`/`end`, `flush-start`/`end`, `set`, `compute-start`/`end`, `effect-start`/`end`, `subscribe`, `dispose`) with multi-source `causes` and latest `cause`; returns a scope-detachable cleanup in development builds (no-op with one-time warning in production). Reads in filters and listeners are untracked.
  - `options.filter` accepts a node name substring, `RegExp`, target reference (signal, collection, `collection.$`, `withSetter` lens, or `watch()` / `subscribe()` cleanup handle), or predicate function.
- **`record(fn, options?)`**: captures all reactivity events during sync or async `fn` and returns `{ result, error?, events, stats, text }` (deterministic plain-text timeline summarizing values; see `events` for raw values; `timing: false` by default).
