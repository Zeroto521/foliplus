import { SLOW_TEST_INCLUDES } from "./script/check/slow-test-list.mjs";
import base from "./vitest.config.mjs";
import { configDefaults, defineConfig } from "vitest/config";

const slowInclude = SLOW_TEST_INCLUDES.map(p =>
  p.endsWith("/") ? p + "**/*.test.ts" : p,
);

// Same runtime and coverage surface as the default config — only the test
// entry point and timeout ceiling differ. Coverage.include still names every
// production module, so splitting execution never narrows the coverage口径.
export default defineConfig({
  ...base,
  test: {
    ...base.test,
    name: "slow",
    testTimeout: 10_000,
    include: slowInclude,
    exclude: [...configDefaults.exclude],
    reporters: [
      "default",
      ["junit", { outputFile: "test-js-slow.junit.xml", className: "{filepath}" }],
    ],
  },
});
