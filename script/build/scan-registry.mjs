#!/usr/bin/env node
// script/build/scan-registry — generates the shared registry, so the runtime publishes exactly what components import
/**
 * Generate _shared-registry.ts by scanning component imports.
 *
 * Scans component .ts files for imports from #core/*, #platform/*, and
 * #foliplus/BaseControl.js — both targeted named imports and import * as
 * (resolved via property-access patterns).  Output registers the exports used
 * by components on window.foliplus.core / .platform / BaseControl, enabling
 * esbuild to tree-shake unused exports from component bundles, plus the
 * explicitly declared public runtime surface (PUBLIC_RUNTIME_MODULES) that
 * custom inline scripts read off the same globals.
 *
 * The scan is script/build/import-scan.mjs, shared with
 * script/build/global-namespace-plugin.mjs: this file publishes a name on
 * window.foliplus, the plugin reads it back through a shim, so both sides
 * must scan with the same rules. This file only canonicalizes the keys and
 * generates the artifact.
 *
 * Usage:
 *   node script/build/scan-registry.mjs [--root <path>] [--silent]
 *
 * Reads <root>/foliplus/js/ (source), writes <root>/foliplus/.build/js/.
 *
 * argv is parsed only inside main(), so build.mjs can import
 * componentUsedExports without this module consuming the build's own flags.
 */
import { parseArgs, runCli, usageText } from "../arg-parser.mjs";
import { repoRoot, resolveJsRoot } from "./build-path.mjs";
import { PUBLIC_RUNTIME_MODULES } from "./global-surface.mjs";
import { canonicalSpec, scanSharedImports } from "./import-scan.mjs";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";

const SCAN_SPEC = {
  root: {
    type: "string",
    default: repoRoot(import.meta.url),
    desc: "Project root directory",
  },
  silent: { type: "bool", desc: "Suppress output messages" },
};
/** @typedef {{root: string, silent: boolean, help: boolean, errors: string[]}} ScanOpts */
/** @typedef {{opts: ScanOpts, help: boolean, errors: string[]}} ParsedOptions */
/** @typedef {{root: string, srcDir: string, buildJs: string}} ResolvedPaths */
/** @typedef {{publishedExports: Record<string, string[]>, lineCount: number}} RegistryResult */

/** Parse CLI flags into data. No console writes, no process.exit, no argv
 *  read — the caller passes argv explicitly so this is unit-testable and an
 *  importing module's flags can never be consumed here.
 *  @param {string[]} argv
 *  @returns {ParsedOptions} */
const parseArgv = argv => {
  const raw = parseArgs(argv, SCAN_SPEC);
  return { opts: raw, help: raw.help, errors: raw.errors };
};

/** Resolve the source/output paths from a parsed root. Pure path math.
 *  @param {{root: string, silent?: boolean}} parsed
 *  @returns {ResolvedPaths} */
const resolvePaths = ({ root }) => {
  const resolvedRoot = resolve(root);
  return {
    root: resolvedRoot,
    srcDir: resolveJsRoot(resolvedRoot),
    buildJs: resolve(resolvedRoot, "foliplus/.build/js"),
  };
};

/** Walk a component dir and return `{ canonicalSpec: [names...] }` — named and
 *  star-import usage merged, keyed the way this registry is generated from
 *  (`core/geo`, `platform/dom`). Named `registryUsedExports` rather than
 *  `scanImports`: the actual scan is script/build/import-scan.mjs, and this is only
 *  the registry's adapter over it. */
const registryUsedExports = componentDir => {
  const { named, starUsed } = scanSharedImports(componentDir);
  const merged = new Map();
  for (const [spec, names] of [...named.entries(), ...starUsed.entries()]) {
    const key = canonicalSpec(spec);
    const set = merged.get(key) || new Set();
    for (const n of names) set.add(n);
    merged.set(key, set);
  }
  const usedExports = {};
  for (const key of [...merged.keys()].sort()) {
    usedExports[key] = [...merged.get(key)].sort();
  }
  return usedExports;
};

/** The merged used-export map across every component directory under
 *  `controlDir`: canonical spec → sorted unique export names. Extracted from
 *  generateRegistry so build.mjs can assert the generated registry against the
 *  same scan the generator just ran (registry-assert.mjs), without a second
 *  scan implementation. */
const componentUsedExports = controlDir => {
  const componentDirs = existsSync(controlDir)
    ? readdirSync(controlDir, { withFileTypes: true })
        .filter(e => e.isDirectory())
        .map(e => resolve(controlDir, e.name))
    : [];
  const usedExports = {};
  for (const dir of componentDirs) {
    const scanned = registryUsedExports(dir);
    for (const [spec, names] of Object.entries(scanned)) {
      if (!usedExports[spec]) usedExports[spec] = [];
      usedExports[spec].push(...names);
    }
  }
  for (const spec of Object.keys(usedExports)) {
    usedExports[spec] = [...new Set(usedExports[spec])].sort();
  }
  return usedExports;
};

/** Bound on `export * from` chains before the export-surface walk stops recursing. */
const MAX_EXPORT_DEPTH = 16;

// `export { A, B as C } from "./mod.js"` — a named re-export clause.
const EXPORT_NAMED_FROM_RE = /export\s*\{([^}]*)\}\s*from\s*["']([^"']+)["']/g;
// `export type { A, B as C }` (with or without `from`) — a type-only clause.
const EXPORT_TYPE_RE = /export\s+type\s*\{([^}]*)\}(?:\s*from\s*["']([^"']+)["'])?/g;
// `export * from "./mod.js"` — a star re-export clause.
const EXPORT_STAR_FROM_RE = /export\s*\*\s*from\s*["']([^"']+)["']/g;
// `export { A, B as C }` — a local re-export clause (no `from`).
const EXPORT_NAMED_LOCAL_RE = /export\s*\{([^}]*)\}/g;
// `export const X` / `export function X` / `export class X` — a direct value export.
const EXPORT_DECL_RE =
  /export\s+(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/g;
// `export type X =` / `export interface X` — a direct type export.
const TYPE_DECL_RE = /export\s+(?:declare\s+)?(?:type|interface)\s+([A-Za-z_$][\w$]*)/g;
// Locally declared names, used to classify a bare `export { X }` clause.
const LOCAL_VALUE_DECL_RE =
  /(?:^|\n)\s*(?:export\s+)?(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/g;
const LOCAL_TYPE_DECL_RE =
  /(?:^|\n)\s*(?:export\s+)?(?:type|interface)\s+([A-Za-z_$][\w$]*)/g;

/** Split an `export { ... }` clause by kind: `A, type B, C as D` →
 *  `{values: {A, D}, types: {B}}`. The `as` alias is the exported name; a
 *  `type` modifier marks the name as type-only. `default` publishes no named
 *  export, so it is dropped. */
const parseExportNames = exportList => {
  const values = new Set();
  const types = new Set();
  for (const part of exportList.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const typeOnly = /^type\s+/.test(trimmed);
    const bare = typeOnly ? trimmed.replace(/^type\s+/, "") : trimmed;
    const asMatch = bare.match(/\s+as\s+([A-Za-z_$][\w$]*)$/);
    const name = asMatch ? asMatch[1] : bare;
    if (!name || name === "default") continue;
    (typeOnly ? types : values).add(name);
  }
  return { values, types };
};

/** Resolve a relative specifier in an `export * from` clause to an existing
 *  source file. `./mod.js` may live on disk as `mod.ts`; a bare specifier
 *  (an alias such as `#platform/dom.js`) is left to esbuild and returns null. */
const resolveModuleFileOrNull = (dir, spec) => {
  if (!spec.startsWith(".")) return null;
  const base = resolve(dir, spec);
  const candidates = spec.endsWith(".js")
    ? [
        base,
        base.replace(/\.js$/, ".ts"),
        base.replace(/\.js$/, ".tsx"),
        base.replace(/\.js$/, ".mts"),
      ]
    : [base, `${base}.ts`, `${base}.js`, `${base}.tsx`];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  const idxBase = spec.endsWith(".js") ? base.replace(/\.js$/, "") : base;
  for (const indexFile of [
    resolve(idxBase, "index.ts"),
    resolve(idxBase, "index.js"),
  ]) {
    if (existsSync(indexFile)) return indexFile;
  }
  return null;
};

/** Collect a module's export surface split by kind: `values` are names
 *  importable as runtime values, `types` are names that exist only in type
 *  space. A name in both is still a value (a class or const with a same-named
 *  type companion is importable as a value).
 *
 *  Reads every `export` clause (direct declarations, named/star/type-only
 *  re-exports), resolves relative re-export targets recursively, and classifies
 *  a named re-export by the target's surface when the target is readable.
 *  `seen` guards cycles and `depth` bounds star chains, so a self-referential
 *  or unresolvable barrel reports the missing names rather than recursing
 *  forever. */
const collectExportSurface = (filePath, seen = new Set(), depth = 0) => {
  const values = new Set();
  const types = new Set();
  if (depth > MAX_EXPORT_DEPTH) return { values, types };
  const abs = resolve(filePath);
  if (seen.has(abs)) return { values, types };
  seen.add(abs);
  let source;
  try {
    source = readFileSync(abs, "utf-8");
  } catch {
    return { values, types };
  }
  const dir = dirname(abs);
  const addFrom = (surface, name) => {
    if (surface.values.has(name)) values.add(name);
    else if (surface.types.has(name)) types.add(name);
    // Unknown to the target's scan: keep the optimistic classification so a
    // name esbuild can resolve is never hidden here.
    else values.add(name);
  };
  // Type-only clauses first: every name in one is a type, whatever an inner
  // `type` modifier says.
  for (const m of source.matchAll(EXPORT_TYPE_RE)) {
    const parsed = parseExportNames(m[1]);
    for (const n of [...parsed.values, ...parsed.types]) types.add(n);
  }
  for (const m of source.matchAll(EXPORT_NAMED_FROM_RE)) {
    const parsed = parseExportNames(m[1]);
    for (const n of parsed.types) types.add(n);
    const target = resolveModuleFileOrNull(dir, m[2]);
    const surface = target
      ? collectExportSurface(target, new Set(seen), depth + 1)
      : null;
    for (const n of parsed.values) {
      if (surface) addFrom(surface, n);
      else values.add(n);
    }
  }
  for (const m of source.matchAll(EXPORT_STAR_FROM_RE)) {
    const target = resolveModuleFileOrNull(dir, m[1]);
    if (!target) continue;
    const surface = collectExportSurface(target, new Set(seen), depth + 1);
    for (const n of surface.values) values.add(n);
    for (const n of surface.types) types.add(n);
  }
  // Local `export { ... }` clauses (no `from`) after the `from` forms are
  // removed, so a clause that ends in `from "..."` is not counted twice.
  const withoutFrom = source
    .replace(EXPORT_NAMED_FROM_RE, "")
    .replace(EXPORT_TYPE_RE, "");
  const localValues = new Set(
    [...withoutFrom.matchAll(LOCAL_VALUE_DECL_RE)].map(m => m[1]),
  );
  const localTypes = new Set(
    [...withoutFrom.matchAll(LOCAL_TYPE_DECL_RE)].map(m => m[1]),
  );
  for (const m of withoutFrom.matchAll(EXPORT_NAMED_LOCAL_RE)) {
    const parsed = parseExportNames(m[1]);
    for (const n of parsed.types) types.add(n);
    for (const n of parsed.values) {
      if (localTypes.has(n) && !localValues.has(n)) types.add(n);
      else values.add(n);
    }
  }
  for (const m of source.matchAll(EXPORT_DECL_RE)) values.add(m[1]);
  for (const m of source.matchAll(TYPE_DECL_RE)) types.add(m[1]);
  return { values, types };
};

/** Every name importable from a module, values and types together. */
const collectExportedNames = filePath => {
  const { values, types } = collectExportSurface(filePath);
  return new Set([...values, ...types]);
};

/** The shared runtime's public surface, independent of what components import.
 *
 *  `window.foliplus.<tier>.<module>` is the only entry point for custom inline
 *  scripts (they cannot import modules), so a helper that components happen not
 *  to import would otherwise be tree-shaken out of the runtime bundle while the
 *  docs still point at it. Each entry classifies the module's COMPLETE export
 *  surface: `public` names are merged into the generated registry (so they are
 *  always published) and `internal` names are the explicit decision not to.
 *  Generation fails when a classified name is not exported or an export is not
 *  classified, so a new export cannot silently skip the decision.
 *
 *  This widens the shared runtime only. Component bundles still externalize to
 *  the global and tree-shake to their own imports
 *  (script/build/global-namespace-plugin.mjs). `PUBLIC_RUNTIME_MODULES` is
 *  imported from script/build/global-surface.mjs (the ONE source of truth);
 *  there is no local alias, so the build and the guard cannot diverge. */

/** The namespace key the generated registry publishes a spec under.
 *
 *  This is the ONE spec → namespace mapping: the manifest validator (which
 *  source module a spec names), the emitter (which key its names are read
 *  from) and the post-generation assertion (which registration must hold a
 *  name) all call it. Without it, validation resolved `<spec>.ts` while the
 *  emitter read six hand-written keys, so `ui/index` validated but was never
 *  emitted, and `ui` / `core/layer` / `foliplus/BaseControl` could not be
 *  registered at all.
 *
 *  - core specs fold onto their sub's barrel namespace (`core/layer/registry`
 *    → `core/layer`), the namespace the runtime shim reads;
 *  - the ui barrel (`ui` and `ui/index`) is the flat `ui` root;
 *  - platform modules and BaseControl keep their spec. */
const namespaceKeyOf = spec => {
  if (spec === "ui/index") return "ui";
  if (spec.startsWith("core/")) {
    const [, sub] = spec.split("/");
    return sub ? `core/${sub}` : spec;
  }
  return spec;
};

/** The source module a manifest spec names. Specs are namespace keys, not file
 *  paths: `ui` is ui/index.ts, `core/layer` is the sub barrel, and
 *  `foliplus/BaseControl` is the top-level BaseControl.ts (its `#foliplus/`
 *  alias resolves to the js root). Tries the direct file first, then the
 *  namespace's file and index forms; returns the most specific candidate when
 *  none exists so the error names the path a reader would expect. */
const moduleFileOf = (srcDir, spec) => {
  const key = namespaceKeyOf(spec);
  if (key === "foliplus/BaseControl") {
    return resolve(srcDir, "BaseControl.ts");
  }
  const candidates = [
    resolve(srcDir, `${spec}.ts`),
    resolve(srcDir, `${key}.ts`),
    resolve(srcDir, key, "index.ts"),
  ];
  return candidates.find(candidate => existsSync(candidate)) ?? candidates[0];
};

/** Every namespace key the emitter can publish: exactly the keys its loops
 *  read. A manifest entry whose namespace is not in here would be validated
 *  and then silently dropped, so the validator rejects it instead. */
const emittableNamespaceKeys = srcDir => {
  const keys = new Set(["ui", "foliplus/BaseControl"]);
  const platformDir = resolve(srcDir, "platform");
  if (existsSync(platformDir)) {
    for (const file of readdirSync(platformDir)) {
      if (file.endsWith(".ts") && file !== "index.ts") {
        keys.add(`platform/${file.replace(/\.ts$/, "")}`);
      }
    }
  }
  const coreDir = resolve(srcDir, "core");
  if (existsSync(coreDir)) {
    for (const entry of readdirSync(coreDir, { withFileTypes: true })) {
      if (entry.isDirectory()) keys.add(`core/${entry.name}`);
      else if (entry.name.endsWith(".ts") && entry.name !== "index.ts") {
        keys.add(`core/${entry.name.replace(/\.ts$/, "")}`);
      }
    }
  }
  const uiDir = resolve(srcDir, "ui");
  if (existsSync(uiDir)) {
    for (const file of readdirSync(uiDir)) {
      if (file.endsWith(".ts") && file !== "index.ts") {
        keys.add(`ui/${file.replace(/\.ts$/, "")}`);
      }
    }
  }
  return keys;
};

/** Merge the declared public runtime surface into a used-export map.
 *  @param {Record<string, string[]>} usedExports
 *  @param {Record<string, {public: string[], internal: string[]}>} [manifest]
 *  @returns {Record<string, string[]>} */
const mergePublicRuntimeExports = (usedExports, manifest = PUBLIC_RUNTIME_MODULES) => {
  const merged = {};
  for (const [spec, names] of Object.entries(usedExports)) merged[spec] = [...names];
  for (const [spec, surface] of Object.entries(manifest)) {
    if (surface.public.length === 0) continue;
    merged[spec] = [...new Set([...(merged[spec] || []), ...surface.public])].sort();
  }
  return merged;
};

/** Fold a spec-keyed export map onto the namespace keys the emitter reads.
 *  The artifact keeps the spec-keyed shape; the emitter and its assertion use
 *  this folded view, so a name can only be published under `namespaceKeyOf`. */
const foldNamespaceKeys = specMap => {
  const folded = {};
  for (const [spec, names] of Object.entries(specMap)) {
    const key = namespaceKeyOf(spec);
    folded[key] = [...new Set([...(folded[key] || []), ...names])].sort();
  }
  return folded;
};

/** Every mismatch between the declared public runtime surface and the source
 *  modules it names; empty means the declaration is complete and accurate.
 *  @param {string} srcDir
 *  @param {Record<string, {public: string[], internal: string[]}>} [manifest]
 *  @returns {string[]} */
const publicManifestProblems = (srcDir, manifest = PUBLIC_RUNTIME_MODULES) => {
  const problems = [];
  const emittable = emittableNamespaceKeys(srcDir);
  for (const [spec, surface] of Object.entries(manifest)) {
    const key = namespaceKeyOf(spec);
    if (!emittable.has(key)) {
      problems.push(
        `${spec}: namespace "${key}" is never emitted by the registry generator`,
      );
    }
    const file = moduleFileOf(srcDir, spec);
    if (!existsSync(file)) {
      problems.push(`${spec}: module is missing (${file})`);
      continue;
    }
    const { values, types } = collectExportSurface(file);
    const exported = new Set([...values, ...types]);
    const classified = new Set([...surface.public, ...surface.internal]);
    for (const name of [...classified].sort()) {
      if (!exported.has(name)) {
        problems.push(`${spec}: "${name}" is classified but not exported`);
      }
    }
    for (const name of surface.public) {
      if (surface.internal.includes(name)) {
        problems.push(`${spec}: "${name}" is classified as both public and internal`);
      } else if (exported.has(name) && !values.has(name)) {
        problems.push(
          `${spec}: "${name}" is type-only and cannot be public (classify it internal)`,
        );
      }
    }
    for (const name of [...exported].sort()) {
      if (!classified.has(name)) {
        problems.push(
          `${spec}: "${name}" is exported but not classified as public or internal`,
        );
      }
    }
  }
  return problems;
};

/** Every public name the manifest declares that the generated registry does
 *  not actually publish: checked against the emitter's per-namespace record
 *  AND the generated text. The first closes the spec-domain gap (a spec whose
 *  namespace is never emitted); the second catches a serialization regression
 *  between the record and the artifact.
 *  @param {string} text
 *  @param {Map<string, Set<string>>} publishedNames
 *  @param {Record<string, {public: string[], internal: string[]}>} [manifest]
 *  @returns {string[]} */
const publicPublishedProblems = (
  text,
  publishedNames,
  manifest = PUBLIC_RUNTIME_MODULES,
) => {
  const problems = [];
  for (const [spec, surface] of Object.entries(manifest)) {
    const key = namespaceKeyOf(spec);
    for (const name of surface.public) {
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (!publishedNames.get(key)?.has(name)) {
        problems.push(
          `${spec}: public "${name}" is not published under namespace "${key}"`,
        );
      } else if (!new RegExp(`\\b${escaped}\\b`).test(text)) {
        problems.push(
          `${spec}: public "${name}" is missing from the generated registry text`,
        );
      }
    }
  }
  return problems;
};

/** Fail the build when a component imports a name the ui barrel does not
 *  re-export. The barrel namespace is generated from the same scan, so an
 *  import and its published name normally stay in lockstep; the only way they
 *  drift is editing `ui/index.ts` (deleting a re-export, or emptying the file)
 *  without touching the components. esbuild externalizes the barrel import to
 *  a shim that reads the flat `window.foliplus.ui`, so the drift would
 *  otherwise resolve to `undefined` at runtime while the build stays green. */
const assertBarrelExports = (sourceDir, barrelName, names) => {
  const indexPath = resolve(sourceDir, barrelName, "index.ts");
  if (!existsSync(indexPath)) {
    throw new Error(
      [
        `${barrelName}/index.ts is missing but a component imports from`,
        `"#${barrelName}/index.js" (${names.join(", ")}). The barrel must`,
        "exist and re-export every name the components use.",
      ].join(" "),
    );
  }
  const exported = collectExportedNames(indexPath);
  const missing = names.filter(n => !exported.has(n));
  if (missing.length) {
    throw new Error(
      [
        `"#${barrelName}/index.js" does not re-export: ${missing.join(", ")}.`,
        `Add ${missing.length > 1 ? "these names" : "this name"} to`,
        `${barrelName}/index.ts or remove the import from the component.`,
      ].join(" "),
    );
  }
};

/** Emit one import + registration pair with collision-safe aliasing.
 *  The registry imports every shared name once; when two modules export the
 *  SAME name (e.g. a vocab const and a locale-key const both named STYLE_MODE),
 *  a bare `import { STYLE_MODE }` from each would collapse in esbuild to the
 *  LAST import — so the runtime namespace would publish the wrong value.
 *  Collisions are aliased: the second import becomes `X as X__<scopeKey>` and the
 *  registration object keeps the published name (`X: X__<scopeKey>`), so each
 *  namespace resolves to the module's OWN value. scopeKey must be unique per
 *  namespace and distinct from any real name. */
const emitNamespace = ({
  lines,
  usedNames,
  scopeKey,
  registrationTarget,
  names,
  specifier,
}) => {
  const sorted = [...names].sort();
  /* v8 ignore next -- defensive: every caller guards against an empty name list */
  if (sorted.length === 0) return;
  const importNames = [];
  const entryNames = [];
  for (const name of sorted) {
    if (usedNames.has(name)) {
      const alias = `${name}__${scopeKey}`;
      importNames.push(`${name} as ${alias}`);
      entryNames.push(`${name}: ${alias}`);
    } else {
      usedNames.add(name);
      importNames.push(name);
      entryNames.push(name);
    }
  }
  lines.push(`import { ${importNames.join(", ")} } from "${specifier}";`);
  if (registrationTarget === "ui") {
    // The flat ui root is one shared object: merge only missing keys so a
    // second evaluation cannot replace the first build's instances.
    lines.push(
      `for (const [key, value] of Object.entries({ ${entryNames.join(", ")} })) window.foliplus.ui[key] ??= value;`,
    );
  } else {
    lines.push(
      `window.foliplus.${registrationTarget} ??= { ${entryNames.join(", ")} };`,
    );
  }
};
/** @param {string} [srcDir]
 *  @param {string} [buildJs]
 *  @param {Record<string, {public: string[], internal: string[]}>} [manifest]
 *  @returns {RegistryResult} */
const generateRegistry = (srcDir, buildJs, manifest = PUBLIC_RUNTIME_MODULES) => {
  const defaults = resolvePaths({ root: repoRoot(import.meta.url) });
  const sourceDir = srcDir ?? defaults.srcDir;
  const buildDir = buildJs ?? defaults.buildJs;
  mkdirSync(buildDir, { recursive: true });
  const commonDir = resolve(sourceDir, "platform");
  const uiDir = resolve(sourceDir, "ui");
  const coreDir = resolve(sourceDir, "core");
  // platform/ is flat (the engines moved to ui/), so a plain readdir (like ui/ and
  // the core single-file list) collects the modules. No subdir recursion.
  const commonModules = readdirSync(commonDir)
    .filter(f => f.endsWith(".ts") && f !== "index.ts")
    .map(f => f.replace(/\.ts$/, ""))
    .sort();

  const uiModules = existsSync(uiDir)
    ? readdirSync(uiDir)
        .filter(f => f.endsWith(".ts") && f !== "index.ts")
        .map(f => f.replace(/\.ts$/, ""))
        .sort()
    : [];
  const coreSubs = readdirSync(coreDir, { withFileTypes: true })
    .filter(d => d.isDirectory())
    .map(d => d.name)
    .sort();
  const coreSingleFiles = readdirSync(coreDir, { withFileTypes: true })
    .filter(f => f.isFile() && f.name.endsWith(".ts") && f.name !== "index.ts")
    .map(f => f.name.replace(/\.ts$/, ""))
    .sort();

  const componentExports = componentUsedExports(resolve(sourceDir, "control"));
  const publicProblems = publicManifestProblems(sourceDir, manifest);
  if (publicProblems.length) {
    throw new Error(
      [
        "public runtime surface is out of sync with the source modules:",
        ...publicProblems.map(problem => `  - ${problem}`),
        "Update PUBLIC_RUNTIME_MODULES in script/build/global-surface.mjs.",
      ].join("\n"),
    );
  }
  // What the runtime publishes: the component scan plus the declared public
  // surface, kept spec-keyed for the artifact. `published` folds it through
  // namespaceKeyOf -- the view the loops below read -- so a spec declared in
  // the manifest can never miss the loop that publishes its namespace.
  const publishedExports = mergePublicRuntimeExports(componentExports, manifest);
  const published = foldNamespaceKeys(publishedExports);

  // Track every name already imported so a same-named export from a
  // different module is aliased instead of collapsing (esbuild keeps only
  // the last bare import of a duplicated name).
  const usedNames = new Set();

  const lines = [
    "// AUTO-GENERATED by script/build/scan-registry.mjs — do not edit.",
    "// Scans component imports for targeted named imports (Tree Shaking).",
    // Idempotent seeds: the shared runtime is inlined once per Figure, and a
    // page can hold several Figures (or re-evaluate this module under a hot
    // reload). The first evaluation's module instances stay authoritative --
    // the same rule the runtime's isInitialized guard states -- so a later
    // evaluation must never reset a namespace that already exists.
    "window.foliplus = window.foliplus || {};",
    "window.foliplus.core ||= {};",
    "window.foliplus.platform ||= {};",
    "window.foliplus.ui ||= {};",
  ];

  /** Names the emitter actually published, per namespace key. The post-emit
   *  assertion compares the manifest against this record, not against the
   *  intent, so a loop that drops a namespace is visible. */
  const publishedNames = new Map();
  /** Emit one namespace (if it has names) and record exactly what it published. */
  const publish = (namespaceKey, scopeKey, registrationTarget, specifier) => {
    const names = published[namespaceKey] || [];
    if (names.length === 0) return;
    emitNamespace({
      lines,
      usedNames,
      scopeKey,
      registrationTarget,
      names,
      specifier,
    });
    publishedNames.set(namespaceKey, new Set(names));
  };

  // A component import of `#core/<sub>/<file>.js` shims to `foliplus.core.<sub>`
  // in global-namespace-plugin, and namespaceKeyOf folds that file key into the
  // sub's namespace -- the generated import pulls from the sub's index.js, so a
  // name the barrel does not re-export fails the build loudly instead of
  // silently shimming to undefined.
  for (const sub of coreSubs) {
    publish(`core/${sub}`, `core_${sub}`, `core["${sub}"]`, `#core/${sub}/index.js`);
  }

  for (const name of coreSingleFiles) {
    publish(`core/${name}`, `core_${name}`, `core["${name}"]`, `#core/${name}.js`);
  }

  for (const name of commonModules) {
    publish(
      `platform/${name}`,
      `platform_${name}`,
      `platform["${name}"]`,
      `#platform/${name}.js`,
    );
  }

  for (const name of uiModules) {
    publish(`ui/${name}`, `ui_${name}`, `ui["${name}"]`, `#ui/${name}.js`);
  }

  // The ui barrel (#ui/index.js): a component importing from it is scanned
  // under the canonical key "ui" (canonicalSpec strips /index), so the
  // per-module loop above never sees it. Publish the barrel's re-exports at
  // the flat window.foliplus.ui root — the same object the runtime exposes as
  // foliplus.ui (the index module is the Python __init__ of the ui package,
  // so its names land on the package itself, not on ui.index). The component
  // shim reads the same namespace: sharedGlobalNamespace("#ui/index.js") ===
  // "foliplus.ui".
  // This is separate from the per-module loop, which still handles direct
  // ui/<name>.js imports (a few build-script tests import those directly).
  const barrelNames = published["ui"] || [];
  if (barrelNames.length > 0) {
    assertBarrelExports(sourceDir, "ui", barrelNames);
    // A flat publish cannot host a per-module key with the same name as a
    // barrel export — the deep ui module and the flat export would fight for
    // one key. No such name exists today; the guard makes the collision loud.
    for (const name of barrelNames) {
      if (uiModules.includes(name)) {
        throw new Error(
          [
            `ui barrel export "${name}" collides with the ui module of the`,
            "same name. The flat foliplus.ui root cannot hold both the module",
            "namespace and a barrel export under one key.",
          ].join(" "),
        );
      }
    }
    emitNamespace({
      lines,
      usedNames,
      scopeKey: "ui",
      registrationTarget: `ui`,
      names: barrelNames,
      specifier: "#ui/index.js",
    });
    publishedNames.set("ui", new Set(barrelNames));
  }

  const baseNames = published["foliplus/BaseControl"] || ["BaseControl"];
  if (baseNames.length > 0) {
    // BaseControl publishes the class itself, not a { BaseControl } wrapper:
    // foliplus.BaseControl IS the class, so a consumer can write
    // `class MyControl extends foliplus.BaseControl`. The component shim for
    // #foliplus/BaseControl.js reads it directly (no ["BaseControl"] index).
    const baseName = baseNames.includes("BaseControl") ? "BaseControl" : baseNames[0];
    lines.push(`import { ${baseNames.join(", ")} } from "#foliplus/BaseControl.js";`);
    // ??=: the first build's BaseControl is authoritative too (the runtime's
    // own isInitialized guard skips its assignment on a second evaluation).
    lines.push(`window.foliplus.BaseControl ??= ${baseName};`);
    publishedNames.set("foliplus/BaseControl", new Set([baseName]));
  }

  const registryText = lines.join("\n");
  const surfaceProblems = publicPublishedProblems(
    registryText,
    publishedNames,
    manifest,
  );
  if (surfaceProblems.length) {
    throw new Error(
      [
        "public runtime surface is declared but missing from the generated registry:",
        ...surfaceProblems.map(problem => `  - ${problem}`),
        "Update PUBLIC_RUNTIME_MODULES in script/build/global-surface.mjs or the emitter in script/build/scan-registry.mjs.",
      ].join("\n"),
    );
  }
  writeFileSync(resolve(buildDir, "_shared-registry.ts"), registryText, "utf-8");
  // The published map (component scan + declared public surface) is recorded
  // next to the registry so build.mjs (and the build gate test) can assert the
  // generated text covers every spec without a second, drifting scan. Kept as
  // output for backward compatibility; callers that can now import this module
  // also receive the same map as a return value.
  writeFileSync(
    resolve(buildDir, "registry-used-exports.json"),
    `${JSON.stringify(publishedExports, null, 2)}\n`,
    "utf-8",
  );
  return { publishedExports, lineCount: lines.length };
};

/** The human summary line for a completed scan, as pure data. Kept out of
 *  main so the output wording is unit-testable without capturing stdout. */
const registrySummary = (publishedExports, lineCount) =>
  `_shared-registry.ts written (${lineCount} lines, ${Object.keys(publishedExports).length} specs)`;

/** Run the registry scan for the current working tree. */
const main = (argv = process.argv.slice(2)) => {
  const { opts, help: wantsHelp, errors } = parseArgv(argv);
  if (wantsHelp) {
    console.log(usageText(SCAN_SPEC));
    return 0;
  }
  if (errors.length) {
    console.error(errors.join("\n"));
    console.error(usageText(SCAN_SPEC));
    return 1;
  }
  const paths = resolvePaths(opts);
  const { publishedExports, lineCount } = generateRegistry(paths.srcDir, paths.buildJs);
  if (!opts.silent) {
    console.log(registrySummary(publishedExports, lineCount));
  }
};

export {
  assertBarrelExports,
  collectExportSurface,
  collectExportedNames,
  componentUsedExports,
  foldNamespaceKeys,
  generateRegistry,
  main,
  mergePublicRuntimeExports,
  namespaceKeyOf,
  parseArgv,
  publicManifestProblems,
  publicPublishedProblems,
  registrySummary,
  registryUsedExports,
  resolvePaths,
};

// CLI entry point: `node script/build/scan-registry.mjs [--root <path>] [--silent]`.
// Guarded so importing this module (e.g. for tests) has no side effects.
runCli(main, import.meta.url);
