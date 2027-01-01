// test/js/guard/leading-underscore-boundary — the `_` prefix is Python-only.
//
// The user rule (NV-13): "`_` 下划线命名只允许出现在 python 里面，不允许出现在
// js、ts 里面". Every leading-underscore identifier in foliplus/js must be an
// external contract the JS side cannot rename — a Leaflet private member
// (`this._map`, `layer._icon`), a build-injected constant (`__FOLIPLUS_VERSION__`
// / `__FOLIPLUS_SCHEMA__`), or a folium/geopandas data key (`__folium_color`).
// Our own `_`-prefixed names were renamed: `_CustomProviderRequired` is gone,
// `__probe` became `probe` and `__foliplusExportScheduler` became
// `foliplusExportScheduler`.
//
// Detection is AST-based so a comment or a string mention (`self._name` in the
// generated config-schema.ts) is not a hit. A bare `_` / `__` positional
// placeholder is legal (the no-underscore-param guard owns that boundary and
// allows it), so exactly those two names are exempt here.
//
// The allowlist is (name, file)-precise: a Leaflet name is allowed only in the
// files that genuinely read that private member, so `const _map = …` as own
// code — even under an otherwise-allowed name — is RED in any other file. Every
// entry must still be a live hit in its file (stale entries are red), and every
// entry carries a reason.
import { sourceFile } from "./kit/ast.js";
import { walkFiles } from "./kit/sourceScan.js";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const REPO_ROOT = resolve(process.cwd());
const JS_ROOT = resolve(REPO_ROOT, "foliplus", "js");
const SKIP_DIR = new Set(["node_modules", "dist", "coverage", ".git"]);

const LEAFLET_ONLY = "core/leafletAdapter.ts";
const BUILD_CONST_FILES = [
  "control/ExportControl/index.ts",
  "control/FullscreenControl/index.ts",
  "control/HeatmapControl/index.ts",
  "control/LayerControl/index.ts",
  "control/LocateControl/index.ts",
  "control/MeasureControl/index.ts",
  "control/ScaleControl/index.ts",
  "control/SearchControl/index.ts",
  "runtime/index.ts",
];

type AllowEntry = { name: string; files: readonly string[]; reason: string };

/** External-contract names that keep their `_` prefix, and the exact files that
 *  may reference each. A name here is never our own naming: it is Leaflet's
 *  private API, a build-injected constant, or a Python-side data key. */
const ALLOWLIST: readonly AllowEntry[] = [
  {
    name: "_map",
    files: [
      "BaseControl.ts",
      "control/LocateControl/index.ts",
      "control/ScaleControl/index.ts",
      "control/SearchControl/index.ts",
      LEAFLET_ONLY,
      "core/lifecycle/defineControl.ts",
    ],
    reason:
      "Leaflet's private Map back-reference: BaseControl extends L.Control and inherits this._map; the control entries and defineControl read the same inherited field. The `_` is Leaflet's contract, not our naming.",
  },
  {
    name: "_layers",
    files: [LEAFLET_ONLY, "core/layer/runtime/walkLeaf.ts"],
    reason:
      "Leaflet's private LayerGroup layer bag: the adapter reads map._layers structurally and walkLeaf types a layer group's internal registry. `_` is Leaflet's contract.",
  },
  {
    name: "_paneRenderers",
    files: [LEAFLET_ONLY],
    reason:
      "Leaflet's private per-pane renderer registry (no public API); the adapter is the one isolation boundary that reads it.",
  },
  {
    name: "_panes",
    files: [LEAFLET_ONLY],
    reason:
      "Leaflet's private pane registry; the adapter is the one isolation boundary that reads it.",
  },
  {
    name: "_icon",
    files: [LEAFLET_ONLY],
    reason:
      "Leaflet's private marker/icon element; the adapter is the one isolation boundary that reads it.",
  },
  {
    name: "_path",
    files: [LEAFLET_ONLY],
    reason:
      "Leaflet's private path element; the adapter is the one isolation boundary that reads it.",
  },
  {
    name: "_container",
    files: [LEAFLET_ONLY],
    reason:
      "Leaflet's private renderer container; the adapter is the one isolation boundary that reads it.",
  },
  {
    name: "_shadow",
    files: [LEAFLET_ONLY],
    reason:
      "Leaflet's private marker drop shadow; the adapter is the one isolation boundary that reads it.",
  },
  {
    name: "_initInteraction",
    files: [LEAFLET_ONLY],
    reason:
      "Leaflet's private interaction hook; the adapter is the one isolation boundary that reads it.",
  },
  {
    name: "_url",
    files: [LEAFLET_ONLY],
    reason:
      "Leaflet's private tile URL template; the adapter is the one isolation boundary that reads it.",
  },
  {
    name: "_attributions",
    files: [LEAFLET_ONLY],
    reason:
      "Leaflet's private attribution map; the adapter is the one isolation boundary that reads it.",
  },
  {
    name: "_update",
    files: [LEAFLET_ONLY],
    reason:
      "Leaflet's private attribution update hook; the adapter is the one isolation boundary that reads it.",
  },
  {
    name: "_eventParents",
    files: [LEAFLET_ONLY],
    reason:
      "Leaflet's private event-parent registry; the adapter is the one isolation boundary that reads it.",
  },
  {
    name: "_topClusterLevel",
    files: [LEAFLET_ONLY],
    reason:
      "Leaflet's private cluster-level marker; the adapter is the one isolation boundary that reads it.",
  },
  {
    name: "_image",
    files: [LEAFLET_ONLY],
    reason:
      "Leaflet's private image-overlay element; the adapter is the one isolation boundary that reads it.",
  },
  {
    name: "_removeIcon",
    files: [LEAFLET_ONLY],
    reason:
      "Leaflet's private marker icon detach hook; the adapter is the one isolation boundary that reads it.",
  },
  {
    name: "_removeShadow",
    files: [LEAFLET_ONLY],
    reason:
      "Leaflet's private marker shadow detach hook; the adapter is the one isolation boundary that reads it.",
  },
  {
    name: "_radius",
    files: [LEAFLET_ONLY],
    reason:
      "Leaflet's private pixel-radius state; the adapter is the one isolation boundary that reads it.",
  },
  {
    name: "_mRadius",
    files: [LEAFLET_ONLY],
    reason:
      "Leaflet's private metre-radius state; the adapter is the one isolation boundary that reads it.",
  },
  {
    name: "_closeButton",
    files: [LEAFLET_ONLY],
    reason:
      "Leaflet's private popup close button; the adapter is the one isolation boundary that reads it.",
  },
  {
    name: "_createImg",
    files: [LEAFLET_ONLY],
    reason:
      "Leaflet's private image factory; the adapter is the one isolation boundary that reads it.",
  },
  {
    name: "_setIconStyles",
    files: [LEAFLET_ONLY],
    reason:
      "Leaflet's private icon style hook; the adapter is the one isolation boundary that reads it.",
  },
  {
    name: "__FOLIPLUS_VERSION__",
    files: BUILD_CONST_FILES,
    reason:
      "esbuild/define compile-time constant; the build rewrites this exact token by name, so the double underscore is the build's, not ours.",
  },
  {
    name: "__FOLIPLUS_SCHEMA__",
    files: BUILD_CONST_FILES,
    reason:
      "esbuild/define compile-time constant; the build rewrites this exact token by name, so the double underscore is the build's, not ours.",
  },
  {
    name: "__folium_color",
    files: ["control/LayerControl/ui/style/border.ts"],
    reason:
      "folium/geopandas per-feature data key written at render time by the Python side; the JS read must keep the Python contract spelling.",
  },
  {
    name: "_animatingZoom",
    files: ["core/leaflet/tileSnap.ts"],
    reason:
      "Leaflet's private zoom-animation flag; no public API exposes it, and tracking zoomstart/zoomend ourselves would leave the snap gate shut forever if a zoomend were ever missed, while Leaflet always clears its flag when the animation ends or is stopped.",
  },
];

const allowed = (name: string, file: string): boolean =>
  ALLOWLIST.some(e => e.name === name && e.files.includes(file));

/** Leading-underscore identifier tokens that are NOT a bare positional
 *  placeholder (`_`, `__` are the no-underscore-param guard's legal forms). */
const isBarePlaceholder = (name: string): boolean => name === "_" || name === "__";

type Hit = { file: string; line: number; name: string };

const scanHits = (file: string, source: string): Hit[] => {
  const sf = sourceFile(file, source);
  const out: Hit[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isIdentifier(node) &&
      node.text.startsWith("_") &&
      node.text.length > 1 &&
      !isBarePlaceholder(node.text)
    ) {
      const lc = sf.getLineAndCharacterOfPosition(node.getStart(sf));
      out.push({ file, line: lc.line + 1, name: node.text });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
};

describe("leading-underscore boundary", () => {
  // `.d.ts` is excluded like the shared walkProductionTs: it is ambient type
  // contract (the Leaflet module augmentation declaring the private members and
  // build globals), not runtime code we name.
  const files = [...walkFiles(JS_ROOT, { skip: SKIP_DIR, extensions: [".ts"] })].filter(
    file => !file.endsWith(".d.ts"),
  );
  const hits: Hit[] = [];
  for (const file of files) {
    // js-relative to match the allowlist's module paths (core/leafletAdapter.ts).
    const rel = relative(JS_ROOT, file).replace(/\\/g, "/");
    const source = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
    hits.push(...scanHits(rel, source));
  }
  const violations = hits.filter(h => !allowed(h.name, h.file));
  const liveKeys = new Set(hits.map(h => `${h.name}\u0000${h.file}`));
  const stale = ALLOWLIST.flatMap(e =>
    e.files
      .filter(f => !liveKeys.has(`${e.name}\u0000${f}`))
      .map(f => `${e.name} ${f}`),
  );

  it("actually scans the production tree", () => {
    expect(files.length).toBeGreaterThan(300);
  });

  it("leaves no own-code leading-underscore identifier in foliplus/js", () => {
    expect(violations).toEqual([]);
  });

  it("keeps the allowlist exact: every entry is a live hit in its file", () => {
    expect(stale).toEqual([]);
    for (const entry of ALLOWLIST) {
      expect(entry.reason.trim().length).toBeGreaterThanOrEqual(12);
      expect(entry.files.length).toBeGreaterThan(0);
    }
  });

  it("RED: an own leading-underscore name is reported", () => {
    const hits = scanHits("probe.ts", "const _own = 1;\n");
    expect(hits.map(h => h.name)).toEqual(["_own"]);
    expect(hits.filter(h => !allowed(h.name, h.file))).toHaveLength(1);
  });

  it("RED: a Leaflet name outside its allowed file is reported", () => {
    // `_map` is external, but only in the files that genuinely read Leaflet's
    // inherited field; a hand-declared `_map` elsewhere is own code.
    const hits = scanHits("probe.ts", "const _map = 1;\n");
    expect(hits.filter(h => !allowed(h.name, h.file))).toHaveLength(1);
  });

  it("GREEN: the allowlisted files pass (self-test)", () => {
    const adapterHit = scanHits(
      "core/leafletAdapter.ts",
      "type T = { _icon?: HTMLElement };\n",
    );
    expect(adapterHit.filter(h => !allowed(h.name, h.file))).toEqual([]);
  });
});
