// test/js/guard/kit/source-scan — shared recursive file walk and comment
// stripping for repo-wide guards.
import { sourceFile } from "./ast.js";
import { readFileSync, readdirSync } from "node:fs";
import { basename, join, relative } from "node:path";
import ts from "typescript";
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

/** One shared primitive a guard tree may consume, and where its single
 *  definition lives. `shape` is the identifier a guard would otherwise
 *  declare locally; `owner` is the module that is allowed to declare it. */
export type SharedShape = {
  readonly shape: string;
  readonly owner: string;
};

/** Every primitive the guard tree shares. The meta-guard derives, per file,
 *  which of these it declares or imports, and compares the result to the
 *  exception table: a file that declares one of these shapes without being
 *  its owner and without a reviewed reason is a second answer, which is the
 *  drift this list exists to stop. Adding a primitive here is the whole
 *  registration cost, and the owner is checked to actually declare it. */
export const SHARED_SHAPES: readonly SharedShape[] = [
  { shape: "productionSources", owner: "test/js/guard/kit/source-scan.ts" },
  { shape: "readSources", owner: "test/js/guard/kit/source-scan.ts" },
  { shape: "walkProductionTs", owner: "test/js/guard/kit/source-scan.ts" },
  { shape: "sourcesUnder", owner: "test/js/guard/kit/source-scan.ts" },
  { shape: "readTree", owner: "test/js/guard/kit/source-scan.ts" },
  { shape: "stripComments", owner: "test/js/guard/kit/source-scan.ts" },
  { shape: "codeOnly", owner: "test/js/guard/kit/vocabulary-scan.ts" },
  { shape: "codeOnlyLiterals", owner: "test/js/guard/kit/vocabulary-scan.ts" },
  { shape: "enclosing", owner: "test/js/guard/kit/ast.ts" },
  { shape: "sourceFile", owner: "test/js/guard/kit/ast.ts" },
];

/** Where a file may legitimately declare a shared shape itself.
 *
 *  `reason` is required and must say why the shared answer does not fit. The
 *  entry is asserted against the real source: the file must still declare the
 *  shape (a stale entry is red), and when `delegatesTo` is set it must still
 *  call that shared primitive, so an exception can never outlive the code it
 *  excuses. */
export type ShapeException = {
  readonly shape: string;
  readonly file: string;
  readonly reason: string;
  readonly delegatesTo?: string;
};

/** Declarations that are reviewed and keep their local spelling. Every entry
 *  must still be a declaration (stale entries are red) and must carry a
 *  reason, so an exception is a decision on record, not a permanent pass. */
export const SHAPE_EXCEPTIONS: readonly ShapeException[] = [
  {
    shape: "readSources",
    file: "test/js/guard/layer-view-facade.test.ts",
    reason:
      "two-line Object.fromEntries projection of sourcesUnder; the map is the projection, not a second reader",
    delegatesTo: "sourcesUnder",
  },
  {
    shape: "readTree",
    file: "test/js/guard/asbuilt-claims.test.ts",
    reason:
      "walkProductionTs plus CRLF normalization and js-relative keys; the key shape is what this guard asserts",
    delegatesTo: "walkProductionTs",
  },
  {
    shape: "productionSources",
    file: "test/js/guard/order-vocabulary.test.ts",
    reason:
      "kept at main's content: changing its raw-count reader needs a reviewed merge-fidelity allowlist entry, owned by the script/check domain",
  },
  {
    shape: "stripComments",
    file: "test/js/guard/order-vocabulary.test.ts",
    reason:
      "kept at main's content: same merge-fidelity allowlist entry as its productionSources reader; the script/check domain owns the migration",
  },
  {
    shape: "stripComments",
    file: "test/js/guard/order-source.test.ts",
    reason:
      "hand-written comment-only scanner; retained because its pins were computed against this scanner and the shared stripComments is a re-export of the script/check implementation",
  },
  {
    shape: "productionSources",
    file: "test/js/script/check/event-name.test.ts",
    reason:
      "known-unmigrated copy in the script/check domain: that owner moves it to sourcesUnder, this tree cannot edit its file",
  },
  {
    shape: "productionSources",
    file: "test/js/script/import-boundary.test.ts",
    reason:
      "known-unmigrated copy in the script/check domain: that owner moves it to sourcesUnder, this tree cannot edit its file",
  },
  {
    shape: "sourceFile",
    file: "test/js/script/import-boundary.test.ts",
    reason:
      "known-unmigrated parser in the script/check domain: that owner moves it to kit/ast sourceFile, this tree cannot edit its file",
  },
];

/** A local declaration of a shared shape, with its 1-based line. */
export type ShapeDeclaration = {
  readonly file: string;
  readonly shape: string;
  readonly line: number;
};

/** Module-level `const|let|var NAME =` or `function NAME(`. Matches only a
 *  declaration, so a call (`productionSources(root)`), a property read or a
 *  mention inside a comment does not count as a second answer. */
const declaresShape = (shape: string, src: string): number[] => {
  const escaped = shape.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(
    `^\\s*(?:export\\s+)?(?:const|let|var)\\s+${escaped}\\s*(?::[^=]+)?=|^\\s*(?:export\\s+)?(?:async\\s+)?function\\s+${escaped}\\s*\\(`,
    "gm",
  );
  return [...src.matchAll(re)].map(m => src.slice(0, m.index).split("\n").length);
};

/** Every shared shape declared anywhere in the given sources, sorted by file
 *  then line. The derived half of the meta-guard: it does not trust a list. */
export const shapeDeclarations = (
  sources: Readonly<Record<string, string>>,
): ShapeDeclaration[] => {
  const out: ShapeDeclaration[] = [];
  for (const [file, src] of Object.entries(sources)) {
    for (const { shape } of SHARED_SHAPES) {
      for (const line of declaresShape(shape, src)) out.push({ file, shape, line });
    }
  }
  return out.sort((a, b) =>
    a.file === b.file
      ? a.line - b.line || a.shape.localeCompare(b.shape)
      : a.file.localeCompare(b.file),
  );
};

/** Shapes a file declares that neither it owns nor an exception excuses.
 *  One message per (file, shape) so a RED run names the file to fix. */
export const unownedShapeDeclarations = (
  sources: Readonly<Record<string, string>>,
  exceptions: readonly ShapeException[] = SHAPE_EXCEPTIONS,
): string[] => {
  const owners = new Map(SHARED_SHAPES.map(entry => [entry.shape, entry.owner]));
  const excused = new Set(exceptions.map(e => `${e.file}\u0000${e.shape}`));
  const out: string[] = [];
  for (const { file, shape, line } of shapeDeclarations(sources)) {
    if (owners.get(shape) === file) continue;
    if (excused.has(`${file}\u0000${shape}`)) continue;
    out.push(
      `${file}:${line} declares ${shape}; import the shared one or register a reviewed exception`,
    );
  }
  return out;
};

/** Exception entries that no longer match a real declaration: a file that
 *  stopped declaring its shape, or one that was renamed/deleted. */
export const staleShapeExceptions = (
  sources: Readonly<Record<string, string>>,
  exceptions: readonly ShapeException[] = SHAPE_EXCEPTIONS,
): string[] => {
  const declared = new Set(
    shapeDeclarations(sources).map(d => `${d.file}\u0000${d.shape}`),
  );
  return exceptions
    .filter(e => !declared.has(`${e.file}\u0000${e.shape}`))
    .map(e => `${e.file} declares no ${e.shape}: exception is stale, delete it`);
};

/** Exceptions whose reason is empty or whose delegated primitive is gone. */
export const malformedShapeExceptions = (
  sources: Readonly<Record<string, string>>,
  exceptions: readonly ShapeException[] = SHAPE_EXCEPTIONS,
): string[] => {
  const out: string[] = [];
  for (const e of exceptions) {
    if (e.reason.trim().length === 0) out.push(`${e.file}: ${e.shape} has no reason`);
    if (e.delegatesTo !== undefined) {
      const src = sources[e.file] ?? "";
      if (!new RegExp(`\\b${e.delegatesTo}\\s*\\(`).test(src)) {
        out.push(
          `${e.file}: exception says it delegates to ${e.delegatesTo}, which it no longer calls`,
        );
      }
    }
  }
  return out;
};

/** Where a private `ts.createSourceFile` is registered debt. Each entry is a
 *  file another domain owns, so this tree cannot edit it; the entry is a
 *  decision on record, and a file that stops constructing its own parser makes
 *  the entry stale (red). */
export type ParserException = {
  readonly file: string;
  readonly reason: string;
};

export const PARSER_EXCEPTIONS: readonly ParserException[] = [
  {
    file: "test/js/script/import-boundary.test.ts",
    reason:
      "script/check domain owns this file; it migrates its local valueImportsOf parser to kit/ast sourceFile",
  },
];

/** Call sites of `ts.createSourceFile` outside the one parser module. The
 *  guard tree has exactly one SourceFile constructor; a second call site is a
 *  private parser with its own options, which is how the copies drifted.
 *
 *  Detected from the AST, so a guard that only *mentions* the API in a comment
 *  or in a fixture string is documentation, not a call. `self` is this
 *  meta-guard: its RED fixtures are strings that must contain the banned
 *  text, and the fixtures are what prove this check has teeth. */
export const bareParserCallSites = (
  sources: Readonly<Record<string, string>>,
  owner = "test/js/guard/kit/ast.ts",
  self = "test/js/guard/kit/source-scan.test.ts",
  exceptions: readonly ParserException[] = PARSER_EXCEPTIONS,
): string[] => {
  const excused = new Set(exceptions.map(e => e.file));
  const out: string[] = [];
  for (const [file, src] of Object.entries(sources)) {
    if (file === owner || file === self || excused.has(file)) continue;
    // Cheap pre-filter: most files never mention the constructor, and parsing
    // every test file would dominate the guard's runtime.
    if (!src.includes("createSourceFile")) continue;
    const sf = sourceFile(file, src);
    const visit = (node: ts.Node): void => {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        ts.isIdentifier(node.expression.expression) &&
        node.expression.expression.text === "ts" &&
        node.expression.name.text === "createSourceFile"
      ) {
        const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
        out.push(
          `${file}:${line} constructs its own ts.SourceFile; import sourceFile from kit/ast`,
        );
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return out;
};

/** Parser exceptions that no longer construct a parser, plus empty reasons:
 *  an exception is a decision on record, not a permanent pass. */
export const parserExceptionProblems = (
  sources: Readonly<Record<string, string>>,
  exceptions: readonly ParserException[] = PARSER_EXCEPTIONS,
): string[] => {
  const out: string[] = [];
  for (const e of exceptions) {
    if (e.reason.trim().length === 0) out.push(`${e.file}: no reason`);
    const src = sources[e.file] ?? "";
    if (!/\bts\.createSourceFile\s*\(/.test(src)) {
      out.push(
        `${e.file} no longer constructs a parser: exception is stale, delete it`,
      );
    }
  }
  return out;
};

/** A regex literal that matches a whole multi-line block comment, which is the
 *  shape a comment stripper must use. JSDoc delimiter trims (`^\/\*\*`,
 *  `\*\/$`) do not match this: they are anchored to one end and are not a
 *  source-wide strip. `text` is the literal's own text, so a `/` is written
 *  `\/` and a `*` is `\*`; the multi-line span is the `[\s\S]` class. */
const isMultilineComment = (text: string): boolean =>
  text.includes("\\/\\*") && text.includes("[\\s\\S]") && text.includes("\\*\\/");

/** A comment stripper that DELETES text instead of blanking it.
 *
 *  `src.replace(/\/\*[\s\S]*?\*\//g, "")` drops the comment including its
 *  newlines, so every later line number shifts and a guard's pinned
 *  `file:line` points at the wrong source. The shared strippers replace each
 *  character with a space and keep newlines, which is the only shape that
 *  preserves a report's coordinates. */
export const deleteStyleStrippers = (
  sources: Readonly<Record<string, string>>,
): string[] => {
  const out: string[] = [];
  for (const [file, src] of Object.entries(sources)) {
    // Cheap pre-filter: a stripper must call .replace, and parsing every test
    // file would dominate the guard's runtime.
    if (!src.includes(".replace(")) continue;
    const sf = sourceFile(file, src);
    const visit = (node: ts.Node): void => {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "replace" &&
        node.arguments.length >= 2
      ) {
        const [pattern, replacement] = node.arguments;
        if (
          ts.isRegularExpressionLiteral(pattern) &&
          isMultilineComment(pattern.text)
        ) {
          const deletes =
            (ts.isStringLiteral(replacement) && replacement.text === "") ||
            (ts.isArrowFunction(replacement) &&
              /\*\//.test(replacement.body.getText(sf)));
          // A receiver that is itself the matched comment text (`m.replace`)
          // is editing one comment, not the whole source: it cannot shift a
          // line number because the text it edits is already gone.
          const onMatch = ts.isIdentifier(node.expression.expression)
            ? node.expression.expression.text === "m"
            : false;
          if (deletes && !onMatch) {
            const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
            out.push(
              `${file}:${line} deletes a comment instead of blanking it; blanking keeps file:line, deleting shifts every later line`,
            );
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return out;
};

/** Where a delete-style stripper is correct: a non-JS language with its own
 *  comment syntax, or a string that is not a source buffer. */
export type StripperException = {
  readonly file: string;
  readonly reason: string;
};

/** Registered delete-style strippers. An entry must still be a delete-style
 *  hit (stale entries are red), so an exception can never quietly outlive the
 *  code it excuses. */
export const STRIPPER_EXCEPTIONS: readonly StripperException[] = [
  {
    file: "test/js/guard/menu-state-css.test.ts",
    reason:
      "CSS has no // comments and no line numbers in its reports; the shared JS stripper would treat `url(http://...)` as a comment",
  },
  {
    file: "test/js/guard/rail-css-channel.test.ts",
    reason:
      "CSS-only: design notes may quote a retired selector, and CSS has no line comments so a blanking JS pass would corrupt `url(http://...)`",
  },
  {
    file: "test/js/guard/single-source-primitives.test.ts",
    reason:
      "operates on joined CSS declaration bodies, not a source buffer; no line is reported from the stripped text",
  },
  {
    file: "test/js/guard/drag-row-source.test.ts",
    reason:
      "known drift, migration scheduled with the stripper batch: this deletes block comments so its pinned file:line can shift; swap to the shared stripComments",
  },
  {
    file: "test/js/guard/filter-condition-ownership.test.ts",
    reason:
      "known drift, migration scheduled with the stripper batch: this deletes block comments so its pinned file:line can shift; swap to the shared codeOnlyLiterals",
  },
  {
    file: "test/js/guard/revision-funnel.test.ts",
    reason:
      "known drift, migration scheduled with the stripper batch: this deletes block comments so its pinned file:line can shift; swap to the shared codeOnlyLiterals",
  },
  {
    file: "test/js/guard/vocabulary.test.ts",
    reason:
      "known drift, migration scheduled with the stripper batch: its local codeLines deletes comments before counting identifiers; swap to the shared stripComments",
  },
  {
    file: "test/js/script/import-boundary.test.ts",
    reason:
      "known-unmigrated copy in the script/check domain: that owner moves it to the shared stripComments; this tree cannot edit its file",
  },
];

/** Delete-style hits that no exception covers, plus exceptions that no longer
 *  hit. Both halves are reported, so an exception is a decision on record. */
export const deleteStyleStripperProblems = (
  sources: Readonly<Record<string, string>>,
  exceptions: readonly StripperException[] = STRIPPER_EXCEPTIONS,
): string[] => {
  const hits = deleteStyleStrippers(sources);
  const excused = new Set(exceptions.map(e => e.file));
  const out = hits.filter(hit => !excused.has(hit.split(":")[0]));
  const hitFiles = new Set(hits.map(hit => hit.split(":")[0]));
  for (const e of exceptions) {
    if (e.reason.trim().length === 0) out.push(`${e.file}: no reason`);
    if (!hitFiles.has(e.file)) {
      out.push(`${e.file} no longer deletes a comment: exception is stale, delete it`);
    }
  }
  return out;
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
