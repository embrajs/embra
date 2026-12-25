import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "embra/debug": fileURLToPath(new URL("./src/debug/index.ts", import.meta.url)),
      "embra/dom": fileURLToPath(new URL("./src/dom/index.ts", import.meta.url)),
      "embra/react": fileURLToPath(new URL("./src/react/index.ts", import.meta.url)),
      embra: fileURLToPath(new URL("./src/index.ts", import.meta.url)),
    },
  },
  test: {
    exclude: [...configDefaults.exclude, "test/artifacts/**"],
    coverage: {
      include: ["src/**"],
      reporter: ["html", "text", "json-summary"],
      thresholds: {
        branches: 100,
        functions: 100,
        lines: 100,
        statements: 100,
      },
    },
    execArgv: ["--expose-gc"],
    setupFiles: ["./test/setup.ts"],
  },
});
