import { testPathAliases } from "./script/build/build-path.mjs";
import { SLOW_TEST_INCLUDES } from "./script/check/slow-test-list.mjs";
import { resolve } from "path";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // Single source: script/build/build-path.mjs (shared with esbuild alias).
    alias: {
      ...testPathAliases(resolve(".")),
      // Test-local alias so deep test files reach the shared path helper
      // (test/js/paths.ts) without a parent-dir chain.
      "#test": resolve(".", "test/js"),
    },
  },
  test: {
    name: "default",
    // Ceiling for the default suite. Wall-clock benchmarks, subprocess-heavy
    // guards and tree-scan tests run under vitest.slow.config.mjs instead; the
    // 5 s experiment timed out 15 ordinary tests on this host, so 10 s stays.
    testTimeout: 10_000,
    environment: "jsdom",
    globals: true,
    include: ["test/js/**/*.test.ts"],
    exclude: [...configDefaults.exclude, ...SLOW_TEST_INCLUDES],
    setupFiles: ["test/js/setup.ts"],
    // JUnit XML output for Codecov Test Analytics.
    reporters: [
      "default",
      ["junit", { outputFile: "test-js.junit.xml", className: "{filepath}" }],
    ],
    coverage: {
      provider: "v8",
      include: ["foliplus/js/**/*.ts", "script/**/*.mjs"],
      exclude: [
        // Build orchestrator — spawns python/git/esbuild subprocesses and needs
        // the full build pipeline; not unit-testable in isolation.
        "script/build/build.mjs",
        // Locale key scanner — CLI validated by the Python locale test suite,
        // not unit-tested.
        "script/check/scan-locale-key.mjs",
        "foliplus/js/runtime/**",
        // Entry modules — require full Leaflet runtime (L.Control, addTo).
        // Glob so a newly scaffolded control is excluded without editing this list.
        "foliplus/js/control/*/index.ts",
        // MeasureControl mode subclasses — need L.polyline/L.polygon/L.circle.
        // Glob so a newly added mode is excluded without editing this list.
        // `*.ts` matches mode/ directly but NOT mode/<sub>/*.ts; no subdirectory
        // exists today (verified: base/circle/distance/index/marker/polygon).
        // If a mode ever moves under a subdirectory, widen to mode/**/*.ts here.
        "foliplus/js/control/MeasureControl/mode/*.ts",
      ],
      reporter: ["text", "lcov"],
      reportsDirectory: "coverage",
    },
  },
  define: {
    // Jinja IIFE free variables — each test can override as needed.
    // Use a minimal object so module-level code (createTranslator) doesn't crash.
    // Tests that need specific CONF properties should mock the module at import.
    CONF: "{}",
    map: "{}",
  },
});
