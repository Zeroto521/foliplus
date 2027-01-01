#!/usr/bin/env node
// script/check/core-class-literal — no ui-owned class literal spelled bare in core, so each vocabulary keeps its one owner
/**
 * Guard: no bare `foliplus-*` class literal in core production code unless
 * the token is defined by a named core owner module.
 *
 * Class-name vocabularies have one owner each: ui/ owns the shared chrome
 * (`ui/*ClassName.ts`, published through #ui/index.js), core owns the names it
 * must know itself (pane names, marker chassis, hint). core cannot import a
 * component const, so a bare literal in core is either a legitimate core-owned
 * definition or a copy of somebody else's vocabulary.
 *
 * Earlier this guard watched only `foliplus-scheme-picker-`, which left every
 * other prefix to a different guard (class-owner does not scan core by default),
 * so the three guards shifted blame to each other. The watched set is now the
 * whole `foliplus-` namespace; the core-owned tokens are an exact
 * `file|token` allowlist with a reason per entry, and a stale entry fails the
 * test that runs this guard against the real tree.
 *
 * A bare literal is an independent class-name token: left-side negative
 * lookbehind plus right-side word-bound means a `data-foliplus-x` attribute, a
 * `--foliplus-x` CSS variable or a `.foliplus-x` selector string never trips
 * it.
 *
 * Usage: `node script/check/core-class-literal.mjs [--check] [--root <dir>]`
 *   Without `--check` the script prints its inventory and always exits 0.
 *   With `--check` it exits 1 when any literal is found.
 */
import { isEntry } from "../arg-parser.mjs";
import { repoRoot } from "../build/build-path.mjs";
import { collectSources, maskComments } from "./source-scan.mjs";
import fs from "node:fs";
import path from "node:path";

/** Production source root, relative to the repo root. Tests are out of scope:
 *  the parity contract is enforced by the source itself reading the vocabulary,
 *  not by a test-side literal. */
const CORE_ROOT_REL = path.join("foliplus", "js", "core");

/** Core-owned class tokens, keyed `<repo-relative file>|<token>`.
 *
 *  Each entry is a definition, not a consumer: the file is where that name is
 *  owned. Anything else in core must read its name from the owner module
 *  (ui vocabulary through #ui/index.js). Keep this list exact and stale-checked
 *  — a broad entry would hide the drift the guard exists for. */
const ALLOWED_TOKENS = {
  "foliplus/js/core/layer/const.ts|foliplus-layer-pane":
    "the layer pane class is a core pane fact, owned by core/layer/const",
  "foliplus/js/core/leaflet/deliconClassName.ts|foliplus-del-icon":
    "core class-name owner module for the delete icon",
  "foliplus/js/core/leaflet/markerClassName.ts|foliplus-marker-default":
    "core class-name owner module for the marker chassis",
  "foliplus/js/core/leaflet/markerClassName.ts|foliplus-marker-chassis":
    "core class-name owner module for the marker chassis",
  "foliplus/js/core/leaflet/markerClassName.ts|foliplus-marker-scale-wrapper":
    "core class-name owner module for the marker chassis",
  "foliplus/js/core/leaflet/markerClassName.ts|foliplus-shape-pin":
    "core class-name owner module for the marker shape",
  "foliplus/js/core/leaflet/markerClassName.ts|foliplus-shape-square":
    "core class-name owner module for the marker shape",
  "foliplus/js/core/leaflet/tileSnapClassName.ts|foliplus-tile-snap":
    "core class-name owner module for the device-grid snap marker",
  "foliplus/js/core/overlay/hintClassName.ts|foliplus-hint":
    "core class-name owner module for the per-map hint surface",
  "foliplus/js/core/overlay/hintClassName.ts|foliplus-hint-icon":
    "core class-name owner module for the per-map hint surface",
};

/** Left-side negative lookbehind: the match must be an independent class-name
 *  token. The name char immediately to its left (`-`, `.`) keeps attributes,
 *  CSS variables and selector strings out. */
const PREFIX = "(?<![A-Za-z0-9_.-])";

/** Right boundary: one or more name chars (the class tail), then not another.
 *  Word-bounded on the right so a longer class sharing the prefix never
 *  absorbs the match. */
const SUFFIX = "[a-z0-9]+(?:-[a-z0-9]+)*(?![a-zA-Z0-9_-])";

/** Fresh regex per file: a global regex carries lastIndex between files. */
const createTokenRe = () => new RegExp(`${PREFIX}foliplus-${SUFFIX}`, "g");

const tokensOf = (root, file) => {
  const rel = path.relative(root, file).split(path.sep).join("/");
  const src = maskComments(fs.readFileSync(file, "utf8"));
  const tokens = [];
  const re = createTokenRe();
  let m;
  while ((m = re.exec(src)) !== null) {
    tokens.push({ rel, token: m[0], line: src.slice(0, m.index).split("\n").length });
  }
  return tokens;
};

const scan = root => {
  const hits = [];
  for (const file of collectSources(path.join(root, CORE_ROOT_REL))) {
    for (const t of tokensOf(root, file)) {
      if (`${t.rel}|${t.token}` in ALLOWED_TOKENS) continue;
      hits.push({ file: t.rel, line: t.line, token: t.token });
    }
  }
  return hits;
};

/** Allowlist entries whose token no longer exists: the owner was renamed or
 *  deleted, so the exemption must go with it (a dead exemption hides drift). */
const staleAllowlist = root => {
  const seen = new Set();
  for (const file of collectSources(path.join(root, CORE_ROOT_REL))) {
    for (const t of tokensOf(root, file)) seen.add(`${t.rel}|${t.token}`);
  }
  return Object.keys(ALLOWED_TOKENS).filter(key => !seen.has(key));
};

const main = (argv = [], root = repoRoot(import.meta.url)) => {
  const check = argv.includes("--check");
  const rootIdx = argv.indexOf("--root");
  // When --root is passed, resolve its value; otherwise keep the default
  // (this repo) the caller supplied. Split onto two statements so v8
  // attributes each arm of the fallback independently.
  if (rootIdx !== -1) {
    const override = argv[rootIdx + 1];
    if (override !== undefined) root = path.resolve(override);
  }
  const hits = scan(root);
  if (hits.length === 0) {
    console.log(`core-class-literal: class vocabulary clean in ${CORE_ROOT_REL}`);
    return 0;
  }
  console.error(
    `core-class-literal: ${hits.length} bare literal(s) in ${CORE_ROOT_REL}:`,
  );
  for (const h of hits) console.error(`  ${h.file}:${h.line}  ${h.token}`);
  console.error(
    "Read these from their owner module (ui vocabulary via #ui/index.js), or add an exact ALLOWED_TOKENS entry with its reason.",
  );
  return check ? 1 : 0;
};

/* v8 ignore next 3 -- CLI entry point; exercised by the shell, not by
 *  vitest. main() is exported and fully covered by
 *  core-class-literal.test.ts; only the "am I the entry module and should I
 *  process.exit" branch is untestable from a test runner. */
if (isEntry(import.meta.url, process.argv[1])) {
  process.exitCode = main(process.argv.slice(2));
}

export { ALLOWED_TOKENS, main, scan, staleAllowlist };
