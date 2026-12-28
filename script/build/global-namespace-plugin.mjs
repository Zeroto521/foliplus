// script/build/global-namespace-plugin — externalizes shared modules to the runtime global, so no component bundle inlines a second copy
// Component bundles externalize shared-module imports to the global namespace
// exposed by foliplus-common.min.js:
//   - #platform/*  → window.foliplus.platform.<mod>
//   - #core/*    → window.foliplus.core.<sub>
//   - #foliplus/baseControl.js → window.foliplus.BaseControl
// Other #foliplus/* paths (a component's own const.js, icon.js,
// config-schema.js, LayerControl/*.js, …) resolve through esbuild's alias
// and bundle normally into the component — they are NOT externalized.
//
// The shared-spec regex is composed once in script/build/build-path.mjs so
// the plugin and the scanner cannot drift. The runtime entry (name ===
// "runtime") must NOT be externalized — it bundles the shared code.
//
// KEY OPTIMIZATION: Auto-scan component source for shared-module imports,
// then generate shims ONLY for the actually-imported names. Unused exports
// are never declared, so they cannot appear in the bundle. The scan itself
// lives in script/build/import-scan.mjs — the same engine
// script/build/scan-registry.mjs uses, so publishing and reading cannot drift.
import { SHARED_SPEC_REGEX_SOURCE, namespacePrefixRules } from "./build-path.mjs";
import {
  collectSources,
  scanSharedImports as scanSharedImportsEngine,
} from "./import-scan.mjs";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const DECL_RE =
  /export\s+(?:const|let|var|function|class|async\s+function)\s+([A-Za-z_$][\w$]*)/g;
const NAMED_RE = /export\s*\{([^}]+)\}/g;
const STAR_RE = /export\s*\*\s*from\s*["']([^"']+)["']/g;
const RE_EXPORT_RE = /export\s*\{([^}]+)\}\s*from\s*["']([^"']+)["']/g;

/** Parse a comma-separated export list, returning value export names (respects
 *  as) and dropping type-only entries. `type` is a modifier (`type A`,
 *  `type A as B`), never a prefix — `export { typeFoo }` is a real identifier
 *  and survives. A shim declares each name as a runtime `const`, so a
 *  type-only name must never reach it. */
const exportNames = list =>
  list
    .split(",")
    .map(part => {
      const trimmed = part.trim();
      if (/^type\s+/.test(trimmed)) return null;
      const m = trimmed.match(/^(.+?)\s+as\s+(.+)$/);
      return m ? m[2].trim() : trimmed;
    })
    .filter(Boolean);

const exportCache = new Map();

const collectExports = (filePath, seen = new Set(), depth = 0) => {
  const srcPath = existsSync(filePath) ? filePath : filePath.replace(/\.js$/, ".ts");
  if (depth > 6 || seen.has(srcPath) || !existsSync(srcPath)) return [];
  if (exportCache.has(srcPath)) return exportCache.get(srcPath);
  seen.add(srcPath);
  const src = readFileSync(srcPath, "utf-8");
  const names = new Set();
  let m;
  while ((m = DECL_RE.exec(src))) names.add(m[1]);
  while ((m = NAMED_RE.exec(src))) exportNames(m[1]).forEach(n => names.add(n));
  while ((m = STAR_RE.exec(src))) {
    const sub = resolve(dirname(srcPath), m[1]);
    for (const n of collectExports(sub, seen, depth + 1)) names.add(n);
  }
  while ((m = RE_EXPORT_RE.exec(src))) {
    const sub = resolve(dirname(srcPath), m[2]);
    exportNames(m[1]).forEach(n => names.add(n));
    for (const n of collectExports(sub, seen, depth + 1)) names.add(n);
  }
  const result = [...names];
  exportCache.set(srcPath, result);
  return result;
};

/** Map a canonical spec (`core/overlay/hint`, `platform/log`, `BaseControl`) to its
 *  runtime-relative dotted form — the string the shared runtime registers
 *  under on `window.foliplus`. Shared between the shim generator (which
 *  prefixes `foliplus.` for the global lookup) and the build script (which
 *  records declared deps in `manifest.json`) so the two stay in sync.
 *
 *  Every `core/<sub>/<file>` deep path follows the "first path segment"
 *  rule and lands on `core.<sub>` — the same namespace scan-registry folds
 *  the sub's used exports into (the barrel-backed `foliplus.core.<sub>`),
 *  so a shim never reads a flattened `core.<last>` that nobody publishes.
 *  `platform.<sub>` follows the same rule; `BaseControl` (i.e.
 *  `#foliplus/baseControl.js`) is a bare top-level export.
 *
 *  When the canonical form still carries a `#` — which only happens for the
 *  deleted `core/index.ts` barrel — it is returned as-is so
 *  `sharedGlobalNamespace` produces an invalid JS identifier in the shim
 *  name. The build fails loudly rather than shipping a stale artifact. */
// Same-name collision guard lives upstream in scan-registry.mjs, which
// canonicalizes every shared module to the flat key (platform.<name> /
// ui.<name>) before this plugin sees the spec. Two subdirectory modules with
// the same last segment would have collided there and aborted the build, so
// no per-spec fallback is needed here — the registry is the single source of
// the flat-key contract, and this mapping trusts it.
const runtimeTarget = spec => {
  if (spec.startsWith("#")) return spec;
  if (spec.startsWith("platform/")) return `platform.${spec.split("/").at(-1)}`;
  if (spec.startsWith("ui/")) {
    const last = spec.split("/").at(-1);
    // The ui barrel (ui/index) is the package __init__: its names publish on
    // the flat foliplus.ui root, so the shim reads foliplus.ui (not ui.index).
    return last === "index" ? "ui" : `ui.${last}`;
  }
  if (spec.startsWith("core/")) {
    const sub = spec.split("/")[1];
    return sub === "index" ? `#${spec}` : `core.${sub}`;
  }
  // The base control keeps its public publish key (`window.foliplus.BaseControl`)
  // even though the source file is lower-camelCase (`#foliplus/baseControl.js`
  // → spec `foliplus/baseControl`). The class name is the contract; the module
  // path is an implementation detail. Without this, the spec's last segment
  // (`baseControl`) would be read off the global as `foliplus.baseControl`.
  if (spec === "foliplus/baseControl") return "BaseControl";
  if (spec.startsWith("foliplus/")) return spec.slice("foliplus/".length);
  return spec;
};

/** Map a shared-module specifier to the global namespace holding its exports:
 *  `#core/<sub>` → `foliplus.core.<sub>`, `#platform/<mod>` →
 *  `foliplus.platform.<mod>`, `#ui/<mod>` → `foliplus.ui` (the ui barrel) or
 *  `foliplus.ui.<mod>`, and `#foliplus/baseControl.js` → `foliplus.BaseControl`.
 *  The shim generated below reads exactly this string, so a wrong value makes
 *  the import resolve to `undefined` at runtime while the build still prints
 *  a tick for it.
 *
 *  The mapping itself lives in `runtimeTarget` above — this wrapper just
 *  strips the `#` prefix and `.js` extension, then prefixes `foliplus.`.
 *  Keeping the two in one file (and one helper) means a new shared module
 *  can only be misrouted in one place. `test/js/script/build/
 *  global-namespace-plugin.test.ts` walks the directory and fails on any
 *  entry that does not parse.
 *
 *  The `core/index` fall-through (see `runtimeTarget`) returns the leading
 *  `#` intact, which is what keeps `var foliplus_common_#core/index_shim = …`
 *  from ever being a valid declaration — the barrel is dead code, and this
 *  failure mode is intentional.
 *
 *  `component` and `mode` are NOT exceptions. runtime publishes them under
 *  `foliplus.core` (the `foliplus.core.component = …` lines) and the general
 *  rule returns byte-for-byte what their former manual entries did, which is
 *  why those entries were deleted.
 */
const sharedGlobalNamespace = spec => {
  // `core/index` is handled inside `runtimeTarget` (it returns a `#`-prefixed
  // form so the shim declaration is invalid JS and the build fails loudly).
  const canonical = spec.replace(/^#/, "").replace(/\.js$/, "");
  return `foliplus.${runtimeTarget(canonical)}`;
};

/** Engine-backed scan, in the shape this plugin has always consumed:
 *  `{ used, starUsed }` keyed by the RAW specifier, because `onLoad` receives
 *  exactly what esbuild resolved. `collectSources` is re-exported verbatim
 *  from script/build/import-scan.mjs. */
const scanSharedImports = dir => {
  const { named, starUsed } = scanSharedImportsEngine(dir);
  return { used: named, starUsed };
};

/** Create the plugin for a given source root. */
const globalNamespacePlugin = sourceRoot => ({
  name: "foliplus-global-namespace",
  setup(build) {
    // Pre-scan: discover which shared-module exports are actually imported.
    const entry = build.initialOptions.entryPoints
      ? Array.isArray(build.initialOptions.entryPoints)
        ? build.initialOptions.entryPoints[0]
        : build.initialOptions.entryPoints
      : null;
    const scanDir = entry ? dirname(entry) : null;
    let usedExports = new Map();
    let starUsed = new Map();
    if (scanDir) {
      const result = scanSharedImports(scanDir);
      usedExports = result.used;
      starUsed = result.starUsed;
    }

    build.onResolve(
      { filter: new RegExp(`^(${SHARED_SPEC_REGEX_SOURCE})$`) },
      args => ({
        path: args.path,
        namespace: "foliplus-shared",
      }),
    );
    build.onLoad({ filter: /.*/, namespace: "foliplus-shared" }, args => {
      const spec = args.path;
      const rel = Object.entries(namespacePrefixRules())
        .reduce(
          (acc, [prefix, dir]) => acc.replace(new RegExp(`^#${prefix}/`), dir),
          spec,
        )
        .replace(/^#foliplus\//, "");
      const sourcePath = resolve(sourceRoot, rel);
      const ns = sharedGlobalNamespace(spec);

      // Which exports to shim:
      // - Star-imported with known usage: include only used props (auto-analysis)
      // - Named-imported: include only those names (auto-analysis)
      // - Unknown (e.g. dynamic import): fall back to all exports
      // Merge named + star imports — a module can be consumed both ways.
      const merged = new Set();
      if (usedExports.has(spec)) usedExports.get(spec).forEach(n => merged.add(n));
      if (starUsed.has(spec)) starUsed.get(spec).forEach(n => merged.add(n));
      const namesToShim = merged.size > 0 ? [...merged] : collectExports(sourcePath);

      if (namesToShim.length === 0) return { contents: "", loader: "js" };

      const shimName = `${ns.replace(/\./g, "_")}_shim`;
      const shimDecl = `var ${shimName} = globalThis.${ns};`;
      const lines = namesToShim.map(n => {
        // foliplus.BaseControl is the class itself (flat publish), so the shim
        // re-exports the value directly rather than indexing a property.
        if (ns === "foliplus.BaseControl" && n === "BaseControl") {
          return `export const ${n} = ${shimName};`;
        }
        return `export const ${n} = ${shimName}["${n}"];`;
      });
      lines.unshift(shimDecl);
      return { contents: lines.join("\n"), loader: "js" };
    });
  },
});

export {
  collectExports,
  collectSources,
  exportNames,
  globalNamespacePlugin,
  runtimeTarget,
  scanSharedImports,
  sharedGlobalNamespace,
};
