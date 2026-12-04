// test/js/guard/shared/source-scan — shared recursive file walk for repo-wide guards.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { collectSources } from "#script/check/source-scan.mjs";

export type WalkOptions = {
  /** Directory basenames pruned at every level (node_modules, dist, ...). */
  skip?: ReadonlySet<string>;
  /** When given, only files whose basename ends with one of these pass. */
  extensions?: readonly string[];
};

/** The production TS tree every repo-wide guard walks: `.ts` only, with the
 *  generated `runtime/` and `type/` barrels skipped. One walk for the guards,
 *  so "which files count" cannot drift per test file. */
export const walkProductionTs = (dir: string): string[] =>
  collectSources(dir, {
    suffixes: [".ts"],
    skipDirs: new Set(["runtime", "type"]),
  });

/** Every regular file below dir, depth-first, in readdir order. */
export function* walkFiles(dir: string, options: WalkOptions = {}): Generator<string> {
  const extensions = options.extensions;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (options.skip?.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      yield* walkFiles(full, options);
    } else if (!extensions || extensions.some(ext => entry.name.endsWith(ext))) {
      yield full;
    }
  }
}
