// script/budget — the one budget table: bundle, test-size, module-size and perf budgets are read from script/budget.json
/**
 * Single source of truth for the repository's structural and performance
 * budgets. Every gate reads its numbers from budget.json; no gate keeps a
 * second copy of a threshold, and the docs point at the table instead of
 * restating it.
 *
 * The table is JSON (not a module constant) so both the Node gates and the
 * Python gate can read the same file without a cross-language bridge.
 */
import { repoRoot } from "./build/build-path.mjs";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const table = JSON.parse(
  readFileSync(resolve(repoRoot(import.meta.url), "script", "budget.json"), "utf8"),
);

/** Deep-freeze so a consumer cannot mutate the shared table at runtime. */
const freeze = value => {
  if (value && typeof value === "object") {
    for (const entry of Object.values(value)) freeze(entry);
    Object.freeze(value);
  }
  return value;
};

const BUDGETS = freeze(table);

export { BUDGETS };
