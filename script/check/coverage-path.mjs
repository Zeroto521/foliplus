// script/check/coverage-path — the one default for each coverage report path family, so project-coverage and patch-coverage cannot drift
/** JS coverage reports, repo-relative: the istanbul JSON first, the lcov
 *  second. Both are written by `npx vitest run --coverage`. */
const DEFAULT_JS_REPORT_FILES = ["coverage/coverage-final.json", "coverage/lcov.info"];

/** Python coverage report (Cobertura XML), repo-relative, written by pytest. */
const DEFAULT_PY_REPORT = "coverage.xml";

export { DEFAULT_JS_REPORT_FILES, DEFAULT_PY_REPORT };
