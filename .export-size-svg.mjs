import { pruneBranchesPlugin } from "@embra/esbuild-plugin-prune-branches";
import { defineConfig } from "export-size-svg";

import mangleCache from "./mangle-cache.json" with { type: "json" };

export default defineConfig({
  title: "embra",
  out: "./docs/assets",
  esbuildOptions: {
    sourcesContent: false,
    define: {
      __DEV__: "false",
    },
    mangleProps: /[^_]_$/,
    mangleQuoted: true,
    mangleCache,
    plugins: [pruneBranchesPlugin({ __DEV__: false })],
  },
  svg: {
    cardWidth: 420,
    theme: {
      titleColor: "#fb4c1bf7",
      progressColor: "#fb4a1b",
      progressTrackColor: "#fb4c1b37",
    },
  },
  exports: [
    {
      title: "import { ... } from 'embra'",
      exports: [
        {
          title: "{ writable, computed, derived, watch } (core signals)",
          code: "export { writable, computed, derived, watch } from './src'",
        },
        {
          title: "{ scope } (default scope)",
          code: "export { scope } from './src'",
        },
        {
          title: "{ reactiveList, reactiveMap, reactiveSet } (collections)",
          code: "export { reactiveList, reactiveMap, reactiveSet } from './src/reactivity/collections'",
          externals: ["../node", "../constants", "../reactivity", "../runtime"],
        },
        {
          title: "{ scope, scopeSet, scopeMap, scopeOne, ... } (lifecycle)",
          code: "export { scope, scopeSet, scopeMap, scopeOne, AbstractScope, detach, detachable, toDetachable, DETACHED_DISPOSER, timeout, interval, dispose, isDisposable } from './src'",
        },
        {
          title: "{ event } (single-channel event)",
          code: "export { event } from './src'",
        },
        {
          title: "{ event, emitter, remit } (events)",
          code: "export { event, emitter, remit } from './src'",
        },
        {
          title: "{ batch, flush, untrack, withSetter, until, ... } (utils)",
          code: "export { batch, flush, untrack, withSetter, until, isReadable, isWritable, arrayShallowEqual } from './src'",
          externals: ["./reactivity/node", "./reactivity/constants", "./reactivity/runtime"],
        },
      ],
    },
    {
      title: "import { ... } from 'embra/dom'",
      exports: [
        {
          title: "{ view, viewScope, mount, isView } (views)",
          code: "export { view, viewScope, mount, isView } from './src/dom'",
          externals: ["embra"],
        },
        {
          title: "{ when, match, each } (control flow)",
          code: "export { when, match, each } from './src/dom'",
          externals: ["embra", "./view", "./shared"],
        },
        {
          title: "{ bindText, bindProp, bindAttr, ... } (bindings)",
          code: "export { bindText, bindProp, bindAttr, bindStyle, bindClassToggle, bindValue, bindChecked } from './src/dom'",
          externals: ["embra"],
        },
        {
          title: "{ listen, trackFocus, trackSize, ... } (events)",
          code: "export { listen, trackFocus, trackSize, trackPointerDrag, trackDragOver } from './src/dom'",
          externals: ["embra"],
        },
        {
          title: "{ el, svg } (static elements)",
          code: "export { el, svg } from './src/dom'",
          externals: ["embra"],
        },
        {
          title: "{ cls }",
          code: "export { cls } from './src/dom'",
          externals: ["embra"],
        },
      ],
    },
    {
      title: "import { ... } from 'embra/react'",
      exports: [
        {
          title: "React Hooks & <Reactive>",
          code: "export * from './src/react'",
          externals: ["embra", "react"],
        },
      ],
    },
  ],
});
