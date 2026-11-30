// test/js/guard/order-vocabulary - the order-domain vocabulary is single-sourced
// in core/layer/model/kind.ts (ORDER_KIND, NODE_KEY_PREFIX) and core/layer/const.ts
// (ROLE). A bare "layer"/"folder"/"group"/"overlay"/"base" literal or a
// hand-concatenated "layer:"-style prefix anywhere in the order engine, the
// view adapter, or the LayerControl / HeatmapControl UI is a drift risk: a
// new kind added to the constants would not touch the literal sites. This
// guard flags them. Node-key prefixes ("layer:" / "folder:" / "group:") have
// exactly one definition site — model/kind.ts — even in layer-tier root files
// outside the order/ directory; a second prefix literal there is a new owner.
// Legitimate coincidental strings (UI owner tags, ARIA
// roles, dimension roles, the focus-disabled reason code "base", the row-noun
// single source, HeatmapControl T("layer") / warnDeclaration("layer")) are
// registered in ALLOW_ENTRIES with a reason, so a NEW bare literal still fails.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { NODE_KEY_PREFIX } from "#core/layer/index.js";

const ROOTS = [
  {
    name: "layer",
    base: join(process.cwd(), "foliplus/js/core/layer"),
    dirs: ["order", "resolve"],
  },
  {
    name: "LayerControl",
    base: join(process.cwd(), "foliplus/js/control/LayerControl"),
    dirs: ["."],
  },
  {
    name: "HeatmapControl",
    base: join(process.cwd(), "foliplus/js/control/HeatmapControl"),
    dirs: ["."],
  },
];

// Files that OWN the vocabulary - a bare literal here is the single source.
const ALLOW_FILES = new Set(["layer/model/kind.ts", "layer/const.ts", "layer/role.ts"]);

// `rel:line` -> why this bare literal is allowed. Every entry is a reason, so
// a new drift (unlisted) still fails the guard.
const ALLOW_ENTRIES: Record<string, string> = {
  "LayerControl/ui/focus/hint.ts:13":
    'FocusDisabledReason: "base" is a focus-disabled reason code (a basemap with no bounds), not the layer role; hint.ts:57 already compares ROLE.BASE',
  "LayerControl/ui/rowNoun.ts:19":
    "ROW_NOUN.LAYER — single source for the row noun vocabulary",
  "LayerControl/ui/rowNoun.ts:20":
    "ROW_NOUN.FOLDER — single source for the row noun vocabulary",
  "LayerControl/ui/rowNoun.ts:21":
    "ROW_NOUN.GROUP — single source for the row noun vocabulary",
  "LayerControl/ui/style/dimTable.ts:34":
    'StyleDimSpec.role: "layer" | "label" — the style panel dimension-role vocabulary, NOT the order node kind',
  "LayerControl/ui/style/dimTable.ts:44":
    'STYLE_DIM_TABLE[ICON].role "layer" — style panel dimension role',
  "LayerControl/ui/style/dimTable.ts:52":
    'STYLE_DIM_TABLE[ICON_COLOR].role "layer" — style panel dimension role',
  "LayerControl/ui/style/dimTable.ts:60":
    'STYLE_DIM_TABLE[MARKER_COLOR].role "layer" — style panel dimension role',
  "LayerControl/ui/style/dimTable.ts:68":
    'STYLE_DIM_TABLE[FILL].role "layer" — style panel dimension role',
  "LayerControl/ui/style/dimTable.ts:81":
    'STYLE_DIM_TABLE[SIZE].role "layer" — style panel dimension role',
  "LayerControl/ui/style/dimTable.ts:89":
    'STYLE_DIM_TABLE[BORDER].role "layer" — style panel dimension role',
  "LayerControl/ui/style/dimTable.ts:102":
    'STYLE_DIM_TABLE[OPACITY].role "layer" — style panel dimension role',
  "LayerControl/ui/style/dimTable.ts:110":
    'STYLE_DIM_TABLE[ZOOM_RANGE].role "layer" — style panel dimension role',
  "LayerControl/ui/style/dimTable.ts:156":
    'dimsInRole role param type "layer" | "label" — style panel dimension role vocabulary',
  "LayerControl/ui/style/dimTable.ts:162":
    'DELEGATED_DIM_ORDER filter d.role === "layer" — style panel dimension role',
  "LayerControl/ui/overlayPanel/filterBody.ts:302":
    'ARIA role="group" (DOM accessibility), not the order kind',
  "LayerControl/ui/style/originalDetail.ts:201":
    'ARIA role="group" (DOM accessibility), not the order kind',
  "LayerControl/ui/style/originalDetail.ts:218":
    'ARIA role="group" (DOM accessibility), not the order kind',
  "LayerControl/ui/style/index.ts:454":
    'createPanel owner:"layer" — UI panel owner tag, not the order kind',
  "LayerControl/ui/overlayPanel/attr.ts:243":
    'createPanel owner:"layer" — UI panel owner tag',
  "LayerControl/ui/overlayPanel/filter.ts:509":
    'createPanel owner:"layer" — UI panel owner tag',
  "LayerControl/ui/overlayPanel/menu.ts:187":
    'createPanel owner:"layer" — UI panel owner tag',
  "LayerControl/ui/style/registry.ts:148":
    'dimsInRole("layer") — style panel dimension role',
  "LayerControl/declared/const.ts:27":
    'DECLARED_KEY.FOLDER: "folder" — the JS declared-key vocabulary single source (declared/const.ts), not the order node kind',
  "HeatmapControl/scan/extract.ts:165":
    'warnDeclaration("layer", ...) — Heatmap declaration kind (layer vs field), NOT order node kind',
  "HeatmapControl/scan/extract.ts:219":
    'warnDeclaration kind: "layer" | "field" — Heatmap declaration kind vocabulary',
  "HeatmapControl/manager/core.ts:209":
    'warnDeclaration(kind: "layer" | "field") — Heatmap declaration kind vocabulary',
  "HeatmapControl/manager/surface.ts:47":
    'warnDeclaration(kind: "layer" | "field") — Heatmap declaration kind vocabulary',
  "HeatmapControl/manager/surface.ts:151":
    'warnDeclaration(kind: "layer" | "field") — Heatmap declaration kind vocabulary',
  "HeatmapControl/manager/surface.ts:152":
    'warnDeclaration(kind: "layer" | "field") — Heatmap declaration kind vocabulary',
  "HeatmapControl/template.ts:23":
    'T("layer") — Heatmap locale key, not the order kind',
  "HeatmapControl/ui/panel.ts:63":
    'T("layer") — Heatmap locale key, not the order kind',
  "HeatmapControl/ui/panel.ts:68":
    'T("layer") — Heatmap locale key, not the order kind',
};

const listTs = (dir: string): string[] => {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...listTs(full));
    else if (entry.endsWith(".ts")) out.push(full);
  }
  return out;
};

const stripComments = (src: string): string =>
  src.replace(
    /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g,
    (m, quoted) => (quoted ? quoted : m.replace(/[^\r\n]/g, " ")),
  );

const VOCAB = ["layer", "folder", "group", "overlay", "base"];
const PREFIXES = Object.values(NODE_KEY_PREFIX);

const QUOTE_CLASS = '["\x27\x60]';

/** One prefix detector for both scans. A quoted span that contains the prefix
 *  is a spelling owner: an exact literal, a template opening (`layer:${id}`),
 *  a concatenation frag, or a URL segment ("http://x/layer:") all count.
 *  Reading NODE_KEY_PREFIX never matches because it has no quoted prefix. */
const spellsPrefix = (line: string, prefix: string): boolean => {
  for (const q of ['"', "'", String.fromCharCode(96)]) {
    let from = 0;
    while (from < line.length) {
      const start = line.indexOf(q, from);
      if (start < 0) break;
      let end = start + 1;
      while (end < line.length) {
        if (line[end] === "\\") {
          end += 2;
          continue;
        }
        if (line[end] === q) {
          break;
        }
        end += 1;
      }
      if (line.slice(start + 1, Math.min(end, line.length)).includes(prefix)) {
        return true;
      }
      from = end + 1;
    }
  }
  return false;
};
/** The one file allowed to spell a node-key prefix literal. */
const PREFIX_OWNER = "layer/model/kind.ts";

/** Second owners of a node-key prefix, keyed by file:line. The pure form lets
 *  the teeth below prove the check fails on a freshly added duplicate. */
const foreignPrefixOwners = (sources: { rel: string; src: string }[]): string[] => {
  const found: string[] = [];
  for (const { rel, src } of sources) {
    if (rel === PREFIX_OWNER) continue;
    stripComments(src)
      .split("\n")
      .forEach((line, i) => {
        for (const prefix of PREFIXES) {
          if (spellsPrefix(line, prefix)) {
            found.push(`${rel}:${i + 1}: second owner of "${prefix}"`);
          }
        }
      });
  }
  return found;
};

describe("order-vocabulary guard", () => {
  const violations: string[] = [];
  let fileCount = 0;
  for (const root of ROOTS) {
    for (const dir of root.dirs) {
      const scanBase = join(root.base, dir);
      for (const file of listTs(scanBase)) {
        fileCount += 1;
        const rel = relative(root.base, file).replace(/\\/g, "/");
        const keyBase = root.name === "layer" ? `layer/${rel}` : `${root.name}/${rel}`;
        if (ALLOW_FILES.has(keyBase)) continue;
        const src = stripComments(readFileSync(file, "utf8"));
        const lines = src.split("\n");
        lines.forEach((line, i) => {
          const key = `${keyBase}:${i + 1}`;
          const allowed = ALLOW_ENTRIES[key] !== undefined;
          for (const word of VOCAB) {
            const q = new RegExp(QUOTE_CLASS + word + QUOTE_CLASS);
            if (q.test(line) && !allowed) {
              violations.push(`${keyBase}:${i + 1}: bare "${word}" literal`);
            }
          }
          for (const prefix of PREFIXES) {
            if (!allowed && spellsPrefix(line, prefix)) {
              violations.push(
                `${keyBase}:${i + 1}: hand-concatenated "${prefix}" prefix`,
              );
            }
          }
        });
      }
    }
  }

  it("no bare order-vocabulary literal or hand-made prefix in the engine/UI", () => {
    expect(fileCount).toBeGreaterThan(0);
    expect(violations).toEqual([]);
  });

  it("node-key prefixes have exactly one owner (model/kind.ts)", () => {
    const base = join(process.cwd(), "foliplus/js/core/layer");
    const sources = listTs(base).map(file => ({
      rel: `layer/${relative(base, file).replace(/\\/g, "/")}`,
      src: readFileSync(file, "utf8"),
    }));
    expect(sources.length).toBeGreaterThan(0);
    const owner = sources.find(s => s.rel === PREFIX_OWNER);
    expect(owner).toBeDefined();
    for (const prefix of PREFIXES) {
      const spells = stripComments(owner?.src ?? "")
        .split("\n")
        .filter(line => spellsPrefix(line, prefix));
      expect(spells, `owner must spell ${prefix} exactly once`).toHaveLength(1);
    }
    expect(foreignPrefixOwners(sources)).toEqual([]);
  });

  it("teeth: the engine/UI scan uses the shared prefix detector", () => {
    // Regression: an earlier rewrite used line.includes for quoted/template openings,
    // which missed URL segments and template fragments. Pin the shared predicate
    // into the scan source so both the owner check and the scan stay in step.
    const src = readFileSync(fileURLToPath(import.meta.url), "utf8");
    const scan = src.slice(
      src.indexOf("for (const prefix of PREFIXES) {"),
      src.indexOf('it("no bare order-vocabulary'),
    );
    expect(scan).toContain("spellsPrefix(line, prefix)");
    expect(scan).not.toContain("line.includes");
    expect(spellsPrefix('const url = "http://x/layer:";', "layer:")).toBe(true);
    expect(spellsPrefix("const p = `layer:${id}`;", "layer:")).toBe(true);
  });

  it("teeth: a second prefix literal outside the owner is reported", () => {
    const owner = { rel: PREFIX_OWNER, src: 'const P = { LAYER: "layer:" };' };
    const duplicate = {
      rel: "layer/resolve/folderView.ts",
      src: 'const ROOT_LAYER_PREFIX = "layer:";',
    };
    expect(foreignPrefixOwners([owner, duplicate])).toEqual([
      'layer/resolve/folderView.ts:1: second owner of "layer:"',
    ]);
    const composite = {
      rel: "layer/resolve/folderView.ts",
      src: "const P = `layer:${id}`;",
    };
    expect(foreignPrefixOwners([owner, composite])).toEqual([
      'layer/resolve/folderView.ts:1: second owner of "layer:"',
    ]);
    const url = {
      rel: "layer/resolve/folderView.ts",
      src: 'const url = "http://x/layer:";',
    };
    expect(foreignPrefixOwners([owner, url])).toEqual([
      'layer/resolve/folderView.ts:1: second owner of "layer:"',
    ]);
    expect(
      foreignPrefixOwners([
        owner,
        { rel: "layer/resolve/folderView.ts", src: "const p = NODE_KEY_PREFIX.LAYER;" },
      ]),
    ).toEqual([]);
  });

  it("every allowlist entry names a real file:line", () => {
    const keys = new Set<string>();
    for (const root of ROOTS) {
      for (const dir of root.dirs) {
        for (const file of listTs(join(root.base, dir))) {
          const rel = relative(root.base, file).replace(/\\/g, "/");
          const keyBase =
            root.name === "layer" ? `layer/${rel}` : `${root.name}/${rel}`;
          const lines = readFileSync(file, "utf8").split("\n");
          lines.forEach((_, i) => keys.add(`${keyBase}:${i + 1}`));
        }
      }
    }
    const stale = Object.keys(ALLOW_ENTRIES).filter(k => !keys.has(k));
    expect(stale).toEqual([]);
  });
});
