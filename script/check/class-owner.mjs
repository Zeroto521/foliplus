#!/usr/bin/env node
// script/check/class-owner — one owner per foliplus-* class token, and consumers import it instead of spelling it
/**
 * Guard: every `foliplus-*` class token has one owner, and consumers read it
 * from the owner module rather than spelling the literal.
 *
 * Two shapes of drift this catches that `duplicate-class-def` (which only
 * scans owner declarations) and `core-class-literal` (which only scans core)
 * do not:
 *
 *   1. A second owner module declares the same token.
 *   2. A non-owner module in ui / control / platform spells the token as a
 *      bare literal instead of importing it from the owner. core is guarded
 *      by core-class-literal and skipped here; pass --include-core to fold
 *      it in when auditing.
 *
 *   3. A token with NO declared owner that is still written bare. The
 *      owner system only polices owned tokens; a no-owner literal is
 *      duplicate-class-def's candidate, but spelling it bare means no
 *      single source exists yet. The baseline allowlist
 *      (test/js/script/check/class-owner.baseline.json) records the
 *      legitimate exceptions: a permanent non-class token (asset name,
 *      id prefix) marked "permanent": true, or a real class whose owner
 *      move is deferred, marked "status": "deferred". A new no-owner
 *      bare write not in the baseline is a drift; a baseline token that
 *      later gains an owner is stale and the entry must be deleted.
 *
 * Owner files are the shared vocabulary modules in the class-token bucket
 * (`foliplus/js/ui/className/{button,checkbox,dropdown,form,glyph,label,panel,scale,schemePicker,slider}.ts`,
 * one exported `*_CLASS` object each) and the per-component `const.ts`
 * files (one `CLASSES` object each). The bucket list is explicit on
 * purpose: a new vocabulary module joins it by name when it lands, instead
 * of the whole directory becoming an owner by pattern.
 *
 * Composite values inside an owner file ("a foliplus-x foliplus-y") are
 * legitimate owner declarations of both tokens. Composite literals elsewhere
 * still trip the consumer scan if a token in them is not imported from its
 * owner.
 *
 * Tokens outside the `foliplus-` namespace (`is-dragging`, `leaflet-*`, ...)
 * are not part of this owner system and are skipped.
 *
 * Usage: `node script/check/class-owner.mjs [--check] [--root <dir>]
 *   [--include-core]`. Without --check the script prints an inventory and
 * always exits 0. With --check it exits 1 on any duplicate owner or any
 * non-owner bare literal.
 */
import { isEntry } from "../args.mjs";
import { repoRoot } from "../build/build-path.mjs";
import { collectSources, stripComments } from "./source-scan.mjs";
import fs from "node:fs";
import path from "node:path";

/** Production source root, relative to the repo root. */
const JS_ROOT_REL = path.join("foliplus", "js");

/** Python source root, relative to the repo root. The Python surface is a
 *  separate world from the TS import graph: a token spelled in a Python
 *  string (Jinja template, config, asset path) can drift from its owner
 *  module without the JS scan noticing, so it is policed too. */
const PY_ROOT_REL = path.join("foliplus");

/** Directories excluded from the consumer scan. Tests, browser probes, CSS,
 *  docs, locale files and internal notes are readers of the class names (or
 *  not code at all), not consumers via the TS import graph. */
const EXCLUDED_DIR_PARTS = [
  path.join("foliplus", "locale"),
  "test",
  "doc",
  "script",
  ".foliplus",
];

/** Python directories excluded from the consumer scan. `foliplus/locale` is
 *  data (locale tables), not control code that could spell a class name. */
const PY_EXCLUDED_DIR_PARTS = ["locale"];

/** File suffixes the Python consumer scan reads. */
const PY_SCAN_SUFFIXES = [".py"];

/** A token must start with the foliplus namespace to be in the owner system.
 *  `is-dragging`, `leaflet-control`, ... are not ours to own. */
const TOKEN_PREFIX = "foliplus-";

/** Right-boundary for a token: not followed by another name character, so a
 *  longer class sharing the prefix never absorbs the match. */
const TOKEN_SUFFIX = "(?![A-Za-z0-9_-])";

/** Left-boundary: not preceded by another name character. Keeps
 *  `data-foliplus-*` and `--foliplus-*` out of the hit list. */
const TOKEN_PREFIX_GUARD = "(?<![A-Za-z0-9_-])";

/** All production TS files under JS_ROOT. */
/** Strip Python docstrings (triple-quoted) + line comments so a mention in
 *  prose does not count as a hit. A class name documented in a docstring is
 *  not a spelling of the token in control code. */
const stripPyCommentsAndDocstrings = src =>
  src
    .replace(/"""[\s\S]*?"""/g, "")
    .replace(/'''[\s\S]*?'''/g, "")
    .replace(/#[^\r\n]*/g, "");

/** All Python source files under the Python root. */
const pyFiles = root => walkPy(path.join(root, PY_ROOT_REL));

/** Walk a directory for Python files, skipping excluded dirs. */
const walkPy = (dir, acc = []) =>
  collectSources(dir, {
    suffixes: PY_SCAN_SUFFIXES,
    skipDirs: new Set(PY_EXCLUDED_DIR_PARTS),
    out: acc,
  });

const prodFiles = root => collectSources(path.join(root, JS_ROOT_REL));

/** Alias kept for the test surface: the shared `collectSources` is the walk. */
const walk = dir => collectSources(dir);

/** Split a string-literal body into individual `foliplus-...` tokens. A
 *  composite value ("a foliplus-x foliplus-y") yields both tokens; a
 *  non-foliplus token ("is-dragging") yields none. */
const tokensIn = literal => {
  const re = new RegExp(
    `${TOKEN_PREFIX_GUARD + TOKEN_PREFIX}[a-z0-9]+(?:-[a-z0-9]+)*${TOKEN_SUFFIX}`,
    "g",
  );
  return literal.match(re) ?? [];
};

/** The class-token bucket: the `ui/className/` vocabulary modules, named
 *  explicitly so any future file there is an owner only once it is added
 *  here (with its `*_CLASS` export and guard coverage), never by mere
 *  directory membership. */
const CLASS_TOKEN_OWNER_FILES = new Set([
  "foliplus/js/ui/className/button.ts",
  "foliplus/js/ui/className/checkbox.ts",
  "foliplus/js/ui/className/dropdown.ts",
  "foliplus/js/ui/className/form.ts",
  "foliplus/js/ui/className/glyph.ts",
  "foliplus/js/ui/className/label.ts",
  "foliplus/js/ui/className/panel.ts",
  "foliplus/js/ui/className/scale.ts",
  "foliplus/js/ui/className/schemePicker.ts",
  "foliplus/js/ui/className/slider.ts",
]);

/** Is this file one of the owner modules? Owner modules are the explicit
 *  class-token bucket above, the remaining `*ClassName.ts` vocabulary
 *  modules outside the bucket (platform/core — their directories do not
 *  carry the className fact, so the suffix stays meaningful there), and
 *  the per-component `const.ts` files. */
const isOwnerFile = rel =>
  CLASS_TOKEN_OWNER_FILES.has(rel.split(path.sep).join("/")) ||
  rel.endsWith("ClassName.ts") ||
  path.basename(rel) === "const.ts";

/** Walk an owner file, collecting { token, owner, line } for every string
 *  literal that names a foliplus-* token. The vocabulary shape is flat (one
 *  key, one string value) by convention and duplicate-class-def already
 *  enforces it, so a regex over the file body is sufficient. */
const scanOwnerFile = (absPath, rel) => {
  const text = stripComments(fs.readFileSync(absPath, "utf8"));
  const owners = [];
  const re = /:\s*"([^"\`]*)"/g;
  let match;
  while ((match = re.exec(text)) !== null) {
    const literal = match[1];
    // Selector values (".foliplus-x") are not owner declarations — they are
    // readers of the class. Only bare token values declare ownership.
    if (literal.includes("$") || literal.startsWith(".")) continue;
    // Only single-token values declare ownership. Composite values
    // ("foliplus-x foliplus-y") are the DOM builder's full class string -- a
    // consumer of every token in it, not an owner of any.
    if (literal.includes(" ")) continue;
    for (const token of tokensIn(literal)) {
      const line = text.slice(0, match.index).split("\n").length;
      // Same file, same token, same declaration object = one owner site.
      // Multiple keys in one object spelling the same token (e.g. PATH_SOLID
      // and PATH_DASHED both containing "foliplus-measure-path") are one
      // owner, not two.
      if (owners.some(o => o.token === token && o.owner === rel)) continue;
      owners.push({ token, owner: rel, line });
    }
  }
  // File-level named consts (e.g. FOCUS_PANE = "foliplus-focus-overlay")
  // also declare ownership. The object-property regex above only matches
  // "KEY: \"value\""; a file-level const has no colon. The name shape is
  // UPPER_SNAKE (matching duplicate-class-def's head note), and the value
  // guards are identical to the object-property branch: a selector (starts
  // with ".") or a composite (contains a space) is a reader, not an owner.
  const fileLevelRe = /(?:^|\n)const\s+[A-Z_][A-Z0-9_]*\s*=\s*"([^"\`]*)"/g;
  while ((match = fileLevelRe.exec(text)) !== null) {
    const literal = match[1];
    if (literal.includes("$") || literal.startsWith(".")) continue;
    if (literal.includes(" ")) continue;
    for (const token of tokensIn(literal)) {
      const line = text.slice(0, match.index).split("\n").length;
      if (owners.some(o => o.token === token && o.owner === rel)) continue;
      owners.push({ token, owner: rel, line });
    }
  }
  return owners;
};

/** Build the token -> [owner entries] map across every owner file. */
const buildOwnerMap = root => {
  const entries = [];
  for (const file of prodFiles(root)) {
    const rel = path.relative(root, file).split(path.sep).join("/");
    if (!isOwnerFile(rel)) continue;
    entries.push(...scanOwnerFile(file, rel));
  }
  const map = new Map();
  for (const entry of entries) {
    if (!map.has(entry.token)) map.set(entry.token, []);
    map.get(entry.token).push(entry);
  }
  return map;
};

/** Find every bare `foliplus-...` literal in a non-owner file. Any string
 *  literal counts -- the rule is "do not spell a vocabulary token outside
 *  its owner". */
const scanConsumers = (root, ownerMap, { includeCore }) => {
  const hits = [];
  for (const file of prodFiles(root)) {
    const rel = path.relative(root, file).split(path.sep).join("/");
    if (!includeCore && rel.startsWith("foliplus/js/core/")) continue;
    if (isOwnerFile(rel)) continue;
    if (EXCLUDED_DIR_PARTS.some(part => rel.split("/").includes(part))) continue;
    const text = stripComments(fs.readFileSync(file, "utf8"));
    const re = /"([^"\`]*)"|'([^'\`]*)'|`([^`\\]*)`/g;
    let match;
    while ((match = re.exec(text)) !== null) {
      // The regex has three mutually exclusive alternatives, each with one capture
      // group, so a match always sets exactly one of match[1..3]; the expression is
      // never undefined, and the empty-string fallback would be dead code.

      const literal = match[1] ?? match[2] ?? match[3];
      if (literal.includes("$")) continue;
      for (const token of tokensIn(literal)) {
        const owners = ownerMap.get(token);
        // Unknown token (no declared owner) is duplicate-class-def's problem,
        // not ours -- we only police tokens that have a declared owner.
        if (!owners || owners.length === 0) continue;
        const isOwnerHere = owners.some(o => o.owner === rel);
        if (isOwnerHere) continue;
        const line = text.slice(0, match.index).split("\n").length;
        hits.push({ file: rel, line, token, owners });
      }
    }
  }
  return hits;
};

/** Find every bare `foliplus-...` literal in a Python source file. The
 *  Python surface has no TS import graph, so the owner map is checked
 *  directly: a token with a declared owner must be read from that owner,
 *  and a Python string spelling it is a drift. Docstrings and comments
 *  are stripped first. */
const scanPyConsumers = (root, ownerMap) => {
  const hits = [];
  for (const file of pyFiles(root)) {
    const rel = path.relative(root, file).split(path.sep).join("/");
    const text = stripPyCommentsAndDocstrings(fs.readFileSync(file, "utf8"));
    const re = /"([^"\n]*)"|'([^'\n]*)'/g;
    let match;
    while ((match = re.exec(text)) !== null) {
      const literal = match[1] ?? match[2];
      if (literal.includes("$")) continue;
      for (const token of tokensIn(literal)) {
        const owners = ownerMap.get(token);
        if (!owners || owners.length === 0) continue;
        const line = text.slice(0, match.index).split("\n").length;
        hits.push({ file: rel, line, token, owners });
      }
    }
  }
  return hits;
};

/** Find every bare `foliplus-...` literal in a non-owner file whose token
 *  has NO declared owner. The baseline allowlist decides whether a
 *  no-owner literal is a known exception (permanent or deferred) or a
 *  new drift. Mirrors scanConsumers but collects unowned.
 */
const scanUnownedConsumers = (root, ownerMap, { includeCore }) => {
  const hits = [];
  for (const file of prodFiles(root)) {
    const rel = path.relative(root, file).split(path.sep).join("/");
    if (!includeCore && rel.startsWith("foliplus/js/core/")) continue;
    if (isOwnerFile(rel)) continue;
    if (EXCLUDED_DIR_PARTS.some(part => rel.split("/").includes(part))) continue;
    const text = stripComments(fs.readFileSync(file, "utf8"));
    const re = /"([^"`]*)"|'([^'`]*)'|`([^`\\]*)`/g;
    let match;
    while ((match = re.exec(text)) !== null) {
      const literal = match[1] ?? match[2] ?? match[3];
      if (literal.includes("$")) continue;
      for (const token of tokensIn(literal)) {
        const owners = ownerMap.get(token);
        if (owners && owners.length > 0) continue;
        const line = text.slice(0, match.index).split("\n").length;
        hits.push({ file: rel, line, token });
      }
    }
  }
  return hits;
};

/** The Python mirror of scanUnownedConsumers. A no-owner token spelled in
 *  a Python string (asset path, config literal) is checked against the
 *  baseline the same way. */
const scanUnownedPyConsumers = (root, ownerMap) => {
  const hits = [];
  for (const file of pyFiles(root)) {
    const rel = path.relative(root, file).split(path.sep).join("/");
    const text = stripPyCommentsAndDocstrings(fs.readFileSync(file, "utf8"));
    const re = /"([^"\n]*)"|'([^'\n]*)'/g;
    let match;
    while ((match = re.exec(text)) !== null) {
      const literal = match[1] ?? match[2];
      if (literal.includes("$")) continue;
      for (const token of tokensIn(literal)) {
        const owners = ownerMap.get(token);
        if (owners && owners.length > 0) continue;
        const line = text.slice(0, match.index).split("\n").length;
        hits.push({ file: rel, line, token });
      }
    }
  }
  return hits;
};

/** Load the baseline allowlist. The baseline lists every no-owner token
 *  that is legitimately written bare, each with the reason it is exempt
 *  and, for a real class awaiting its owner move, "status": "deferred".
 *  A missing or unreadable file yields an empty map, so any unowned
 *  bare write is then a drift. */
const loadBaseline = root => {
  const file = path.join(
    root,
    "test",
    "js",
    "script",
    "check",
    "class-owner.baseline.json",
  );
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return {};
  }
};
const main = (argv = [], root = repoRoot(import.meta.url)) => {
  const check = argv.includes("--check");
  const includeCore = argv.includes("--include-core");
  const rootIdx = argv.indexOf("--root");
  if (rootIdx !== -1) root = path.resolve(argv[rootIdx + 1] ?? root);

  const ownerMap = buildOwnerMap(root);
  const duplicates = [...ownerMap.entries()].filter(([, sites]) => sites.length > 1);
  const consumerHits = scanConsumers(root, ownerMap, { includeCore });
  const pyHits = scanPyConsumers(root, ownerMap);
  const baseline = loadBaseline(root);
  const unownedHits = scanUnownedConsumers(root, ownerMap, { includeCore });
  const unownedPyHits = scanUnownedPyConsumers(root, ownerMap);
  // A baseline entry whose token now has a declared owner is stale: the
  // exception no longer applies and the entry should be deleted, or the
  // owner scan will keep missing it.
  const staleBaseline = Object.keys(baseline).filter(
    token => ownerMap.get(token)?.length > 0,
  );
  // A no-owner bare write is allowed only when the baseline lists the token
  // WITH a reason. A missing entry, or an entry with no reason, is a drift.
  const allowedUnowned = hit => {
    const entry = baseline[hit.token];
    return !!entry && !!entry.reason;
  };
  const unownedDrift = unownedHits.filter(hit => !allowedUnowned(hit));
  const unownedPyDrift = unownedPyHits.filter(hit => !allowedUnowned(hit));

  const tier = includeCore
    ? "foliplus/js (all tiers)"
    : "foliplus/js (ui/control/platform; core is guarded by core-class-literal)";
  console.log(
    `class-owner: ${ownerMap.size} tokens, ${duplicates.length} duplicate owner(s), ${consumerHits.length} non-owner literal(s) in ${tier}, ${pyHits.length} python literal(s), ${unownedDrift.length + unownedPyDrift.length} unowned literal(s), ${staleBaseline.length} stale baseline`,
  );

  let failed = false;
  if (duplicates.length > 0) {
    failed = true;
    console.error("Duplicate token owners:");
    for (const [token, sites] of duplicates) {
      console.error(`  ${token}`);
      for (const site of sites) console.error(`    ${site.owner}:${site.line}`);
    }
  }
  if (consumerHits.length > 0) {
    failed = true;
    console.error("Non-owner bare literals:");
    for (const hit of consumerHits) {
      const ownerList = hit.owners.map(o => o.owner).join(", ");
      console.error(`  ${hit.file}:${hit.line}  ${hit.token}  (owner: ${ownerList})`);
    }
  }
  if (pyHits.length > 0) {
    failed = true;
    console.error("Python non-owner bare literals:");
    for (const hit of pyHits) {
      const ownerList = hit.owners.map(o => o.owner).join(", ");
      console.error(`  ${hit.file}:${hit.line}  ${hit.token}  (owner: ${ownerList})`);
    }
  }
  if (unownedDrift.length > 0 || unownedPyDrift.length > 0) {
    failed = true;
    console.error("Unowned bare literals (not in class-owner.baseline.json):");
    for (const hit of [...unownedDrift, ...unownedPyDrift]) {
      console.error(`  ${hit.file}:${hit.line}  ${hit.token}`);
    }
  }
  if (staleBaseline.length > 0) {
    failed = true;
    console.error("Stale baseline entries (token now has an owner; delete the entry):");
    for (const token of staleBaseline) {
      console.error(`  ${token}`);
    }
  }
  if (!failed) return 0;
  console.error(
    "Read vocabulary tokens from their owner module (import the *_CLASS object).",
  );
  return check ? 1 : 0;
};

/* v8 ignore next 3 -- CLI entry point; exercised by the shell, not by
 *  vitest. main() is exported and covered by class-owner.test.ts; only the
 *  "am I the entry module and should I process.exit" branch is untestable
 *  from a test runner. */
if (isEntry(import.meta.url, process.argv[1])) {
  process.exitCode = main(process.argv.slice(2));
}

export {
  buildOwnerMap,
  main,
  pyFiles,
  scanConsumers,
  scanUnownedConsumers,
  scanUnownedPyConsumers,
  loadBaseline,
  scanPyConsumers,
  scanOwnerFile,
  stripPyCommentsAndDocstrings,
  tokensIn,
  walk,
  walkPy,
};
