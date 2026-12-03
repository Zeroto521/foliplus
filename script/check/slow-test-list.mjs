// script/check/slow-test-list — single source of truth for vitest slow/perf project patterns.
// The default suite must stay fast and healthy; files measured as wall-clock
// benchmarks or subprocess-heavy guards live in the separate "slow" project.

/** Exact files or directory prefixes whose tests run only in the slow project. */
const SLOW_TEST_INCLUDES = [
  "test/js/perf/",
  "test/js/platform/frameBatch.bench.test.ts",
  "test/js/control/LayerControl/label/labelReplay-perf.test.ts",
  "test/js/script/build/bundle-size-check.test.ts",
  "test/js/guard/aggregate-funnel-writes.test.ts",
  "test/js/script/build/build.test.ts",
  "test/js/script/build/source-hash.test.ts",
  "test/js/script/check/merge-fidelity.test.ts",
  "test/js/guard/fold-arrow.test.ts",
  "test/js/guard/state-class-vocabulary.test.ts",
  "test/js/guard/vocabulary.test.ts",
  "test/js/script/check/browser-probe.test.ts",
  "test/js/script/check/dropdown-overlay-guard.test.ts",
  "test/js/script/check/form-class-literal.test.ts",
  "test/js/script/check/value-kind-literal.test.ts",
  "test/js/control/LayerControl/ui/listPanel/list.sync.test.ts",
  "test/js/control/LayerControl/declared/parse.import.test.ts",
  "test/js/control/LayerControl/controller.order.test.ts",
  "test/js/control/LayerControl/ui/listPanel/drag.order.test.ts",
  "test/js/control/LayerControl/ui/listPanel/rowModel.cost.test.ts",
  "test/js/control/LayerControl/ui/style/styleBag.test.ts",
];

/** True when a repo-relative test path belongs to the slow project. */
const isSlowTest = relPath =>
  SLOW_TEST_INCLUDES.some(pattern =>
    pattern.endsWith("/") ? relPath.startsWith(pattern) : relPath === pattern,
  );

export { SLOW_TEST_INCLUDES, isSlowTest };
