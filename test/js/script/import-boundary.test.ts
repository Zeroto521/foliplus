import {
  JS_ROOT,
  RELATIVE_RE,
  REPO_ROOT,
  aliasForTarget,
  canonical,
  readRealImports,
  resolveRelative,
  sourceOf,
  walkOnce,
} from "./import-boundary.scan.js";
import { existsSync } from "fs";
import { dirname, join, relative, resolve } from "path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
// The bottom tier's directory is not re-spelled here: it must equal the
// shared-module prefixes build-path derives from ALIAS_TO_REL, so a tier
// rename lands in build-path and this test's TIER stays honest (red here
// until TIER follows).
import { SHARED_MODULE_PREFIXES } from "#script/build/build-path.mjs";

// Import-boundary rules for the production JS tree (foliplus/js).
//
// Four layers, one direction: platform -> ui -> core -> control/<Feature>. A
// layer may import itself and the layers below it, never the ones above.
//   - platform (today "platform/"): host primitives only — DOM, storage,
//     fetch, locale, cssvar, rafLoop, fullscreen. No product semantics.
//   - ui: foliplus chrome — appearance primitives (panelChrome, icon,
//     panelClassName, canvasLabel) plus the stateful interaction
//     primitives (dropdown, listbox, schemePicker, form, slider, placement).
//     It MUST NOT import core: chrome cannot know the layer domain.
//   - core: domain logic and assembly. It MAY import ui — core composes
//     widgets (leaflet/panel, filter/folder) and that is the whole
//     reason ui sits below core. core MUST NOT import control.
//   - control/<Feature>: depends on every layer plus its OWN #control alias.
//
// The #control/* alias namespaces component code. A component may only import
// its own namespace (#control/<Name>/... or #foliplus/control/<Name>/...);
// it must never import another component's namespace, and no non-control
// layer may reach into #control/* at all.
//
// Cross-boundary imports that predate this test are listed in ALLOWED (a
// documented whitelist, same shape as the rowView/decoupling guards). Any
// import not covered by its layer's allowance fails this test, so a new
// upward dependency is caught at authoring time.
//
// The tier table below is the single place the layer names live: Step 2
// renames the bottom tier from "platform/" (was "common/") by editing TIER
// (directory and alias in one entry) and the rules/tests follow.
const TEST_JS_ROOT = resolve(REPO_ROOT, "test/js");

// ── Layer classification ──────────────────────────────────────
// TIER maps each tier to its directory AND its #alias segment. Step 2 renames
// the bottom tier (common -> platform) by changing this one value.
// The directories must equal the shared-module prefixes build-path derives
// from ALIAS_TO_REL (asserted below), so a tier rename in build-path lands
// here automatically and this test cannot police a directory the build no
// longer has. The three tier NAMES are the stable identifiers of the
// boundary matrix itself and are NOT derived — they are the matrix's own
// vocabulary, and deriving them positionally from a filtered list (which
// drops #control/#foliplus) would silently reorder ui/core.
const TIER = { platform: "platform", ui: "ui", core: "core" } as const;
type Tier = keyof typeof TIER;
// Single-source: the bottom tier's directory must be the one build-path
// derives. If they diverge (a rename applied here but not in build-path, or
// vice versa) the boundary matrix would police a tier the build no longer
// has. Change ALIAS_TO_REL in build-path first, then this TIER value.
const TIER_DIRS = Object.values(TIER).sort();
const SHARED_PREFIX_DIRS = [...SHARED_MODULE_PREFIXES].sort();
expect(TIER_DIRS).toEqual(SHARED_PREFIX_DIRS);
type Layer = Tier | "control" | "root";

// Allowed dependencies per tier: itself plus everything below it. ui never
// lists #core — chrome must not reach the domain. core lists #ui — the
// composition direction this matrix exists to protect.
const TIER_DEPS: Record<Tier, readonly string[]> = {
  platform: [`#${TIER.platform}/`],
  ui: [`#${TIER.platform}/`, `#${TIER.ui}/`],
  core: [`#${TIER.platform}/`, `#${TIER.ui}/`, `#${TIER.core}/`],
};

const layerOf = (rel: string): Layer => {
  if (rel.startsWith(`foliplus/js/${TIER.platform}/`)) return "platform";
  if (rel.startsWith(`foliplus/js/${TIER.ui}/`)) return "ui";
  if (rel.startsWith(`foliplus/js/${TIER.core}/`)) return "core";
  if (rel.startsWith("foliplus/js/control/")) return "control";
  return "root";
};

const componentOf = (rel: string): string | null => {
  const m = rel.match(/^foliplus\/js\/control\/([A-Za-z0-9]+)\//);
  return m ? m[1] : null;
};

// (The old core/leaflet-only #ui exception is gone: every core module may use ui.)

// The four spellings of an import edge: `from "..."` (static imports and
// re-exports), `import "..."` (side-effect, no binding), `import("...")`
// (dynamic, resolved at call time, possibly across lines) and
// `import x = require("...")` (import-equals). The last three used to be
// invisible here, so a deep core/layer import written that way bypassed the
// boundary matrix; the section 14.3 barrel rule pins them all.
const IMPORT_RE =
  /(?:from[ ]*["'][^"']+["']|import\s*\(\s*["'][^"']+["']\s*\)|import\s+[\w$]+\s*=\s*require\s*\(\s*["'][^"']+["']\s*\)|import\s+["'][^"']+["'])/g;
// A relative specifier ("./x.js", "../y.js") is the second spelling of an
// import edge. It is kept here, not dropped: the tier rules must judge it the
// same way they judge a "#" alias, or a relative import silently bypasses the
// boundary matrix (the pre-tightening behaviour).
/** The quoted specifier inside one IMPORT_RE match, whatever its wrapper. */
const specifierOf = (raw: string): string | null => {
  const open = raw.search(/["']/);
  if (open < 0) return null;
  const quote = raw[open];
  const close = raw.indexOf(quote, open + 1);
  return close < 0 ? null : raw.slice(open + 1, close);
};
const readImports = (src: string): Set<string> => {
  const out = new Set<string>();
  let m: RegExpExecArray | null;
  IMPORT_RE.lastIndex = 0;
  while ((m = IMPORT_RE.exec(src))) {
    const spec = specifierOf(m[0]);
    if (spec && (spec.startsWith("#") || RELATIVE_RE.test(spec))) out.add(spec);
  }
  return out;
};

// Real-import scanner: matches ONLY actual `import ... from "#..."`
// declarations, never `from "..."` strings inside other string/template
// literals (fixtures) or comments. The existing IMPORT_RE/readImports catches
// the latter and would false-positive on build-tooling fixtures that embed
// #core paths as DATA (global-namespace-plugin, scan-registry).
// ── Whitelist: documented cross-boundary imports ──────────────
// Each entry names the file (relative to foliplus/js/), the import
// specifier, and why it is allowed. A new cross-boundary import must be
// added here with its reason, or this test goes red.
const ALLOWED: ReadonlyArray<{
  file: string;
  spec: string;
  reason: string;
}> = [
  // Type-only config-schema imports: the schema is the shared contract
  // between Python and JS, and these are erased at compile time.
  {
    file: "platform/format.ts",
    spec: "#foliplus/config-schema.js",
    reason: "type-only NumberStyle contract, erased at compile time",
  },
  {
    file: "core/geocode/geocoder.ts",
    spec: "#foliplus/config-schema.js",
    reason: "type-only ProviderConfig contract, erased at compile time",
  },
  {
    file: "core/geocode/registry.ts",
    spec: "#foliplus/config-schema.js",
    reason: "type-only ProviderConfig contract, erased at compile time",
  },
  {
    file: "core/geocode/providerConfig.ts",
    spec: "#foliplus/config-schema.js",
    reason: "type-only ProviderConfig contract, erased at compile time",
  },
  {
    file: "core/layer/intent.ts",
    spec: "#foliplus/config-schema.js",
    reason: "type-only NumberStyle contract, erased at compile time",
  },
  {
    file: "core/layer/query/type.ts",
    spec: "#foliplus/config-schema.js",
    reason: "type-only NumberStyle contract, erased at compile time",
  },
  {
    file: "core/layer/resolve/dimension/label.ts",
    spec: "#foliplus/config-schema.js",
    reason: "type-only NumberStyle contract, erased at compile time",
  },
  {
    file: "core/lifecycle/defineControl.ts",
    spec: "#foliplus/BaseControl.js",
    reason: "BaseControl is the shared base class (see SHARED_MODULE_EXACTS)",
  },
  {
    file: "runtime/index.ts",
    spec: "#foliplus/BaseControl.js",
    reason: "runtime bootstrap imports the shared base class",
  },
  {
    file: "type/global.d.ts",
    spec: "#foliplus/config-schema.js",
    reason: "global type declaration reuses the config schema",
  },
  // The v6 clean contract keeps the row projection types off the tier barrel,
  // so the owner modules are the only legal entry for internal consumers.
  {
    file: "control/LayerControl/controller.ts",
    spec: "#core/layer/resolve/view.js",
    reason: "type-only OrderView; the resolve owner module is the only entry",
  },
  {
    file: "control/LayerControl/ui/index.ts",
    spec: "#core/layer/resolve/view.js",
    reason: "type-only OrderView; the resolve owner module is the only entry",
  },
  {
    file: "control/LayerControl/ui/listPanel/list.ts",
    spec: "#core/layer/resolve/view.js",
    reason: "type-only ProjectedEntry; the resolve owner module is the only entry",
  },
  {
    file: "control/LayerControl/ui/listPanel/rowFrame.ts",
    spec: "#core/layer/resolve/view.js",
    reason: "type-only ProjectedEntry; the resolve owner module is the only entry",
  },
  {
    file: "control/LayerControl/ui/listPanel/rowModel.ts",
    spec: "#core/layer/resolve/view.js",
    reason:
      "type-only OrderView/ProjectedEntry; the resolve owner module is the only entry",
  },
  {
    file: "control/LayerControl/domain/filterHost.ts",
    spec: "#core/layer/model/layer.js",
    reason: "type-only LabelAwareLayer; the model owner module is the only entry",
  },
  {
    file: "control/LayerControl/domain/queryWalk.ts",
    spec: "#core/layer/model/layer.js",
    reason: "type-only LabelAwareLayer; the model owner module is the only entry",
  },
];

// Test-side exemptions for the test/js barrel rule. Each entry names the
// test file (relative to test/js/), the #core deep specifier it keeps, and
// why the barrel cannot be used. The barrel rule for test/js is otherwise
// absolute: a test importing a core cluster module MUST use the cluster
// barrel (#core/<cluster>/index.js).
//
// Three classes of exception exist, all structural:
//  1. paths-as-data files (script/build/build-path.test.ts, import-boundary.test.ts)
//     CONSTRUCT and ASSERT #core path strings as data, so a real-import scan of
//     their source is meaningless; they are exempt at the FILE level.
//  2. vi.spyOn/vi.mock targets — an ESM live binding is NOT shared by a barrel
//     re-export, so the spy namespace MUST be the exact module production imports.
//  3. A pure module deliberately kept out of the public barrel: its own test is
//     the sole test consumer and must import that module.
/** The symbols each retired G3 barrel re-export carried, by deep module. */
const G3_RETIRED_SYMBOLS: Readonly<Record<string, string>> = {
  "#core/layer/runtime/capabilityProbe.js":
    "FILL_OPT_IN, hasFillLeaf, hasRadiusLeaf and hasSetStyleLeaf",
  "#core/layer/runtime/presence.js": "AppliedProjection",
  "#core/layer/model/folderName.js": "folderDisplayName",
  "#core/layer/resolve/view.js": "OrderView and ProjectedEntry",
};

/** Exact file+spec pairs that lost their barrel path in G3. */
const G3_RETIRED: ReadonlyArray<readonly [string, string]> = [
  ["filter-store.fixture.ts", "#core/layer/model/persist.js"],
  [
    "control/LayerControl/ui/style/pin.test.ts",
    "#core/layer/runtime/capabilityProbe.js",
  ],
  [
    "core/layer/runtime/capabilityProbe.test.ts",
    "#core/layer/runtime/capabilityProbe.js",
  ],
  ["core/layer/model/folderName.test.ts", "#core/layer/model/folderName.js"],
  // The v6 clean contract keeps OrderView/ProjectedEntry internal, so the
  // resolve owner module is the only legal entry for these row fixtures.
  [
    "control/LayerControl/ui/listPanel/rowModel.fixture.ts",
    "#core/layer/resolve/view.js",
  ],
  ["control/LayerControl/ui/listPanel/rowModel.test.ts", "#core/layer/resolve/view.js"],
  ["core/layer/command/apply.properties.test.ts", "#core/layer/resolve/view.js"],
  ["core/layer/command/apply.test.ts", "#core/layer/resolve/view.js"],
  ["core/layer/command/dispatch.rejections.test.ts", "#core/layer/resolve/view.js"],
  ["core/layer/command/dispatch.test.ts", "#core/layer/resolve/view.js"],
  ["core/layer/command/effect.test.ts", "#core/layer/resolve/view.js"],
  ["core/layer/resolve/aggregate.test.ts", "#core/layer/resolve/view.js"],
  ["core/layer/resolve/view.immutability.test.ts", "#core/layer/resolve/view.js"],
];

const TEST_JS_ALLOWED: ReadonlyArray<{
  file: string;
  spec: string;
  reason: string;
}> = [
  {
    file: "core/layer/runtime/filterRuntime.test.ts",
    spec: "#core/layer/runtime/filterRuntime.js",
    reason:
      "own test of the internal filter runtime; the public LayerAPI has no direct handle to this module and tests reach it through the reviewed internal entry",
  },
  {
    file: "core/layer/runtime/filterStore.test.ts",
    spec: "#core/layer/runtime/filterStore.js",
    reason:
      "unit test of the internal store implementation; the store is deliberately absent from the public barrel after v7",
  },
  {
    file: "core/layer/filterDoc.test.ts",
    spec: "#core/layer/filterDoc.js",
    reason:
      "unit test of the filter segment writer; it is internal plumbing behind the core filter face, so the public barrel does not export it",
  },
  {
    file: "filter-store.fixture.ts",
    spec: "#core/layer/runtime/filterRuntime.js",
    reason:
      "shared test fixture binds the per-map filter runtime adapter and a runtime-backed test LayerAPI face; the internal entry is not public by design",
  },
  {
    file: "control/HeatmapControl/index.test.ts",
    spec: "#core/layer/runtime/filterRuntime.js",
    reason:
      "entry-level teardown test drives the manager's public LayerAPI face through a runtime-backed test map and inspects the raw per-map store for host-release assertions",
  },
  {
    file: "control/MeasureControl/manager/index.persistence.test.ts",
    spec: "#core/layer/runtime/filterRuntime.js",
    reason:
      "standalone in-memory boundary test wraps the test map's LayerAPI filter slot over the internal runtime without a LayerControl registry",
  },
  {
    file: "core/layer/resolve/filterEval.test.ts",
    spec: "#core/layer/snapshot.js",
    reason:
      "type-only fixtures for the pure filter evaluator; internal snapshot types stay off the public barrel, and the owner module is stable across the Heatmap migration",
  },
  {
    file: "core/layer/command/effect.test.ts",
    spec: "#core/layer/command/effect.js",
    reason:
      "helper deliberately kept out of the public barrel; own test is sole test consumer",
  },
  {
    file: "core/layer/command/presenceState.test.ts",
    spec: "#core/layer/command/presenceState.js",
    reason:
      "presence table is deliberately kept out of the cluster barrel: its production consumers are the command modules that import it relatively, so a barrel re-export would be dead; its own test is the sole direct consumer",
  },
  {
    file: "core/layer/runtime/layerLookup.test.ts",
    spec: "#core/layer/runtime/layerLookup.js",
    reason:
      "per-map lookup bridge deliberately kept out of the cluster barrel: its production consumers import it relatively, so a barrel re-export would be dead; its own test is the sole direct consumer",
  },
  {
    file: "core/layer/runtime/capabilityQuery.test.ts",
    spec: "#core/layer/runtime/layerLookup.js",
    reason:
      "the capability query test seeds the per-map lookup exactly as the registry does, and the bridge stays out of the barrel because a re-export would be dead",
  },
  // The three helpers below are deliberately kept out of their cluster
  // barrel after the dead-export burn-down: importing the barrel would defeat
  // the point of the split, so their own tests are the sole test consumer.
  {
    file: "core/geocode/providerConfig.test.ts",
    spec: "#core/geocode/providerConfig.js",
    reason:
      "helper deliberately kept out of the public barrel; own test is sole test consumer",
  },
  {
    file: "core/interaction/pageHub.test.ts",
    spec: "#core/interaction/pageHub.js",
    reason:
      "page hub is an internal collaborator of InteractionManager, deliberately kept out of the cluster barrel; its own test is the sole direct consumer",
  },
  {
    file: "core/label/hide.test.ts",
    spec: "#core/label/hide.js",
    reason:
      "helper deliberately kept out of the public barrel; own test is sole test consumer",
  },
  {
    file: "core/label/labelCollision.test.ts",
    spec: "#core/label/hide.js",
    reason:
      "helper deliberately kept out of the public barrel; labelCollision is its production consumer",
  },
  {
    file: "core/layer/runtime/layerSurface.materialize.test.ts",
    spec: "#core/layer/runtime/capabilityProbe.js",
    reason:
      "vi.spyOn target namespace must match the prod module's direct import (ESM live binding; a barrel re-export does not share it)",
  },
  {
    file: "core/layer/runtime/layerSurface.test.ts",
    spec: "#core/layer/runtime/carrier.js",
    reason:
      "vi.spyOn target namespace must match the prod module's direct import (ESM live binding; a barrel re-export does not share it)",
  },
  {
    file: "core/layer/runtime/walkLeaf.test.ts",
    spec: "#core/layer/runtime/walkLeaf.js",
    reason:
      "childrenOf is an internal helper of the walk API, deliberately kept out of the cluster barrel after the dead-export burn-down; its own test is the sole test consumer",
  },
  {
    file: "core/layer/runtime/layerSurface.materialize.test.ts",
    spec: "#core/layer/runtime/carrier.js",
    reason:
      "vi.spyOn target namespace must match the prod module's direct import (ESM live binding; a barrel re-export does not share it)",
  },
  // G3 retired these #core/layer barrel re-exports (dead_barrel_export baseline
  // -12, cap 98), so the tests that exercise the modules have no barrel path
  // left. Exact file+spec rows only: no file-level exemption, and the rule is
  // not widened to "any deep import is fine when the barrel has no export".
  ...G3_RETIRED.map(([file, spec]) => ({
    file,
    spec,
    reason: `G3 retired the #core/layer barrel re-export of ${G3_RETIRED_SYMBOLS[spec]}; the deep module is the only legal entry, and this file exercises its own contract`,
  })),
];

// Files exempt from the test/js barrel rule at the FILE level (paths-as-data).
const TEST_JS_FILE_EXEMPT = new Set([
  "script/build/build-path.test.ts",
  "script/import-boundary.test.ts",
]);

// Map a test file rel (test/js/...) to its exempt #core deep specs, keyed by
// the file-relative path minus the "test/js/" prefix.
const testJsAllowedFor = (rel: string): Map<string, string> => {
  const key = rel.replace(/^test\/js\//, "");
  const map = new Map<string, string>();
  for (const a of TEST_JS_ALLOWED) {
    if (a.file === key) map.set(a.spec, a.reason);
  }
  return map;
};

// The set of allowed specs for a given file, keyed by file rel path.
const allowedFor = (rel: string): Map<string, string> => {
  const key = rel.replace(/^foliplus\/js\//, "");
  const map = new Map<string, string>();
  for (const a of ALLOWED) {
    if (a.file === key) map.set(a.spec, a.reason);
  }
  return map;
};

// Resolve a #alias specifier to a repo-relative path (foliplus/js/...).
// Unknown/relative specs return null. "spec" must be a "#"-prefixed specifier.
const resolveTarget = (fromRel: string, spec: string): string | null => {
  // Same-directory or parent-relative already use "."/".." — not # aliases.
  if (!spec.startsWith("#")) return null;
  const canonicalSpec = canonical(spec);
  // #control/<Name>/... → foliplus/js/control/<Name>/...
  const control = canonicalSpec.match(/^#control\/([A-Za-z0-9]+)\/(.+)$/);
  if (control) return `foliplus/js/control/${control[1]}/${control[2]}`;
  // #platform/#ui/#core/#foliplus/<rest> → foliplus/js/<tier>/<rest>
  const tier = canonicalSpec.match(/^#(platform|ui|core|foliplus)\/(.+)$/);
  if (tier) {
    const rest = tier[2];
    // #foliplus/<x> maps directly under foliplus/js/.
    const base = tier[1] === "foliplus" ? "foliplus/js" : `foliplus/js/${tier[1]}`;
    return `${base}/${rest}`;
  }
  return null;
};

// The barrel rule: which imports must go through a tier barrel.
// ui/index.js and every core/<cluster>/index.js each own a namespace; a file
// outside the barrel's directory importing a module inside it must use the
// barrel.
//
// Same-cluster core imports (a core/<cluster> file importing #core/<cluster>/
// <mod>) stay deep by design — that is an internal leaf connection. A CORE
// file importing ANOTHER cluster must use that cluster's barrel.
//
// Cycle-safe leaf exceptions: a handful of core modules are cycle-reachable
// (mode.ts imports ../event/index.js + ../layer/index.js; layer/index imports
// walkLeaf; walkLeaf/filterStore/event re-export lifecycle leaves). They
// import the ZERO-DEP leaf units (leafletAdapter/mapApi) directly instead of
// the lifecycle barrel, which would close a module cycle. These are the only
// documented cross-cluster deep exceptions.
const CORE_CYCLE_LEAF_EXCEPTIONS = new Set([
  "#core/geo/coord.js",
  "#core/geocode/geocoder.js",
  "#core/layer/runtime/walkLeaf.js",
]);
const CORE_CLUSTER_RE = /^#core\/([A-Za-z0-9_]+)\//;

const barrelFor = (fromRel: string, canonicalSpec: string): string | null => {
  // The barrel's own re-exports are the barrel itself — never a violation.
  // ui barrel: a file in a DIFFERENT tier (or root/control) importing #ui/<mod>
  // (not index) must use the barrel. Same-tier ui files may import a ui module
  // directly — a same-tier leaf connection.
  if (
    canonicalSpec.startsWith("#ui/") &&
    !canonicalSpec.startsWith("#ui/index.js") &&
    layerOf(fromRel) !== "ui"
  ) {
    return "cross-tier ui import must go through #ui/index.js";
  }
  // Any core cluster barrel: a file outside core/<cluster>/ importing
  // #core/<cluster>/<mod> (not index) must use the cluster barrel.
  // Same-cluster core files (from core/<cluster>/) may import the module
  // directly — a same-cluster leaf connection.
  const coreMatch = CORE_CLUSTER_RE.exec(canonicalSpec);
  if (coreMatch && !canonicalSpec.startsWith("#core/index.js")) {
    const cluster = coreMatch[1];
    const isIndex = canonicalSpec.startsWith(`#core/${cluster}/index.js`);
    if (!isIndex && layerOf(fromRel) !== "core") {
      // External (ui/control/platform/runtime) — must use the barrel.
      return `cross-tier core import must go through #core/${cluster}/index.js`;
    }
    if (!isIndex && layerOf(fromRel) === "core") {
      // Core file importing another cluster's module — must use that cluster's
      // barrel, EXCEPT the documented cycle-safe leaf units.
      const fromCluster = /^foliplus\/js\/core\/([A-Za-z0-9_]+)\//.exec(fromRel);
      const same = fromCluster && fromCluster[1] === cluster;
      if (!same && !CORE_CYCLE_LEAF_EXCEPTIONS.has(canonicalSpec)) {
        return `cross-cluster core import must go through #core/${cluster}/index.js`;
      }
    }
  }
  return null;
};

// ── The rules ─────────────────────────────────────────────────
// Each violation is [file, spec, rule]. The test asserts none exist.
const judgeFile = (rel: string, src: string): Array<[string, string, string]> => {
  const problems: Array<[string, string, string]> = [];
  const layer = layerOf(rel);
  const comp = componentOf(rel);
  const imports = readImports(src);
  for (const rawSpec of imports) {
    let spec = rawSpec;
    if (!spec.startsWith("#")) {
      // A relative import is the other spelling of the same edge: resolve it
      // to the alias the matrix judges, so it cannot bypass a tier rule.
      const target = resolveRelative(rel, spec);
      const alias = target ? aliasForTarget(target) : null;
      if (!alias) {
        problems.push([
          rel.replace("foliplus/js/", ""),
          rawSpec,
          "relative import escapes foliplus/js",
        ]);
        continue;
      }
      spec = alias;
    }
    const allowed = allowedFor(rel);
    const reason = allowed.get(spec);
    if (reason) continue;

    const canonicalSpec = canonical(spec);

    // ── Rule 1: non-control layers must not reach into #control/* ──
    if (layer !== "control" && canonicalSpec.startsWith("#control/")) {
      problems.push([
        rel.replace("foliplus/js/", ""),
        spec,
        "non-control layer imports #control/*",
      ]);
      continue;
    }

    // ── Rule 2: a component imports only its own namespace ──
    if (layer === "control" && comp) {
      const target = canonicalSpec.match(/^#control\/([A-Za-z0-9]+)/);
      if (target && target[1] !== comp) {
        problems.push([
          rel.replace("foliplus/js/", ""),
          spec,
          `cross-component import (${comp} → ${target[1]})`,
        ]);
        continue;
      }
    }

    // ── Rule 3: layer direction — a tier imports itself and below only ──
    if (layer === "platform" || layer === "ui" || layer === "core") {
      const deps = TIER_DEPS[layer];
      if (!deps.some(prefix => canonicalSpec.startsWith(prefix))) {
        problems.push([
          rel.replace("foliplus/js/", ""),
          spec,
          `${layer} imports outside ${deps.join(" | ")}`,
        ]);
      }
    }

    // ── Rule 4: a same-directory import must be relative ("./x.js"), not an alias ──
    // Two files in the same directory must use a relative specifier: an alias
    // (e.g. #control/LayerControl/ui/focus/marqueeShape.js) that resolves to the
    // same directory adds a layer of indirection with no benefit, and lets the
    // directory be renamed without the call sites following.
    // Rule 4 judges the SPELLING, so it runs on genuinely "#" imports only:
    // a relative import translated above would otherwise be told to become
    // relative.
    if (rawSpec.startsWith("#")) {
      const fileDir = dirname(rel);
      const target = resolveTarget(rel, spec);
      if (target && dirname(target) === fileDir) {
        problems.push([
          rel.replace("foliplus/js/", ""),
          spec,
          "same-directory import must use a relative specifier",
        ]);
        continue;
      }
    }

    // ── Rule 5: a cross-tier import must go through the tier barrel ──
    // ui and core/layer each have an index.ts barrel. A file outside the
    // barrel's directory importing a module inside it must use the barrel
    // (e.g. #ui/index.js, #core/layer/index.js) — never the module path
    // directly — so the barrel owns the namespace shape and a module rename
    // does not ripple through call sites.
    const barrelRule = barrelFor(rel, canonicalSpec);
    if (barrelRule) {
      problems.push([rel.replace("foliplus/js/", ""), spec, barrelRule]);
      continue;
    }
  }
  return problems;
};

const collect = (): Array<[string, string, string]> => {
  const problems: Array<[string, string, string]> = [];
  for (const file of walkOnce(JS_ROOT)) {
    // Repo-relative path, /-separated. layerOf/componentOf/allowedFor all
    // key off this shape (e.g. "foliplus/js/control/LayerControl/ui/index.ts").
    const rel = file
      .slice(REPO_ROOT.length + 1)
      .split("\\")
      .join("/");
    problems.push(...judgeFile(rel, sourceOf(file)));
  }
  return problems;
};

/** Test seam: judge synthetic sources with the same production rules (the
 *  section 14.3 RED controls), so the teeth exercise the real rule path. */
const collectFrom = (
  sources: Record<string, string>,
): Array<[string, string, string]> =>
  Object.entries(sources).flatMap(([rel, src]) => judgeFile(rel, src));

/** Five assertions below filter the same production-tree scan; run it once. */
let collectedOnce: Array<[string, string, string]> | null = null;
const collectOnce = (): Array<[string, string, string]> =>
  (collectedOnce ??= collect());

// The test/js barrel rule: a test file importing a core cluster module must
// use the cluster barrel (#core/<cluster>/index.js), never the deep path.
// #platform deep imports are allowed by design (no tier barrel exists); the
// module surface is pinned below (PLATFORM_DEEP_ALLOWED).
// Exemptions are structural and documented above (TEST_JS_ALLOWED +
// TEST_JS_FILE_EXEMPT).
/** Judge one test source against its exempt deep specs. Pure over its inputs,
 *  so a mutated exemption map can be injected without touching the tree. */
const testBarrelViolations = (
  rel: string,
  src: string,
  allowed: ReadonlyMap<string, string>,
): Array<[string, number, string, string]> => {
  const problems: Array<[string, number, string, string]> = [];
  for (const im of readRealImports(src)) {
    const canonicalSpec = canonical(im.spec);
    if (!CORE_CLUSTER_RE.test(canonicalSpec)) continue;
    if (canonicalSpec.startsWith("#core/index.js")) continue;
    const cluster = CORE_CLUSTER_RE.exec(canonicalSpec)![1];
    if (canonicalSpec.startsWith(`#core/${cluster}/index.js`)) continue;
    if (im.spec.includes("?raw")) continue;
    const reason = allowed.get(canonical(im.spec));
    if (reason) continue;
    problems.push([
      rel.replace(/^test\/js\//, ""),
      im.line,
      im.spec,
      `must go through #core/${cluster}/index.js`,
    ]);
  }
  return problems;
};

const collectTestJs = (): Array<[string, number, string, string]> => {
  const problems: Array<[string, number, string, string]> = [];
  const files = walkOnce(TEST_JS_ROOT);
  for (const file of files) {
    const rel = file
      .slice(REPO_ROOT.length + 1)
      .split("\\")
      .join("/");
    if (TEST_JS_FILE_EXEMPT.has(rel.replace(/^test\/js\//, ""))) continue;
    const src = sourceOf(file);
    // Cheap prefilter: only a source whose raw text spells the core alias can
    // hold a `#core/<cluster>/...` specifier (the scanner keeps `#` imports
    // only, and `#foliplus/core/...` is the other spelling). Running the
    // character scanner over all 424 test sources is what made this the
    // slowest guard test in the suite under coverage.
    if (!src.includes("#core/") && !src.includes("#foliplus/core/")) continue;
    problems.push(...testBarrelViolations(rel, src, testJsAllowedFor(rel)));
  }
  return problems;
};

describe("JS import boundaries", () => {
  it("scans a non-trivial production tree", () => {
    expect(walkOnce(JS_ROOT).length).toBeGreaterThanOrEqual(80);
  });

  it("every #control import stays within the component's own namespace", () => {
    const violations = collectOnce();
    const control = violations.filter(
      v => v[2].includes("cross-component") || v[2].includes("#control/*"),
    );
    expect(control, control.map(v => v.join(" ")).join("\n")).toEqual([]);
  });

  it("no non-control layer (platform/ui/core/root) imports #control/*", () => {
    const violations = collectOnce().filter(
      v => v[2] === "non-control layer imports #control/*",
    );
    expect(violations, violations.map(v => v.join(" ")).join("\n")).toEqual([]);
  });

  // The generic persistence kernel is schema-agnostic shared infrastructure:
  // it must never depend on the layer domain or a control, or it stops being
  // reusable and creates a core/persistence -> core/layer -> core/persistence
  // cycle. The reverse direction (layer -> persistence) is the intended one.
  const isForbiddenKernelSpec = (spec: string): boolean =>
    spec.startsWith("#core/layer") ||
    spec.startsWith("#control/") ||
    /(^|\/)\.\.\/layer\//.test(spec) ||
    /(^|\/)\.\.\/(\.\.\/)?control\//.test(spec);

  const kernelBoundaryViolations = (
    sources: ReadonlyArray<readonly [string, string]>,
  ): string[] => {
    const violations: string[] = [];
    for (const [rel, src] of sources) {
      for (const spec of readImports(src)) {
        if (isForbiddenKernelSpec(spec)) violations.push(`${rel}: ${spec}`);
      }
    }
    return violations;
  };

  it("core/persistence imports neither the layer domain nor a control", () => {
    const files = walkOnce(join(JS_ROOT, "core/persistence"));
    // Empty-scan protection: a moved/renamed kernel directory must fail here,
    // not pass because there was nothing to scan.
    expect(files.length).toBeGreaterThanOrEqual(5);
    const violations = kernelBoundaryViolations(
      files.map(file => [relative(REPO_ROOT, file), sourceOf(file)] as const),
    );
    expect(violations, violations.join("\n")).toEqual([]);
  });

  it("the kernel layering guard is live (injected layer/control imports are RED)", () => {
    expect(
      kernelBoundaryViolations([
        ["injected.ts", 'import { x } from "#core/layer/runtime/filterStore.js";'],
        [
          "injected.ts",
          'import { y } from "../../control/LayerControl/controller.js";',
        ],
      ]),
    ).toEqual([
      "injected.ts: #core/layer/runtime/filterStore.js",
      "injected.ts: ../../control/LayerControl/controller.js",
    ]);
    expect(
      kernelBoundaryViolations([
        ["injected.ts", 'import { z } from "#core/persistence/record.js";'],
        ["injected.ts", 'import type { OrderDoc } from "#platform/storage.js";'],
      ]),
    ).toEqual([]);
  });

  it("tiers depend only downward (platform -> ui -> core)", () => {
    const violations = collectOnce().filter(v => v[2].includes(" imports outside "));
    expect(violations, violations.map(v => v.join(" ")).join("\n")).toEqual([]);
  });

  it("a same-directory import uses a relative specifier", () => {
    const violations = collectOnce().filter(
      v => v[2] === "same-directory import must use a relative specifier",
    );
    expect(violations, violations.map(v => v.join(" ")).join("\n")).toEqual([]);
  });

  it("a cross-tier import goes through the tier barrel (ui, core/layer)", () => {
    const violations = collectOnce().filter(v => v[2].includes("must go through"));
    expect(violations, violations.map(v => v.join(" ")).join("\n")).toEqual([]);
  });

  it("the tier-barrel rule is live, not vacuous (external consumers use the barrel)", () => {
    const files = walkOnce(JS_ROOT);
    const externalUi = files
      .map(f =>
        f
          .split("\\")
          .join("/")
          .replace(`${REPO_ROOT.split("\\").join("/")}/`, ""),
      )
      .filter(rel => !rel.startsWith("foliplus/js/ui/"))
      .filter(rel => sourceOf(join(REPO_ROOT, rel)).includes("#ui/index.js"));
    expect(externalUi.length).toBeGreaterThan(0);
  });

  it("core consumes the ui chrome layer (the allowance is live, not vacuous)", () => {
    // ui/ is the chrome layer; core assembles widgets with it (leaflet/panel,
    // filter/folder). If this drops to zero, either core stopped
    // composing chrome or the rule silently forbade a legitimate edge.
    const users = walkOnce(JS_ROOT)
      .filter(f => f.split("\\").join("/").includes("/js/core/"))
      .filter(f => sourceOf(f).includes("#ui/"));
    expect(users.length).toBeGreaterThan(0);
  });

  it("ui never imports core (chrome cannot know the domain)", () => {
    const offenders = walkOnce(JS_ROOT)
      .filter(f => f.split("\\").join("/").includes("/js/ui/"))
      .filter(f => {
        const src = sourceOf(f);
        return src.includes("#core/") || src.includes("#foliplus/core/");
      })
      .map(f =>
        f
          .split("\\")
          .join("/")
          .replace(`${REPO_ROOT.split("\\").join("/")}/`, ""),
      );
    expect(offenders).toEqual([]);
  });

  it("every tier directory exists (a half-done rename fails here)", () => {
    for (const dir of Object.values(TIER)) {
      expect(existsSync(join(JS_ROOT, dir)), `tier directory missing: ${dir}`).toBe(
        true,
      );
    }
  });

  it("whitelist entries are all still present (no dead allowances)", () => {
    // Every allowance must be exercised, or it quietly hides a future
    // regression. A dead entry means the import it documented disappeared.
    const files = walkOnce(JS_ROOT);
    const srcs = files.map(f => sourceOf(f));
    for (const a of ALLOWED) {
      const present = srcs.some(src => src.includes(a.spec));
      expect(present, `dead allowance: ${a.file} -> ${a.spec}`).toBe(true);
    }
  });
});

// The barrel rule must be live in BOTH directions: the positive guards above
// prove the tree is clean today, but a rule that never fired would silently
// drift. These synthetic cases pin the rule's teeth — a future violation
// must turn red, not pass.
// The test/js barrel rule must be live in BOTH directions: the positive scan
// proves the tree is clean today; the acceptance cases pin the teeth so a
// future violation turns red, not pass.
// ── Core cluster graph: no dependency cycle ──────────────────
/** Value-only module specifiers: a type-only import/export is erased at
 *  compile time, so it cannot close a runtime module cycle. */
const valueImportsOf = (fileName: string, src: string): string[] => {
  const sourceFile = ts.createSourceFile(
    fileName,
    src,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const out: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const spec = node.moduleSpecifier;
      if (!ts.isStringLiteral(spec)) return;
      if (clause === undefined) {
        out.push(spec.text); // side-effect import is a runtime edge
        return;
      }
      if (clause.isTypeOnly) return;
      const bindings = clause.namedBindings;
      const hasValueBinding =
        clause.name !== undefined ||
        (bindings !== undefined &&
          (ts.isNamespaceImport(bindings) ||
            (ts.isNamedImports(bindings) &&
              bindings.elements.some(element => !element.isTypeOnly))));
      if (hasValueBinding) out.push(spec.text);
      return;
    }
    if (ts.isExportDeclaration(node) && !node.isTypeOnly) {
      const spec = node.moduleSpecifier;
      if (spec && ts.isStringLiteral(spec)) out.push(spec.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return out;
};

// The per-import rules judge one edge at a time, so two clusters can depend
// on each other forever without a single violation. This graph includes
// barrel re-export edges (a re-export is a real module dependency).
type CoreClusterGraph = {
  files: number;
  nodes: string[];
  edges: Array<[string, string]>;
  cycles: string[][];
};

const coreClusterGraph = (sources: Record<string, string>): CoreClusterGraph => {
  let files = 0;
  const nodes = new Set<string>();
  const edges = new Set<string>();
  for (const [rel, src] of Object.entries(sources)) {
    const from = /^foliplus\/js\/core\/([A-Za-z0-9_]+)\//.exec(rel);
    if (!from) continue;
    files += 1;
    nodes.add(from[1]);
    for (const spec of valueImportsOf(rel, src)) {
      const target = spec.startsWith("#")
        ? resolveTarget(rel, spec)
        : resolveRelative(rel, spec);
      if (!target) continue;
      const to = /^foliplus\/js\/core\/([A-Za-z0-9_]+)\//.exec(target);
      if (!to || to[1] === from[1]) continue;
      nodes.add(to[1]);
      edges.add(`${from[1]}->${to[1]}`);
    }
  }
  const adjacency = new Map<string, string[]>();
  for (const edge of edges) {
    const [a, b] = edge.split("->");
    adjacency.set(a, [...(adjacency.get(a) ?? []), b]);
  }
  const cycles: string[][] = [];
  const state = new Map<string, "open" | "done">();
  const visit = (node: string, path: string[]): void => {
    if (state.get(node) === "open") {
      cycles.push([...path.slice(path.indexOf(node)), node]);
      return;
    }
    if (state.get(node) === "done") return;
    state.set(node, "open");
    for (const next of adjacency.get(node) ?? []) visit(next, [...path, node]);
    state.set(node, "done");
  };
  for (const node of [...nodes].sort()) visit(node, []);
  return {
    files,
    nodes: [...nodes].sort(),
    edges: [...edges].sort().map(e => e.split("->") as [string, string]),
    cycles,
  };
};

/** Pre-existing core cycles outside this slice. Key = sorted unique clusters.
 *  Both close through the documented zero-dep walkLeaf leaf exception; a
 *  cycle that disappears makes its entry stale, and a NEW cycle is a problem.
 *  geo <-> geocode is deliberately absent: S4 exists to remove it. */
const CORE_CLUSTER_CYCLE_ALLOWLIST: ReadonlyMap<string, string> = new Map([
  [
    "layer<->leaflet",
    "closes through the zero-dep walkLeaf leaf exception (leaflet -> layer) and the layer -> leaflet paint read; a separate slice owns it",
  ],
  [
    "layer<->value",
    "closes through the zero-dep walkLeaf leaf exception (value -> layer) and the layer -> value helpers; a separate slice owns it",
  ],
]);

const cycleKey = (cycle: string[]): string => [...new Set(cycle)].sort().join("<->");

/** Non-vacuity: an empty or tiny graph must not pass as "no cycle". */
const coreGraphProblems = (graph: CoreClusterGraph): string[] => {
  const problems: string[] = [];
  if (graph.files < 100) problems.push(`only ${graph.files} core files scanned`);
  if (graph.nodes.length < 5) problems.push(`only ${graph.nodes.length} core clusters`);
  if (graph.edges.length < 5) problems.push(`only ${graph.edges.length} cluster edges`);
  const found = new Set(graph.cycles.map(cycleKey));
  for (const cycle of graph.cycles) {
    if (!CORE_CLUSTER_CYCLE_ALLOWLIST.has(cycleKey(cycle))) {
      problems.push(`core cluster cycle: ${cycle.join(" -> ")}`);
    }
  }
  for (const key of CORE_CLUSTER_CYCLE_ALLOWLIST.keys()) {
    if (!found.has(key)) problems.push(`stale cycle allowlist entry: ${key}`);
  }
  return problems;
};

/** Cycle-leaf exceptions that no import exercises any more. */
const staleCycleExceptions = (
  exceptions: ReadonlySet<string>,
  importedSpecs: ReadonlySet<string>,
): string[] => [...exceptions].filter(spec => !importedSpecs.has(spec)).sort();

/** Every import spec resolved to its canonical alias (the exception spelling). */
const importedCanonicalSpecs = (sources: Record<string, string>): Set<string> => {
  const out = new Set<string>();
  for (const [rel, src] of Object.entries(sources)) {
    for (const spec of readImports(src)) {
      if (spec.startsWith("#")) {
        out.add(canonical(spec));
        continue;
      }
      const target = resolveRelative(rel, spec);
      const alias = target ? aliasForTarget(target) : null;
      if (alias) out.add(canonical(alias));
    }
  }
  return out;
};

const productionSourceMap = (): Record<string, string> =>
  Object.fromEntries(
    walkOnce(JS_ROOT).map(file => {
      const rel = file
        .slice(REPO_ROOT.length + 1)
        .split("\\")
        .join("/");
      return [rel, sourceOf(file)];
    }),
  );

describe("core cluster dependency graph has no cycle", () => {
  const sources = productionSourceMap();
  const graph = coreClusterGraph(sources);

  it("scans the real graph non-vacuously and finds no cycle", () => {
    expect(coreGraphProblems(graph)).toEqual([]);
  });

  it("keeps every cycle-leaf exception live (no stale exception)", () => {
    expect(
      staleCycleExceptions(CORE_CYCLE_LEAF_EXCEPTIONS, importedCanonicalSpecs(sources)),
    ).toEqual([]);
  });

  it("turns RED on the geo <-> geocode cycle (injected)", () => {
    const injected = {
      "foliplus/js/core/geo/index.ts":
        'export { pin } from "./pin.js"; import "#core/geocode/index.js";',
      "foliplus/js/core/geo/pin.ts":
        'import { reverseGeocode } from "#core/geocode/geocoder.js";',
      "foliplus/js/core/geocode/nominatim.ts":
        'import { toWgs84 } from "#core/geo/coord.js";',
    };
    expect(coreGraphProblems(coreClusterGraph(injected))).toContain(
      "core cluster cycle: geo -> geocode -> geo",
    );
  });

  it("turns RED on a renamed carrier, not only locationMarker (injected)", () => {
    const injected = {
      "foliplus/js/core/geo/index.ts": 'export { pin } from "./pin.js";',
      "foliplus/js/core/geo/pin.ts": 'import "#core/geocode/index.js";',
      "foliplus/js/core/geocode/index.ts": 'import "#core/geo/index.js";',
    };
    expect(coreClusterGraph(injected).cycles.length).toBeGreaterThan(0);
  });

  it("turns RED on an emptied graph (non-vacuity)", () => {
    expect(coreGraphProblems(coreClusterGraph({}))).not.toEqual([]);
  });

  it("turns RED on a stale exception (injected)", () => {
    expect(
      staleCycleExceptions(new Set(["#core/gone.js"]), new Set(["#core/kept.js"])),
    ).toEqual(["#core/gone.js"]);
  });
});

describe("test/js barrel rule", () => {
  it("scans a non-trivial test tree", () => {
    expect(walkOnce(TEST_JS_ROOT).length).toBeGreaterThanOrEqual(80);
  });

  // The one test that reads the whole test/js tree (424 files / 7.2 MB) and
  // runs the character scanner over the 224 sources that spell a core alias.
  // Measured: 648 ms single-file under coverage on an idle host, 15.44 s and
  // 19.70 s inside loaded full-suite runs — the 10 s default ceiling is host
  // load here, not a defect signal, so the budget carries the measured ceiling.
  // The assertions are unchanged.
  it("no test imports a core cluster module by deep path (real imports only)", () => {
    const violations = collectTestJs();
    expect(
      violations,
      violations.map(v => `${v[0]}:${v[1]} ${v[2]} ${v[3]}`).join("\n"),
    ).toEqual([]);
  }, 60_000);

  it("the exemption list is live, not stale (every entry is exercised)", () => {
    // A dead exemption means the import it documented disappeared; the
    // exemption then quietly hides a future regression.
    const srcs = walkOnce(TEST_JS_ROOT).map(f => sourceOf(f));
    for (const a of TEST_JS_ALLOWED) {
      const present = srcs.some(src => src.includes(a.spec));
      expect(present, `dead exemption: ${a.file} -> ${a.spec}`).toBe(true);
    }
  });

  it("turns RED when a G3 exemption is deleted or its spec drifts", () => {
    // Teeth for the exemption table: the real source judged with a mutated
    // map must report the barrel suggestion, so a deleted row or a spec typo
    // cannot hide a regression.
    const rel = "test/js/core/layer/command/presenceState.test.ts";
    const src = sourceOf(resolve(REPO_ROOT, rel));
    const exact = testJsAllowedFor(rel);
    expect(testBarrelViolations(rel, src, exact)).toEqual([]);
    const deleted = new Map(exact);
    deleted.delete("#core/layer/command/presenceState.js");
    expect(testBarrelViolations(rel, src, deleted).map(v => v[2])).toContain(
      "#core/layer/command/presenceState.js",
    );
    const drifted = new Map([["#core/layer/model/other.js", "injected"]]);
    expect(testBarrelViolations(rel, src, drifted)).toHaveLength(1);
  });

  it("a deliberately deep test import goes red (real assertion)", () => {
    // Synthetic teeth: a deep import in a NON-exempt test file must be
    // flagged with the barrel suggestion.
    const violations = collectTestJsFrom(`test/js/core/geo/coord.test.ts`, [
      { spec: "#core/layer/intent.js", line: 3 },
    ]);
    expect(violations).toHaveLength(1);
    expect(violations[0][3]).toContain("#core/layer/index.js");
  });

  it("whitelisted paths-as-data files are not red", () => {
    for (const rel of TEST_JS_FILE_EXEMPT) {
      const violations = collectTestJsFrom(`test/js/${rel}`, []);
      expect(violations, `${rel} should be exempt`).toEqual([]);
    }
  });
});

// Test seam: run the test/js rule against a single synthetic source set.
// The scanner + exemption logic are shared with collectTestJs, so the teeth
// above exercise the SAME code path the real scan uses.
const collectTestJsFrom = (
  rel: string,
  synthetic: Array<{ spec: string; line: number }>,
): Array<[string, number, string, string]> => {
  const file = resolve(REPO_ROOT, rel);
  const src = sourceOf(file);
  const problems: Array<[string, number, string, string]> = [];
  const allowed = testJsAllowedFor(rel);
  const imports = synthetic.length ? synthetic : readRealImports(src);
  for (const im of imports) {
    const canonicalSpec = canonical(im.spec);
    if (!CORE_CLUSTER_RE.test(canonicalSpec)) continue;
    if (canonicalSpec.startsWith("#core/index.js")) continue;
    const cluster = CORE_CLUSTER_RE.exec(canonicalSpec)![1];
    if (canonicalSpec.startsWith(`#core/${cluster}/index.js`)) continue;
    if (im.spec.includes("?raw")) continue;
    if (allowed.has(canonical(im.spec))) continue;
    problems.push([
      rel.replace(/^test\/js\//, ""),
      im.line,
      im.spec,
      `must go through #core/${cluster}/index.js`,
    ]);
  }
  return problems;
};

// The tier rules only ever saw "#" specifiers before this tightening: a
// relative import of "../core/x.js" bypassed the whole matrix. These pin that
// both spellings now reach the same judgment (the RED proof is the temporary
// outward import this guard used to pass).
describe("relative specifiers are judged by the same matrix", () => {
  it("readImports keeps relative specifiers, not only # aliases", () => {
    expect([...readImports('import { a } from "../core/layer/index.js";')]).toEqual([
      "../core/layer/index.js",
    ]);
  });

  it("a relative upward import resolves to the alias the rules judge", () => {
    const target = resolveRelative(
      "foliplus/js/platform/dom.ts",
      "../core/layer/index.js",
    );
    expect(target).toBe("foliplus/js/core/layer/index.js");
    expect(aliasForTarget(target!)).toBe("#core/layer/index.js");
  });

  it("a same-directory relative import resolves to its same-tier alias", () => {
    const target = resolveRelative("foliplus/js/platform/dom.ts", "./cache.js");
    expect(target).toBe("foliplus/js/platform/cache.js");
    expect(aliasForTarget(target!)).toBe("#platform/cache.js");
  });

  it("a relative path that escapes foliplus/js names no tier", () => {
    // Built segment-by-segment: a literal parent chain in a test source trips
    // the no-deep-parent-chain guard, which scans source text, not imports.
    const escaped = ["..", "..", "..", "script", "x.js"].join("/");
    expect(resolveRelative("foliplus/js/platform/dom.ts", escaped)).toBeNull();
  });
});

// section 14.3: control/ui reach core/layer through its barrel only. These synthetic
// sources run the same judgeFile path as the real scan, so each RED control
// exercises the production rules rather than a second copy of them.
describe("section 14.3 core/layer internal boundary", () => {
  const CONTROL = "foliplus/js/control/HeatmapControl/manager/core.ts";

  it("a control deep-importing a core/layer internal is RED", () => {
    const violations = collectFrom({
      [CONTROL]: 'import type { OrderDoc } from "#core/layer/model/doc.js";',
    });
    expect(violations).toEqual([
      [
        "control/HeatmapControl/manager/core.ts",
        "#core/layer/model/doc.js",
        "cross-tier core import must go through #core/layer/index.js",
      ],
    ]);
  });

  it("a ui relative escape into a core/layer internal is RED", () => {
    const violations = collectFrom({
      "foliplus/js/ui/aria.ts": 'import { ROLE } from "../core/layer/model/kind.js";',
    });
    expect(
      violations.some(v => v[2].includes("must go through #core/layer/index.js")),
    ).toBe(true);
  });

  it("a static side-effect deep import is RED", () => {
    const violations = collectFrom({
      [CONTROL]: 'import "#core/layer/model/doc.js";',
    });
    expect(
      violations.some(
        v => v[2] === "cross-tier core import must go through #core/layer/index.js",
      ),
    ).toBe(true);
  });

  it("a cross-line dynamic deep import is RED", () => {
    const violations = collectFrom({
      [CONTROL]: 'const p = import(\n  "#core/layer/model/doc.js"\n);',
    });
    expect(
      violations.some(
        v => v[2] === "cross-tier core import must go through #core/layer/index.js",
      ),
    ).toBe(true);
  });

  it("a dynamic import() of a core/layer internal is RED", () => {
    const violations = collectFrom({
      [CONTROL]: 'const loadDoc = () => import("#core/layer/model/doc.js");',
    });
    expect(
      violations.some(
        v => v[2] === "cross-tier core import must go through #core/layer/index.js",
      ),
    ).toBe(true);
  });

  it("readImports sees side-effect imports and cross-line dynamic imports", () => {
    expect([...readImports('import "#core/layer/model/doc.js";')]).toEqual([
      "#core/layer/model/doc.js",
    ]);
    expect([
      ...readImports('const p = import(\n  "#core/layer/model/doc.js"\n);'),
    ]).toEqual(["#core/layer/model/doc.js"]);
  });

  it("readImports sees dynamic import() and import-equals", () => {
    expect([...readImports('const p = import("#core/layer/model/doc.js");')]).toEqual([
      "#core/layer/model/doc.js",
    ]);
    expect([...readImports('import x = require("#core/layer/model/doc.js");')]).toEqual(
      ["#core/layer/model/doc.js"],
    );
  });
});
// The line index replaced a per-import \`src.slice(0, i).split("\n")\`: pin that
// a real violation still reports the real line. The synthetic teeth above inject
// line numbers, so they cannot see this drift.

describe("readRealImports", () => {
  const seen = (src: string) =>
    readRealImports(src).map(i => [i.spec, i.line, i.typeOnly, i.valueBindings]);

  it("sees side-effect, cross-line dynamic, dynamic and import-equals spellings", () => {
    expect(seen('import "#core/layer/model/doc.js";')).toEqual([
      ["#core/layer/model/doc.js", 1, false, []],
    ]);
    expect(seen('const p = import(\n  "#core/layer/model/doc.js"\n);')).toEqual([
      ["#core/layer/model/doc.js", 1, false, []],
    ]);
    const src = [
      'const a = await import("#core/layer/model/doc.js");',
      'import x = require("#core/layer/command/apply.js");',
      '// const b = import("#core/nope/comment.js");',
    ].join("\n");
    expect(seen(src)).toEqual([
      ["#core/layer/model/doc.js", 1, false, []],
      ["#core/layer/command/apply.js", 2, false, []],
    ]);
  });

  it("counts lines from the newline index, ignoring comments and strings", () => {
    const src = [
      '// import { hidden } from "#core/nope/comment.js";',
      "",
      'import { a } from "#core/layer/intent.js";',
      "const s = \"import z from '#core/string/nope.js'\";",
      "  import type { B } from '#core/layer/runtime/walkLeaf.js';",
    ].join("\n");
    expect(seen(src)).toEqual([
      ["#core/layer/intent.js", 3, false, ["a"]],
      ["#core/layer/runtime/walkLeaf.js", 5, true, []],
    ]);
  });

  it("sees re-exports and their bindings", () => {
    const src = [
      'export { a } from "#core/layer/intent.js";',
      'export type { B } from "#core/layer/runtime/walkLeaf.js";',
      'export * from "#core/layer/model/doc.js";',
      'export { type C, d as e } from "#core/layer/command/apply.js";',
    ].join("\n");
    expect(seen(src)).toEqual([
      ["#core/layer/intent.js", 1, false, ["a"]],
      ["#core/layer/runtime/walkLeaf.js", 2, true, []],
      ["#core/layer/model/doc.js", 3, false, ["*"]],
      ["#core/layer/command/apply.js", 4, false, ["e"]],
    ]);
  });
});

// ── core/layer runtime -> resolve sub-rule ────────────────────
// Ruling A (2026-12-06): the resolve projection surface is not runtime's to
// read. The filter AST/evaluator is the data plane and stays importable; a
// data-plane import must be type-only unless it is the one transitional value
// edge (filtersEqual), listed below and deleted when the helper moves to a
// shared module.
const RUNTIME_REL = "foliplus/js/core/layer/runtime/";
const RESOLVE_ROOT = "#core/layer/resolve/";
// Default deny: every resolve module counts as the projection surface except
// the data plane, so a new resolve module cannot slip past a name allowlist.
// One list, one predicate: the edge scan and the reverse pin both normalize to
// the alias form and ask the same question, so a filter module rename or split
// is a one-line change here.
const RESOLVE_DATA_PLANE_MODULES = ["filterEval", "filterFeature"] as const;
const isResolveDataPlane = (target: string): boolean =>
  RESOLVE_DATA_PLANE_MODULES.some(m => target === `${RESOLVE_ROOT}${m}.js`);
const RUNTIME_RESOLVE_TRANSITIONAL: ReadonlyArray<{
  file: string;
  spec: string;
  symbols: readonly string[];
  reason: string;
}> = [
  {
    file: "core/layer/runtime/filterStore.ts",
    spec: "#core/layer/resolve/filterEval.js",
    symbols: ["filtersEqual"],
    reason:
      "transitional: filtersEqual value import stays in the filter AST until it moves to a shared module; delete this entry with the move",
  },
];

const runtimeResolveAllowedFor = (rel: string): Map<string, readonly string[]> => {
  const key = rel.replace(/^foliplus\/js\//, "");
  const map = new Map<string, readonly string[]>();
  for (const a of RUNTIME_RESOLVE_TRANSITIONAL) {
    if (a.file === key) map.set(a.spec, a.symbols);
  }
  return map;
};

type RuntimeResolveEdge = {
  file: string;
  rawSpec: string;
  target: string;
  typeOnly: boolean;
  valueBindings: string[];
};

const runtimeResolveEdges = (sources: Record<string, string>): RuntimeResolveEdge[] => {
  const edges: RuntimeResolveEdge[] = [];
  for (const [rel, src] of Object.entries(sources)) {
    if (!rel.startsWith(RUNTIME_REL)) continue;
    for (const im of readRealImports(src, { keepRelative: true })) {
      const target = im.spec.startsWith("#") ? im.spec : resolveRelative(rel, im.spec);
      const alias =
        im.spec.startsWith("#") || !target ? target : aliasForTarget(target);
      if (!alias || !alias.startsWith("#core/layer/resolve/")) continue;
      edges.push({
        file: rel.replace("foliplus/js/", ""),
        rawSpec: im.spec,
        target: canonical(alias),
        typeOnly: im.typeOnly,
        valueBindings: im.valueBindings,
      });
    }
  }
  return edges;
};

const runtimeResolveViolations = (
  sources: Record<string, string>,
): Array<[string, string, string]> => {
  const problems: Array<[string, string, string]> = [];
  for (const edge of runtimeResolveEdges(sources)) {
    if (!edge.target.startsWith(RESOLVE_ROOT)) continue;
    if (!isResolveDataPlane(edge.target)) {
      problems.push([
        edge.file,
        edge.rawSpec,
        "runtime imports the resolve projection surface",
      ]);
      continue;
    }
    if (edge.typeOnly) continue;
    const allowed = runtimeResolveAllowedFor(`foliplus/js/${edge.file}`).get(
      edge.target,
    );
    const covered =
      allowed !== undefined &&
      edge.valueBindings.length > 0 &&
      edge.valueBindings.every(binding => allowed.includes(binding));
    if (!covered) {
      problems.push([
        edge.file,
        edge.rawSpec,
        "runtime imports a resolve value outside the filtersEqual allowance",
      ]);
    }
  }
  return problems;
};

const runtimeSources = (): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const file of walkOnce(JS_ROOT)) {
    const rel = file
      .slice(REPO_ROOT.length + 1)
      .split("\\")
      .join("/");
    if (rel.startsWith(RUNTIME_REL)) out[rel] = sourceOf(file);
  }
  return out;
};

describe("core/layer runtime -> resolve boundary", () => {
  it("scans the runtime tree and sees real resolve edges (not vacuous)", () => {
    const sources = runtimeSources();
    expect(Object.keys(sources).length).toBeGreaterThan(0);
    const edges = runtimeResolveEdges(sources);
    // The runtime's last type-only resolve import (the row store's filter
    // snapshot type) left with the store. A type-only edge reappearing is a
    // reviewed change, so pin its absence alongside the real value edges.
    expect(edges.some(e => e.typeOnly)).toBe(false);
    expect(edges.some(e => !e.typeOnly)).toBe(true);
  });

  it("runtime never imports the resolve projection surface", () => {
    const violations = runtimeResolveViolations(runtimeSources());
    expect(violations, violations.map(v => v.join(" ")).join("\n")).toEqual([]);
  });

  it("the filtersEqual transitional allowance is live, exact, not stale", () => {
    const edges = runtimeResolveEdges(runtimeSources());
    for (const a of RUNTIME_RESOLVE_TRANSITIONAL) {
      const edge = edges.find(
        e => e.file === a.file && e.target === a.spec && !e.typeOnly,
      );
      expect(edge, `stale allowance: ${a.file} -> ${a.spec}`).toBeDefined();
      // Exact, not a subset: an extra value binding is a new edge and must not
      // hide behind the allowlisted symbol.
      expect(edge?.valueBindings, `allowance drift: ${a.file}`).toEqual([...a.symbols]);
    }
  });

  it.each([
    ["static", 'import type { OrderView } from "../resolve/view.js";'],
    ["dynamic", 'const load = () => import("../resolve/tree.js");'],
    ["import-equals", 'import tree = require("../resolve/tree.js");'],
    ["re-export", 'export { OrderView } from "../resolve/view.js";'],
  ])("a %s import of a resolve projection module is RED", (_spelling, source) => {
    const violations = runtimeResolveViolations({
      "foliplus/js/core/layer/runtime/panes.ts": source,
    });
    expect(
      violations.some(v => v[2] === "runtime imports the resolve projection surface"),
    ).toBe(true);
  });

  it("a type-only data-plane import is allowed", () => {
    expect(
      runtimeResolveViolations({
        "foliplus/js/core/layer/runtime/type.ts":
          'import type { LayerFilter } from "../resolve/filterEval.js";',
      }),
    ).toEqual([]);
  });

  it("a value data-plane import outside the allowance is RED", () => {
    expect(
      runtimeResolveViolations({
        "foliplus/js/core/layer/runtime/panes.ts":
          'import { compileFilter } from "../resolve/filterEval.js";',
      }),
    ).toEqual([
      [
        "core/layer/runtime/panes.ts",
        "../resolve/filterEval.js",
        "runtime imports a resolve value outside the filtersEqual allowance",
      ],
    ]);
  });

  it("the allowlisted filtersEqual value edge is allowed", () => {
    expect(
      runtimeResolveViolations({
        "foliplus/js/core/layer/runtime/filterStore.ts":
          'import { type LayerFilter, filtersEqual } from "../resolve/filterEval.js";',
      }),
    ).toEqual([]);
  });

  it("an extra value binding next to filtersEqual is RED", () => {
    expect(
      runtimeResolveViolations({
        "foliplus/js/core/layer/runtime/filterStore.ts":
          'import { compileFilter, filtersEqual } from "../resolve/filterEval.js";',
      }),
    ).toEqual([
      [
        "core/layer/runtime/filterStore.ts",
        "../resolve/filterEval.js",
        "runtime imports a resolve value outside the filtersEqual allowance",
      ],
    ]);
  });

  it("a side-effect import of the data plane is RED", () => {
    const violations = runtimeResolveViolations({
      "foliplus/js/core/layer/runtime/panes.ts": 'import "../resolve/filterEval.js";',
    });
    expect(
      violations.some(
        v =>
          v[2] === "runtime imports a resolve value outside the filtersEqual allowance",
      ),
    ).toBe(true);
  });

  it("a re-export of a projection module is RED", () => {
    const violations = runtimeResolveViolations({
      "foliplus/js/core/layer/runtime/panes.ts":
        'export { OrderView } from "../resolve/view.js";',
    });
    expect(
      violations.some(v => v[2] === "runtime imports the resolve projection surface"),
    ).toBe(true);
  });

  it("an unknown resolve module is treated as projection (default deny)", () => {
    const violations = runtimeResolveViolations({
      "foliplus/js/core/layer/runtime/panes.ts":
        'import type { Future } from "../resolve/futureModule.js";',
    });
    expect(
      violations.some(v => v[2] === "runtime imports the resolve projection surface"),
    ).toBe(true);
  });

  it("resolve keeps only the presence and data-plane leaf edges into runtime", () => {
    const edges: string[] = [];
    for (const file of walkOnce(JS_ROOT)) {
      const rel = file
        .slice(REPO_ROOT.length + 1)
        .split("\\")
        .join("/");
      const alias = aliasForTarget(rel);
      if (alias === null || !alias.startsWith(RESOLVE_ROOT)) continue;
      for (const im of readRealImports(sourceOf(file), { keepRelative: true })) {
        if (im.spec.startsWith("#")) continue;
        const target = resolveRelative(rel, im.spec);
        if (target && target.startsWith("foliplus/js/core/layer/runtime/")) {
          edges.push(
            `${rel.replace("foliplus/js/", "")} -> ${target.replace("foliplus/js/", "")}`,
          );
        }
      }
    }
    // The projection surface reads presence once; the filter data plane walks
    // leaves once. Any third edge is RED, whatever module it comes from.
    expect(edges.sort()).toEqual([
      "core/layer/resolve/filterFeature.ts -> core/layer/runtime/walkLeaf.js",
      "core/layer/resolve/view.ts -> core/layer/runtime/presence.js",
    ]);
  });
});

describe("barrelFor rejects synthetic violations", () => {
  it("an external consumer's deep path is a cross-tier violation", () => {
    expect(
      barrelFor("foliplus/js/control/LayerControl/x.ts", "#core/value/classify.js"),
    ).toContain("#core/value/index.js");
  });

  it("a core file's cross-cluster deep path is a cross-cluster violation", () => {
    expect(
      barrelFor("foliplus/js/core/layer/intent.ts", "#core/value/classify.js"),
    ).toContain("#core/value/index.js");
  });

  it("a documented cycle-safe leaf deep path is allowed", () => {
    expect(
      barrelFor("foliplus/js/core/layer/runtime/walkLeaf.ts", "#core/mapApi.js"),
    ).toBeNull();
  });

  it("a same-cluster deep path is allowed", () => {
    expect(
      barrelFor("foliplus/js/core/value/ramp.ts", "#core/value/classify.js"),
    ).toBeNull();
  });
});

// platform holds host primitives, not foliplus chrome vocabulary. These are
// the reviewed exceptions: literals embedded in scanner-blind template strings,
// or shared class names whose owner file must stay visible to class-owner.
// Keyed by file + token; count-exact, so a new token and a vanished one are red.
const PLATFORM_CHROME_ALLOWED: readonly {
  file: string;
  token: string;
  reason: string;
}[] = [
  {
    file: "platform/iconClassName.ts",
    token: "foliplus-spin",
    reason: "spinner class embedded in platform/icon.ts's template string",
  },
  {
    file: "platform/iconClassName.ts",
    token: "foliplus-pin",
    reason:
      "measure pin shell embedded in the icon template; styled by css/common/menu.css",
  },
  {
    file: "platform/domClassName.ts",
    token: "foliplus-popup-content",
    reason: "shared popup content class consumed by controls",
  },
];

// #foliplus/style deep imports from control are allowed by precedent: control
// sits above style and style has no tier barrel. The exact set is pinned so a
// fourth import is a reviewed change.
const STYLE_DEEP_ALLOWED: readonly { file: string; spec: string; reason: string }[] = [
  {
    file: "control/LayerControl/ui/style/border.ts",
    spec: "#foliplus/style/displayMode.js",
    reason: "control may read the style tier; displayMode has no barrel export",
  },
  {
    file: "control/LayerControl/ui/style/fill.ts",
    spec: "#foliplus/style/displayMode.js",
    reason: "control may read the style tier; displayMode has no barrel export",
  },
  {
    file: "control/LayerControl/ui/style/paintDimension.ts",
    spec: "#foliplus/style/displayMode.js",
    reason: "control may read the style tier; displayMode has no barrel export",
  },
];

// #platform deep imports are the design, not an exception: platform is the
// bottom (host-primitive) tier and has no barrel, so every module is a leaf
// entry. The 2026-12-16 audit proposed an EMPTY pin because a grep for
// "from '#platform/" found nothing - the tree spells them with double quotes,
// so the real surface is every module below. A file+spec pin would be hundreds
// of churn rows; what is pinned is the MODULE surface, so importing a new
// #platform/<module> is a reviewed change and a module nobody imports any more
// goes stale here. Test fixtures (#platform/alpha.js and friends) are mock
// specifiers, not modules, which is why the scan is the production tree.
// (Style's pin above can stay per-import because control is its only importer.)
const PLATFORM_DEEP_ALLOWED: ReadonlySet<string> = new Set([
  "#platform/cache.js",
  "#platform/color.js",
  "#platform/cssvar.js",
  "#platform/debounce.js",
  "#platform/dom.js",
  "#platform/download.js",
  "#platform/dragSession.js",
  "#platform/fetch.js",
  "#platform/finalize.js",
  "#platform/floating.js",
  "#platform/format.js",
  "#platform/frameBatch.js",
  "#platform/fullscreen.js",
  "#platform/gesture.js",
  "#platform/icon.js",
  "#platform/inputOwnership.js",
  "#platform/locale.js",
  "#platform/log.js",
  "#platform/portalRoot.js",
  "#platform/rafLoop.js",
  "#platform/storage.js",
  "#platform/throttle.js",
  "#platform/timer.js",
  "#platform/type.js",
  "#platform/whitespace.js",
]);

/** Production file -> comment-stripped source, relative to foliplus/js. */
const productionSources = (): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const file of walkOnce(JS_ROOT)) {
    const rel = relative(JS_ROOT, file).replaceAll("\\", "/");
    out[rel] = sourceOf(file)
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/[^\n]*/g, "");
  }
  return out;
};

/** Chrome class tokens platform spells in its own sources. */
const chromeHits = (sources: Record<string, string>): string[] =>
  Object.entries(sources)
    .filter(([rel]) => rel.startsWith("platform/"))
    .flatMap(([rel, src]) =>
      [...src.matchAll(/"([^"]*foliplus-[a-z-]+[^"]*)"/g)].map(
        match => `${rel}: ${match[1]}`,
      ),
    );

/** #foliplus/style deep imports anywhere in production. */
const styleDeepHits = (sources: Record<string, string>): string[] =>
  Object.entries(sources).flatMap(([rel, src]) =>
    readRealImports(src)
      .filter(im => im.spec.startsWith("#foliplus/style/"))
      .map(im => `${rel}: ${im.spec}`),
  );

/** #platform/<module> specifiers anywhere in production, canonicalized so the
 *  #foliplus/platform spelling folds onto #platform. Module granularity: the
 *  import sites are the tier's normal use, the module surface is the decision. */
const platformDeepHits = (sources: Record<string, string>): string[] => [
  ...new Set(
    Object.values(sources).flatMap(src =>
      readRealImports(src)
        .map(im => canonical(im.spec))
        .filter(spec => spec.startsWith("#platform/")),
    ),
  ),
];

/** Unreviewed hits plus stale allowlist entries - the bidirectional pin. */
const platformDeepProblems = (
  hits: readonly string[],
  allowed: ReadonlySet<string>,
): string[] => {
  const hitSet = new Set(hits);
  const problems = [...hitSet]
    .filter(spec => !allowed.has(spec))
    .map(spec => `${spec}: unreviewed platform deep import`);
  for (const spec of allowed) {
    if (!hitSet.has(spec)) problems.push(`${spec}: stale allowlist entry`);
  }
  return problems;
};

/** Extra hits plus stale allowlist entries - the bidirectional pin. */
const pinProblems = (
  hits: readonly string[],
  allowed: ReadonlyArray<{ file: string; entry: string }>,
  what: string,
): string[] => {
  const keys = new Set(allowed.map(a => `${a.file}: ${a.entry}`));
  const hitKeys = new Set(hits);
  const problems = [...hitKeys]
    .filter(key => !keys.has(key))
    .map(key => `${key}: unreviewed ${what}`);
  for (const key of keys) {
    if (!hitKeys.has(key)) problems.push(`${key}: stale allowlist entry`);
  }
  return problems;
};

describe("platform and style boundaries stay pinned", () => {
  it("keeps platform free of unreviewed foliplus chrome class tokens", () => {
    const hits = chromeHits(productionSources());
    expect(hits.length, "the platform scan must not be empty").toBeGreaterThan(0);
    expect(
      pinProblems(
        hits,
        PLATFORM_CHROME_ALLOWED.map(a => ({ file: a.file, entry: a.token })),
        "chrome token in platform",
      ),
    ).toEqual([]);
  });

  it("pins the #foliplus/style deep imports to the reviewed set", () => {
    const hits = styleDeepHits(productionSources());
    expect(hits.length, "the style scan must not be empty").toBeGreaterThan(0);
    expect(
      pinProblems(
        hits,
        STYLE_DEEP_ALLOWED.map(a => ({ file: a.file, entry: a.spec })),
        "style deep import",
      ),
    ).toEqual([]);
  });

  it("keeps the #platform deep imports on the reviewed module surface", () => {
    expect(
      existsSync(join(JS_ROOT, TIER.platform, "index.ts")),
      "platform gained a barrel: revisit the deep-import exception and this pin",
    ).toBe(false);
    const hits = platformDeepHits(productionSources());
    expect(hits.length, "the platform scan must not be empty").toBeGreaterThan(0);
    expect(platformDeepProblems(hits, PLATFORM_DEEP_ALLOWED)).toEqual([]);
  });

  it("turns RED on an unregistered platform module and on a stale one", () => {
    const allowed: ReadonlySet<string> = new Set(["#platform/dom.js"]);
    expect(platformDeepProblems(["#platform/probe.js"], allowed)).toContain(
      "#platform/probe.js: unreviewed platform deep import",
    );
    expect(platformDeepProblems([], allowed)).toContain(
      "#platform/dom.js: stale allowlist entry",
    );
  });

  it("turns RED on an unregistered chrome token and on a stale one", () => {
    const allowed = PLATFORM_CHROME_ALLOWED.map(a => ({
      file: a.file,
      entry: a.token,
    }));
    expect(
      pinProblems(
        ["platform/probe.ts: foliplus-pin"],
        allowed,
        "chrome token in platform",
      ),
    ).toContain("platform/probe.ts: foliplus-pin: unreviewed chrome token in platform");
    expect(pinProblems([], allowed, "chrome token in platform")).toContain(
      "platform/iconClassName.ts: foliplus-pin: stale allowlist entry",
    );
  });
});

describe("ui tier stays free of core and Leaflet globals", () => {
  it("no ui module imports the core tier or spells the L global", () => {
    const files = walkOnce(join(JS_ROOT, TIER.ui));
    expect(files.length).toBeGreaterThan(0);
    const hits: string[] = [];
    for (const file of files) {
      const rel = relative(JS_ROOT, file).replaceAll("\\", "/");
      const code = sourceOf(file)
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/\/\/[^\n]*/g, "");
      if (/from\s+["']#(?:foliplus\/)?core\//.test(code)) {
        hits.push(`${rel}: core import`);
      }
      if (/\bL\./.test(code)) hits.push(`${rel}: Leaflet global`);
    }
    expect(hits).toEqual([]);
  });
});
