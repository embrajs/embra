# embra

- **Verification**: Run `npm run check` after code changes (runs Biome, TypeScript, Vitest with 100% coverage, esbuild, `gen-llms.ts`, and consumer type checks against packaged declarations). Run `npm run docs` when public JSDoc or export surfaces change.
- **Development Mode (`__DEV__`)**: Guard all dev-only diagnostics and registries with `if (__DEV__)` / `__DEV__ && ...` at call sites so production builds prune them to 0 B (verified in `test/artifacts/dist.test.mts`). In tests, `__DEV__` defaults to `true`; call `setDevMode(false)` from `../test/setup` to cover production branches (auto-resets after each test).
- **Entrypoints & Tree-Shaking Discipline**:
  - `.` (`embra`): Runtime-agnostic core (lifecycle scopes + fine-grained reactivity + collections). Keep all top-level runtime/prototype/class initialization `/* @__PURE__ */`-wrapped so `{ scope }`, `{ writable, derived }`, `{ arrayShallowEqual }`, and `{ isReadable }` tree-shake cleanly without pulling unrelated subsystems.
  - `./dom` (`embra/dom`): Externally imports `"embra"` (zero duplicated core code in `dist/dom.mjs`). Keep Tier 0 (`shared.ts`, `el.ts`, `bind.ts`, `listen.ts`, `track.ts`) free of runtime imports from `"embra"` in production builds.
  - `./react` (`embra/react`): Externally imports `"embra"` and optional peer `"react"`.
  - `./debug` (`embra/debug`): Single unified debug & leak-tracking surface (no DOM types in `dist/debug.d.mts` so Node/backend projects compile cleanly). Production stubs (`getNodes`, `createLeakTracker`) must pull zero runtime globals.
- **Contract Boundaries**:
  - Cross-copy shared runtime and dev registries live under the single versioned global bucket `globalThis[Symbol.for("embra")][CONTRACT_VERSION]` in `src/base/global.ts` (`runtime_`, `__dev_scope`, `__dev_dom`); do not attach additional `globalThis` symbols. `DETACH_SYMBOL` (`Symbol.for("embra/detach")`) is stamped only on individual detachable disposers.
  - `[Symbol.dispose]` is accepted on consumer inputs (`dispose()`, `isDisposable()`, scopes) via native `Symbol.dispose` check only (no `Symbol.for("Symbol.dispose")` polyfill), and is NOT emitted on Embra-created objects (`ScopeBase`, `LeakTracker`, views, signals).
  - `WatchNode` (`watch()` and `source.subscribe()`) marks `this.dispose` via `detachable` / `detach` so early disposal or `this.dispose()` automatically detaches from containing scopes with zero wrapper closures.
  - `CONTRACT_VERSION` changes only on explicit request; keep `ValueNode` and `ComputedNode` shared field declaration/assignment order identical.
  - No `Proxy`, no `() => T` binding thunks, no implicit `number -> px` CSS conversion, no top-down `scope` drilling, no `innerHTML` / `outerHTML`.
- **Property Mangling**: Single-trailing-underscore properties (`foo_`) are mangled via `mangle-cache.json` across all four entrypoints in one build. Never reset `mangle-cache.json` casually; assign readable `_<letter>` mnemonics without collisions on shared prototypes.
- **Agent Docs (`llms.txt`)**: Edit `skills/embra/SKILL.md` and `skills/embra/references/*.md` as the source of truth; `npm run build` automatically runs `scripts/gen-llms.ts` to validate reference links and generate `llms.txt`.
