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
 * explicitly declared public runtime surface (PUBLIC_RUNTIME_EXPORTS) that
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
import { help, parseArgs } from "../args.mjs";
import { repoRoot, resolveJsRoot } from "./build-path.mjs";
import { canonicalSpec, scanSharedImports } from "./import-scan.mjs";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "fs";
import { dirname, resolve } from "path";
import { pathToFileURL } from "url";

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
/** @typedef {{usedExports: Record<string, string[]>, lineCount: number}} RegistryResult */

/** Parse CLI flags into data. No console writes, no process.exit, no argv
 *  read — the caller passes argv explicitly so this is unit-testable and an
 *  importing module's flags can never be consumed here.
 *  @param {string[]} argv
 *  @returns {ParsedOptions} */
const parseOptions = argv => {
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
const registryUsedExports = dir => {
  const { named, starUsed } = scanSharedImports(dir);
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

/** Bound on `export * from` chains before collectExportedNames stops recursing. */
const MAX_EXPORT_DEPTH = 16;

// `export { A, B as C } from "./mod.js"` — a named re-export clause.
const RE_EXPORT_NAMED_FROM = /export\s*\{([^}]*)\}\s*from\s*["']([^"']+)["']/g;
// `export * from "./mod.js"` — a star re-export clause.
const RE_EXPORT_STAR_FROM = /export\s*\*\s*from\s*["']([^"']+)["']/g;
// `export { A, B as C }` — a local re-export clause (no `from`).
const RE_EXPORT_NAMED_LOCAL = /export\s*\{([^}]*)\}/g;
// `export const X` / `export function X` / `export class X` — a direct export.
const RE_EXPORT_DECL =
  /export\s+(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/g;

/** Names an `export { ... }` clause makes importable: `A, B as C` → `A, C`
 *  (the `as` alias is the published name). A `default` alias publishes no
 *  named export, so it is dropped. */
const parseExportNames = list =>
  list
    .split(",")
    .map(part => {
      const trimmed = part.trim();
      if (!trimmed) return null;
      const asMatch = trimmed.match(/\s+as\s+([A-Za-z_$][\w$]*)$/);
      const name = asMatch ? asMatch[1] : trimmed;
      return name === "default" ? null : name;
    })
    .filter(Boolean);

/** Resolve a relative specifier in an `export * from` clause to an existing
 *  source file. `./mod.js` may live on disk as `mod.ts`; a bare specifier
 *  (an alias such as `#platform/dom.js`) is left to esbuild and returns null. */
const resolveModuleSpecifier = (dir, spec) => {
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
  for (const idx of [resolve(idxBase, "index.ts"), resolve(idxBase, "index.js")]) {
    if (existsSync(idx)) return idx;
  }
  return null;
};

/** Collect the named-export surface of a module file — every name importable
 *  via `import { X } from ...`. Reads the file, walks its `export` clauses
 *  (named-from, star-from, local named, and direct `const`/`function`/`class`),
 *  and resolves `export * from` targets recursively. `seen` guards cycles and
 *  `depth` bounds star chains, so a self-referential or unresolvable barrel
 *  reports the missing names rather than recursing forever. */
const collectExportedNames = (filePath, seen = new Set(), depth = 0) => {
  if (depth > MAX_EXPORT_DEPTH) return new Set();
  const abs = resolve(filePath);
  if (seen.has(abs)) return new Set();
  seen.add(abs);
  let source;
  try {
    source = readFileSync(abs, "utf-8");
  } catch {
    return new Set();
  }
  const names = new Set();
  const dir = dirname(abs);
  for (const m of source.matchAll(RE_EXPORT_NAMED_FROM)) {
    for (const n of parseExportNames(m[1])) names.add(n);
  }
  for (const m of source.matchAll(RE_EXPORT_STAR_FROM)) {
    const target = resolveModuleSpecifier(dir, m[1]);
    if (target) {
      for (const n of collectExportedNames(target, seen, depth + 1)) names.add(n);
    }
  }
  // Local `export { ... }` clauses (no `from`) after the `from` forms are
  // removed, so a clause that ends in `from "..."` is not counted twice.
  const withoutFrom = source.replace(RE_EXPORT_NAMED_FROM, "");
  for (const m of withoutFrom.matchAll(RE_EXPORT_NAMED_LOCAL)) {
    for (const n of parseExportNames(m[1])) names.add(n);
  }
  for (const m of source.matchAll(RE_EXPORT_DECL)) names.add(m[1]);
  return names;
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
 *  (script/build/global-namespace-plugin.mjs). */
const PUBLIC_RUNTIME_EXPORTS = {
  "platform/storage": {
    public: ["loadRecord", "removeRecord", "saveRecord", "scopedStorageKey"],
    internal: [],
  },
};

/** Merge the declared public runtime surface into a used-export map.
 *  @param {Record<string, string[]>} usedExports
 *  @returns {Record<string, string[]>} */
const mergePublicRuntimeExports = usedExports => {
  const merged = {};
  for (const [spec, names] of Object.entries(usedExports)) merged[spec] = [...names];
  for (const [spec, surface] of Object.entries(PUBLIC_RUNTIME_EXPORTS)) {
    if (surface.public.length === 0) continue;
    merged[spec] = [...new Set([...(merged[spec] || []), ...surface.public])].sort();
  }
  return merged;
};

/** Every mismatch between the declared public runtime surface and the source
 *  modules it names; empty means the declaration is complete and accurate.
 *  @param {string} srcDir
 *  @returns {string[]} */
const publicRuntimeProblems = srcDir => {
  const problems = [];
  for (const [spec, surface] of Object.entries(PUBLIC_RUNTIME_EXPORTS)) {
    const file = resolve(srcDir, `${spec}.ts`);
    if (!existsSync(file)) {
      problems.push(`${spec}: module is missing (${file})`);
      continue;
    }
    const exported = collectExportedNames(file);
    const classified = new Set([...surface.public, ...surface.internal]);
    for (const name of [...classified].sort()) {
      if (!exported.has(name)) {
        problems.push(`${spec}: "${name}" is classified but not exported`);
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
const emitNamespace = (
  lines,
  usedNames,
  scopeKey,
  registrationTarget,
  names,
  specifier,
) => {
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
/** @param {string} [srcDirParam]
 *  @param {string} [buildJsParam]
 *  @returns {RegistryResult} */
const generateRegistry = (srcDirParam, buildJsParam) => {
  const defaults = resolvePaths({ root: repoRoot(import.meta.url) });
  const sourceDir = srcDirParam ?? defaults.srcDir;
  const buildDir = buildJsParam ?? defaults.buildJs;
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

  const usedExports = componentUsedExports(resolve(sourceDir, "control"));
  const publicProblems = publicRuntimeProblems(sourceDir);
  if (publicProblems.length) {
    throw new Error(
      [
        "public runtime surface is out of sync with the source modules:",
        ...publicProblems.map(problem => `  - ${problem}`),
        "Update PUBLIC_RUNTIME_EXPORTS in script/build/scan-registry.mjs.",
      ].join("\n"),
    );
  }
  // What the runtime publishes: the component scan plus the declared public
  // surface. The loops below emit this map, so a public name is never dropped
  // just because no component imports it.
  const publishedExports = mergePublicRuntimeExports(usedExports);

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

  for (const sub of coreSubs) {
    const names = new Set(publishedExports[`core/${sub}`] || []);
    // A component import of `#core/<sub>/<file>.js` shims to the same
    // `foliplus.core.<sub>` namespace in global-namespace-plugin (its rule
    // keys on the first path segment), but canonicalSpec files it under
    // `core/<sub>/<file>` — a key this loop would never read, so the name
    // registered nothing and the shim resolved `undefined` at runtime.
    // Fold the file keys into the namespace; the generated import below
    // pulls from the sub's index.js,
    // so a name the barrel does not re-export fails the build loudly
    // instead of silently shimming to undefined.
    for (const key of Object.keys(publishedExports)) {
      if (key.startsWith(`core/${sub}/`)) {
        for (const n of publishedExports[key]) names.add(n);
      }
    }
    const sorted = [...names].sort();
    if (sorted.length === 0) continue;
    emitNamespace(
      lines,
      usedNames,
      `core_${sub}`,
      `core["${sub}"]`,
      sorted,
      `#core/${sub}/index.js`,
    );
  }

  for (const name of coreSingleFiles) {
    const names = publishedExports[`core/${name}`] || [];
    if (names.length === 0) continue;
    emitNamespace(
      lines,
      usedNames,
      `core_${name}`,
      `core["${name}"]`,
      names,
      `#core/${name}.js`,
    );
  }

  for (const name of commonModules) {
    const names = publishedExports[`platform/${name}`] || [];
    if (names.length === 0) continue;
    emitNamespace(
      lines,
      usedNames,
      `platform_${name}`,
      `platform["${name}"]`,
      names,
      `#platform/${name}.js`,
    );
  }

  for (const name of uiModules) {
    const names = publishedExports[`ui/${name}`] || [];
    if (names.length === 0) continue;
    emitNamespace(
      lines,
      usedNames,
      `ui_${name}`,
      `ui["${name}"]`,
      names,
      `#ui/${name}.js`,
    );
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
  const barrelNames = publishedExports["ui"] || [];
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
    emitNamespace(lines, usedNames, "ui", `ui`, barrelNames, "#ui/index.js");
  }

  const baseNames = publishedExports["foliplus/BaseControl"] || ["BaseControl"];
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
  }

  writeFileSync(resolve(buildDir, "_shared-registry.ts"), lines.join("\n"), "utf-8");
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
  return { usedExports: publishedExports, lineCount: lines.length };
};

/** The human summary line for a completed scan, as pure data. Kept out of
 *  main so the output wording is unit-testable without capturing stdout. */
const registrySummary = (usedExports, lineCount) =>
  `_shared-registry.ts written (${lineCount} lines, ${Object.keys(usedExports).length} specs)`;

/** Run the registry scan for the current working tree. */
const main = (argv = process.argv.slice(2)) => {
  const { opts, help: wantsHelp, errors } = parseOptions(argv);
  if (wantsHelp) {
    console.log(help(SCAN_SPEC));
    process.exit(0);
    return;
  }
  if (errors.length) {
    console.error(errors.join("\n"));
    console.error(help(SCAN_SPEC));
    process.exit(1);
    return;
  }
  const paths = resolvePaths(opts);
  const { usedExports, lineCount } = generateRegistry(paths.srcDir, paths.buildJs);
  if (!opts.silent) {
    console.log(registrySummary(usedExports, lineCount));
  }
};

export {
  assertBarrelExports,
  collectExportedNames,
  componentUsedExports,
  generateRegistry,
  main,
  parseOptions,
  registrySummary,
  registryUsedExports,
  resolvePaths,
};

// CLI entry point: `node script/build/scan-registry.mjs [--root <path>] [--silent]`.
// Guarded so importing this module (e.g. for tests) has no side effects.
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main();
}
