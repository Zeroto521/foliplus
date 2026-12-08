// test/js/guard/shared/source-scan — shared recursive file walk and comment
// stripping for repo-wide guards.
import { readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { collectSources, stripComments } from "#script/check/source-scan.mjs";

export type WalkOptions = {
  /** Directory basenames pruned at every level (node_modules, dist, ...). */
  skip?: ReadonlySet<string>;
  /** When given, only files whose basename ends with one of these pass. */
  extensions?: readonly string[];
};

/** Generated stubs the build writes. They are skipped by registered identity,
 *  never by directory name: `core/layer/runtime` is real production code and
 *  must stay in the walk (a directory called `runtime` is not a build output).
 *  The set is by basename because the stub is the only file with this name. */
const GENERATED_FILES = new Set(["_shared-registry.ts"]);

/** The production TS tree every repo-wide guard walks: `.ts` implementation
 *  files only, minus the registered generated stubs and `.d.ts` declarations
 *  (ambient types, not runtime code). One walk for the guards, so "which files
 *  count" cannot drift per test file. */
export const walkProductionTs = (dir: string): string[] =>
  collectSources(dir, { suffixes: [".ts"] }).filter(
    file => !file.endsWith(".d.ts") && !GENERATED_FILES.has(basename(file)),
  );

/** The one comment stripper: block and line comments become spaces with every
 *  newline kept, so a reported line number still points at real code and a
 *  comment naming an identifier never counts as code. */
export { stripComments };

/** Direct child directory names of dir, sorted. The one answer to "which
 *  control directories exist" for the config guards, so they cannot drift
 *  on stat/isDirectory/sort. */
export const childDirectoryNames = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
    .sort();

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
