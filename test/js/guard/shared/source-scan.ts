// test/js/guard/shared/source-scan — shared recursive file walk and comment
// stripping for repo-wide guards.
import { readFileSync, readdirSync } from "node:fs";
import { basename, join, relative } from "node:path";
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

/** Read sources by (root, directory). The production tree does not change
 *  during a guard run, so a second walk would only re-read the same bytes;
 *  the cache is per worker process and guard-sized. */
const SOURCES = new Map<string, ReadonlyMap<string, string>>();

/** Every production TS source under one repo-relative directory, keyed
 *  repo-relative with forward slashes. The one read for every guard: a guard
 *  that walked the tree twice could otherwise disagree with itself mid-run. */
export const sourcesUnder = (
  root: string,
  dir: string,
): ReadonlyMap<string, string> => {
  const key = `${root}\u0000${dir}`;
  const cached = SOURCES.get(key);
  if (cached) return cached;
  const sources = new Map<string, string>();
  for (const absolute of walkProductionTs(join(root, dir))) {
    sources.set(
      relative(root, absolute).replace(/\\/g, "/"),
      readFileSync(absolute, "utf8"),
    );
  }
  SOURCES.set(key, sources);
  return sources;
};

/** The production JS tree every repo-wide guard reads, read once per run. */
export const productionSources = (root: string): ReadonlyMap<string, string> =>
  sourcesUnder(root, "foliplus/js");

/** The same scan keyed relative to `foliplus/js`, for guards whose allowlists
 *  are written in module paths (`core/layer/...`). One projection, no second
 *  walk. */
export const jsRelativeSources = (root: string): ReadonlyMap<string, string> =>
  new Map(
    [...productionSources(root)].map(([file, source]) => [
      file.replace(/^foliplus\/js\//, ""),
      source,
    ]),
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

/** The balanced `{...}` object literal starting at or after `index`.
 *
 *  Quote-aware (`"`, `'`, `` ` ``) with backslash escapes, so a brace inside a
 *  string never shifts the depth. Returns null when no opening brace follows or
 *  the literal never closes: a caller must treat null as "could not parse",
 *  never as an empty literal. Shared instead of a sixth private copy of the
 *  same balancing loop. */
export const objectLiteralAt = (code: string, index: number): string | null => {
  const start = code.indexOf("{", index);
  if (start < 0) return null;
  let depth = 0;
  let quote: string | null = null;
  for (let i = start; i < code.length; i += 1) {
    const ch = code[i];
    if (quote !== null) {
      if (ch === "\\") i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
    } else if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return code.slice(start, i + 1);
    }
  }
  return null;
};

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
