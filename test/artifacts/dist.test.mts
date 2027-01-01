import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../../", import.meta.url));
const outdir = join(root, "dist");
const entries = ["index", "dom", "react", "debug"] as const;
const agentRef = "Full usage guide and AI agent reference: `../llms.txt` (`node_modules/embra/llms.txt`).";
const jsBanner = `/** ${agentRef} */`;
const dtsBanner = `/**\n * ${agentRef}\n *\n * @packageDocumentation\n */\n`;

async function bundleConsumer(contents: string, options?: { format?: "esm" | "iife"; minify?: boolean }) {
  const result = await build({
    absWorkingDir: root,
    stdin: {
      contents,
      resolveDir: root,
      loader: "js",
    },
    bundle: true,
    write: false,
    format: options?.format ?? "esm",
    platform: "neutral",
    target: "esnext",
    treeShaking: true,
    minify: options?.minify ?? false,
    plugins: [
      {
        name: "pure-package-externals",
        setup(b) {
          b.onResolve({ filter: /^embra$/ }, (args) => ({
            path: args.path,
            external: true,
            sideEffects: false,
          }));
        },
      },
    ],
  });
  return result.outputFiles[0].text;
}

describe("packaged dist artifacts", () => {
  it("emits agent banners and contract symbols in declarations without leaking internals", async () => {
    for (const name of entries) {
      const dts = await readFile(join(outdir, `${name}.d.mts`), "utf8");
      assert.ok(dts.startsWith(dtsBanner), `Missing agent banner in ${name}.d.mts`);
    }

    const dtsFiles = (await readdir(outdir)).filter((file) => /\.d\.m?ts$/.test(file));
    const allDts = (await Promise.all(dtsFiles.map((file) => readFile(join(outdir, file), "utf8")))).join("\n");

    assert.ok(
      allDts.includes('declare const CONTRACT_SYMBOL: EmbraTypeSymbols["CONTRACT"]') &&
        allDts.includes("[CONTRACT_SYMBOL]: CONTRACT_VERSION"),
      "Global reactivity contract symbol missing from dist declarations",
    );
    assert.ok(
      allDts.includes('declare const dynamicRoot: EmbraTypeSymbols["DYNAMIC_ROOT"]') &&
        allDts.includes("readonly [dynamicRoot]: true") &&
        allDts.includes("readonly [dynamicRoot]?: never"),
      "Global dynamicRoot symbol missing from dist declarations",
    );
    assert.ok(
      !/EmbraGlobalBucket|EmbraGlobalRoot|ValueNode|ComputedNode|ScopeBase|EventChannelImpl|EmitterImpl|RelayCtxImpl/.test(
        allDts,
      ),
      "Internal declarations leaked into dist declarations",
    );
  });

  it("prunes dev diagnostics from prod bundles and externalizes subpaths without core duplication", async () => {
    const bundles = Object.fromEntries(
      await Promise.all(
        entries.flatMap((name) => [
          readFile(join(outdir, `${name}.mjs`), "utf8").then((text) => [`${name}.mjs`, text] as const),
          readFile(join(outdir, `${name}.dev.mjs`), "utf8").then((text) => [`${name}.dev.mjs`, text] as const),
        ]),
      ),
    );

    for (const [file, code] of Object.entries(bundles)) {
      assert.ok(code.startsWith(jsBanner), `Missing agent banner in ${file}`);
      assert.ok(!/process\.env|__DEV__/.test(code), `Unresolved env/dev token leaked into ${file}`);
    }

    assert.ok(
      !/__dev_|registerDevScope|getDevRegistry|getOwned|markDevReactManaged|createDevtoolsBridge|checkCollectionWrite|checkDevMutation|during computation|_detach/.test(
        bundles["index.mjs"],
      ),
      "Dev diagnostics or unmangled internals leaked into index.mjs",
    );
    assert.ok(
      bundles["index.dev.mjs"].includes("__dev_disposed_at") && bundles["index.dev.mjs"].includes("Originally"),
      "Dev diagnostics missing from index.dev.mjs",
    );
    assert.ok(
      !/getDevRegistry|__dev_scope|__dev_staticDeps|__dev_disposed_at|__dev_collectionBySource|debugger/.test(
        bundles["debug.mjs"],
      ),
      "Dev-only fields or debugger leaked into debug.mjs",
    );
    assert.ok(
      !/\bdev_|__dev_scope|getDevRegistry|aliasDevDispose|dev_scopeDom|dev_nodeScopes|dev_bindings/.test(
        bundles["dom.mjs"],
      ),
      "Dev diagnostics leaked into dom.mjs",
    );
    assert.ok(
      bundles["dom.mjs"].includes('"embra"') && !/ValueNode|ComputedNode|ScopeBase/.test(bundles["dom.mjs"]),
      "dom.mjs must externally import embra without duplicating core internals",
    );
    assert.ok(bundles["dom.dev.mjs"].includes('"embra"'), "dom.dev.mjs must externally import embra");
    assert.ok(
      bundles["react.mjs"].includes('"embra"') && bundles["react.mjs"].includes('"react"'),
      "react.mjs must externally import embra and react",
    );
    assert.ok(
      !/ValueNode|ComputedNode|ScopeBase|__dev_scope|markDevReactManaged|getDevRegistry/.test(bundles["react.mjs"]),
      "Core or dev internals leaked into react.mjs",
    );
    assert.ok(
      bundles["react.dev.mjs"].includes('"embra"') && bundles["react.dev.mjs"].includes('"react"'),
      "react.dev.mjs must externally import embra and react",
    );
  });

  it("tree-shakes static el()/svg(), listen(), and simple views cleanly", async () => {
    const elCode = await bundleConsumer('export { el, svg } from "./dist/dom.mjs";');
    assert.ok(
      !/function (bindText|bindProp|bindAttr|bindStyle|view|viewScope)\(|var listen\b|from "embra"/.test(elCode),
      "Static el()/svg() pulled reactive bindings, listeners, or embra core",
    );

    const listenCode = await bundleConsumer('export { listen } from "./dist/dom.mjs";');
    assert.ok(
      /from "embra"/.test(listenCode) && !/function (bindText|view|viewScope|mount)\(|AbortController/.test(listenCode),
      "listen() should only externally import detach helpers from embra",
    );

    const buttonCode = await bundleConsumer(
      'import { view } from "./dist/dom.mjs"; export const button = view((s) => s.h("button", "Save"));',
    );
    assert.ok(
      !/function (el|svg|when|each|match|cls|bindClassToggle|bindValue|bindChecked)\(/.test(buttonCode),
      "Simple view button pulled unused DOM helpers",
    );
  });

  it("tree-shakes core utilities, scopes, signals, and prod debug stubs cleanly", async () => {
    const arrayEqCode = await bundleConsumer(
      'import { arrayShallowEqual } from "./dist/index.mjs"; console.log(arrayShallowEqual([1], [1]));',
      { minify: true },
    );
    assert.ok(!/globalThis|Symbol\.for|loop detected|AbortController/.test(arrayEqCode));

    const isReadableCode = await bundleConsumer(
      'import { isReadable, isWritable } from "./dist/index.mjs"; console.log(isReadable(null), isWritable(null));',
      { minify: true },
    );
    assert.ok(!/globalThis|onDisposeValue|loop detected|AbortController/.test(isReadableCode));

    const scopeCode = await bundleConsumer('export { scope } from "./dist/index.mjs";', { minify: true });
    assert.ok(!/loop detected|onDisposeValue|Symbol\.for\("embra"\)|onAny/.test(scopeCode));

    const detachedCode = await bundleConsumer('export { DETACHED_DISPOSER } from "./dist/index.mjs";', {
      minify: true,
    });
    assert.ok(!/AbortController|loop detected|detach\(\) target|onAny/.test(detachedCode));

    const signalCode = await bundleConsumer('export { writable, derived } from "./dist/index.mjs";', { minify: true });
    assert.ok(!/onDisposeValue|AbortController|onAny/.test(signalCode));

    const eventCode = await bundleConsumer('export { event } from "./dist/index.mjs";', { minify: true });
    assert.ok(
      !/AbortController|onAny|new Map|Symbol\.for\("embra"\)|loop detected|onDisposeValue/.test(eventCode),
      "Single-channel event() pulled emitter, remit, or unrelated core internals",
    );

    const emitterCode = await bundleConsumer('export { emitter } from "./dist/index.mjs";', { minify: true });
    assert.ok(
      !/AbortController|Symbol\.for\("embra"\)|loop detected|onDisposeValue/.test(emitterCode),
      "Multi-channel emitter() pulled remit or unrelated core internals",
    );

    const eventRemitCode = await bundleConsumer('export { event, remit } from "./dist/index.mjs";', { minify: true });
    assert.ok(
      !/onAny|new Map|Symbol\.for\("embra"\)|loop detected|onDisposeValue/.test(eventRemitCode),
      "event() + remit() pulled multi-channel emitter or unrelated core internals",
    );

    const debugStubCode = await bundleConsumer(
      'import { inspect, formatTree, trackLeaks, spy, record } from "./dist/debug.mjs"; console.log(inspect({}), formatTree({}), trackLeaks().size, trackLeaks(() => 1), spy(), record(() => 1));',
      { minify: true },
    );
    assert.ok(!/globalThis|Symbol\.for|formatEventLine|__dev_scope|debugger/.test(debugStubCode));
  });

  it("preserves runtime behavior of tree-shaken withSetter and core reactive graphs", async () => {
    const lensCode = await bundleConsumer(
      `import { withSetter, isReadable } from "./dist/index.mjs";
      let v = 1;
      const src = { get: () => v, peek: () => v, subscribe: () => () => {} };
      const lens = withSetter(src, (next) => { v = next; });
      lens.update((n) => n + 2);
      globalThis.__ts_lens = [isReadable(lens), lens.value, lens.peek()];`,
      { format: "iife", minify: true },
    );
    assert.ok(!/onDisposeValue|loop detected|globalThis\[|AbortController/.test(lensCode));

    const g = globalThis as { __ts_lens?: unknown; __ts_core?: unknown };
    try {
      new Function(lensCode)();
      assert.deepEqual(g.__ts_lens, [true, 3, 3]);
    } finally {
      delete g.__ts_lens;
    }

    const coreCode = await bundleConsumer(
      `import { writable, computed, watch } from "./dist/index.mjs";
      const count = writable(2);
      const doubled = computed(() => count.value * 2);
      const seen = [];
      const stop = watch(() => { seen.push(doubled.value); }, { sync: true });
      count.set(5);
      stop();
      globalThis.__ts_core = {
        value: doubled.value,
        seen,
        sharedBaseProto: Object.getPrototypeOf(Object.getPrototypeOf(count)) === Object.getPrototypeOf(doubled),
        ownMethods: Object.hasOwn(count, "get") || Object.hasOwn(count, "set") || Object.hasOwn(doubled, "get"),
        computedHasSet: "set" in doubled || "update" in doubled,
      };`,
      { format: "iife", minify: true },
    );
    assert.ok(!/onDisposeValue|\._L|AbortController/.test(coreCode));

    try {
      new Function(coreCode)();
      assert.deepEqual(g.__ts_core, {
        value: 10,
        seen: [4, 10],
        sharedBaseProto: true,
        ownMethods: false,
        computedHasSet: false,
      });
    } finally {
      delete g.__ts_core;
    }

    const writableOnlyCode = await bundleConsumer(
      `import { writable, isReadable, isWritable } from "./dist/index.mjs";
      const w = writable(1);
      globalThis.__ts_writable = [isReadable(w), isWritable(w), w.value];`,
      { format: "iife", minify: true },
    );
    try {
      new Function(writableOnlyCode)();
      assert.deepEqual((g as { __ts_writable?: unknown }).__ts_writable, [true, true, 1]);
    } finally {
      delete (g as { __ts_writable?: unknown }).__ts_writable;
    }
  });
});
