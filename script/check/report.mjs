// script/check/report — one guard verdict: detail lines, a count summary and the exit code
/**
 * The shared verdict for a guard that reports a list of violations.
 *
 * Policy (why this is one place):
 *   - each violation is one detail line, formatted by the caller;
 *   - a non-empty result prints exactly one `<name>: N violation(s)` line on
 *     stderr, so the count cannot hide among the details in a CI log;
 *   - the returned code is 0 only for an empty result, so `main` returns the
 *     reporter's verdict instead of re-deriving `hits.length ? 1 : 0`.
 *
 * A guard with a richer report (sections, tables, machine-readable modes)
 * keeps its own formatting; it can still use `report` for the final verdict.
 */

/**
 * Print a guard's findings and return its exit code.
 * @param {string} name guard name used in the summary line
 * @param {unknown[]} violations the findings
 * @param {{format?: (violation: any) => string, write?: (line: string) => void}} [options]
 *   `format` renders one finding (default `String`); `write` prints a detail
 *   line (default `console.log`; pass `console.error` to keep details on
 *   stderr).
 * @returns {number} 0 when there are no violations, else 1
 */
const report = (
  name,
  violations,
  { format = violation => String(violation), write = console.log } = {},
) => {
  for (const violation of violations) write(format(violation));
  if (violations.length === 0) return 0;
  console.error(`${name}: ${violations.length} violation(s)`);
  return 1;
};

export { report };
