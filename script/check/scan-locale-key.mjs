#!/usr/bin/env node
// script/check/scan-locale-key — locale keys are scanned from code, so the Python test never hand-maintains the used-key list
/**
 * Scan JS source for locale key usage and emit the sorted set of full keys
 * used by the code, so the Python test suite can derive `_JS_USED_KEYS`
 * from the scanner rather than maintaining a hand-written list.
 *
 * Approach: extract string literals from specific key-producing contexts:
 *   - T("key") / _("key") / translate("key") calls (scoped/unscoped translators)
 *   - localeFallback(code, "key", "fallback") calls
 *   - NAME_LABEL_KEY = "short" static props
 *   - Template literals with `${CONFIG.name}` (e.g., `${CONFIG.name}.popup_title_geo`)
 *
 * Keying rules:
 *   - `T("key")` (scoped)  →  `<ControlName>.<key>` (full keys pass through)
 *   - `_("key")` (unscoped) →  `key` as-is
 *   - `NAME_LABEL_KEY = "short"` static prop → `<ControlName>.<short>`
 *   - `core/layer/` files → treated as `LayerControl`
 *
 * Usage: `node script/check/scan-locale-key.mjs [dir]` → JSON array on stdout.
 *
 * Known gaps (see _DYNAMIC_SUPPLEMENT in test_locale.py):
 *   - Dynamic key construction (template literals, ternaries, map lookups)
 *   - Object property values that are keys
 */
import { runCli } from "../args.mjs";
import { repoRoot } from "../build/build-path.mjs";
import { maskComments, walkSources } from "./source-scan.mjs";
import fs from "node:fs";
import path from "node:path";

/** Default scan root: the production JS tree, never the caller's cwd. */
const defaultRoot = () => path.resolve(repoRoot(import.meta.url), "foliplus", "js");

const CONTROL_NAMES = [
  "ExportControl",
  "FullscreenControl",
  "HeatmapControl",
  "LayerControl",
  "LocateControl",
  "MeasureControl",
  "ScaleControl",
  "SearchControl",
];

/** Map a file path under `ROOT` to its control prefix, or null for shared/core. */
const prefixFor = rel => {
  const seg = rel.split(/[\\/]/);
  const top = seg[0] === "control" ? (seg[1] ?? "") : seg[0];
  return CONTROL_NAMES.includes(top) ? top : null;
};

/** Extract all quoted string literals from a string. */
const extractLiterals = text => {
  const out = [];
  for (const m of text.matchAll(/(['"])((?:(?!\1).)+)\1/g)) out.push(m[2]);
  return out;
};

// Combined T(...)/_(...)/translate(...) matcher — one pass instead of two.
// `translate` is the s4w9-2 parameter rename and reads keys exactly like `T`
// (scoped). A CSS `translate(x, y)` carries no string literal, so it yields no
// key. `[^()]*` keeps us from crossing nested parens; `T(foo("a"))` truncates
// at the first `)`.
const TRANSLATOR_CALL_RE = /\b(translate|[T_])\s*\(([^()]*)\)/g;

// localeFallback(code, "key", "fallback") — second arg is the key.
const LOCALE_FALLBACK_RE = /\blocaleFallback\s*\(\s*[^,]+,\s*(['"])((?:(?!\1).)+)\1/g;

// NAME_LABEL_KEY = "short" static props.
const STATIC_KEY_RE = /\bNAME_LABEL_KEY\s*=\s*(['"])((?:(?!\1).)+)\1/g;

// Template literals containing `${CONFIG.name}` — capture the full template,
// then extract the suffix after `}`.
const TEMPLATE_KEY_RE = /`([^`]*\$\{[^}]*CONFIG\.name[^}]*\}[^`]*)`/g;

const isFullKey = k => k.includes(".");

const collect = (rel, src) => {
  const prefix = prefixFor(rel);
  const text = maskComments(src);
  const keys = new Set();

  // T(...) / _(....) — scoped vs unscoped.
  for (const m of text.matchAll(TRANSLATOR_CALL_RE)) {
    const scoped = m[1] === "T" || m[1] === "translate";
    for (const lit of extractLiterals(m[2])) {
      if (isFullKey(lit)) keys.add(lit);
      else if (scoped && prefix) keys.add(`${prefix}.${lit}`);
      else if (!scoped) keys.add(lit);
    }
  }

  // localeFallback(code, "key", "fallback")
  for (const m of text.matchAll(LOCALE_FALLBACK_RE)) keys.add(m[2]);

  // NAME_LABEL_KEY = "short"
  for (const m of text.matchAll(STATIC_KEY_RE)) {
    const lit = m[2];
    keys.add(prefix ? `${prefix}.${lit}` : lit);
  }

  // Template literals with ${CONFIG.name} — suffix after `}`.
  for (const m of text.matchAll(TEMPLATE_KEY_RE)) {
    const suffix = m[1].match(/\}\.(\w+)/);
    if (suffix && prefix) keys.add(`${prefix}.${suffix[1]}`);
  }

  return keys;
};

/** Scan a JS source root for locale keys and return the sorted full-key set. */
const collectAll = root => {
  const used = new Set();
  for (const file of walkSources(root, { suffixes: [".ts", ".tsx"] })) {
    const src = fs.readFileSync(file, "utf8");
    for (const k of collect(path.relative(root, file), src)) used.add(k);
  }
  return [...used].sort();
};

/** CLI body. The positional root is read here, never at module load, so a
 *  test importing this module cannot pick up the runner's own argv. */
const main = (argv = process.argv.slice(2)) => {
  const root = argv[0] ?? defaultRoot();
  const keys = collectAll(root);
  process.stdout.write(`${JSON.stringify(keys, null, 2)}\n`);
  return 0;
};

runCli(main, import.meta.url);

export {
  CONTROL_NAMES,
  prefixFor,
  extractLiterals,
  isFullKey,
  collect,
  collectAll,
  main,
};
