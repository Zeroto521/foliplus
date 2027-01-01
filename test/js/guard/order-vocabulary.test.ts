import { asDouble } from "../fixture.js";
import { sourceFile } from "./kit/ast.js";
import { walkFiles } from "./kit/sourceScan.js";
// test/js/guard/order-vocabulary - the order-domain vocabulary is single-sourced
// in core/layer/model/kind.ts (ORDER_KIND, NODE_KEY_PREFIX) and core/layer/const.ts
// (ROLE). A bare "layer"/"folder"/"group"/"overlay"/"base" literal or a
// hand-concatenated "layer:"-style prefix anywhere in the order engine, the
// view adapter, or the LayerControl / HeatmapControl UI is a drift risk: a
// new kind added to the constants would not touch the literal sites. This
// guard flags them. Node-key prefixes ("layer:" / "folder:" / "group:") have
// exactly one definition site — model/kind.ts — even in layer-tier files
// outside the model/ owner module; a second prefix literal there is a new owner.
// Legitimate coincidental strings (UI owner tags, ARIA
// roles, dimension roles, the focus-disabled reason code "base", the row-noun
// single source, HeatmapControl translate("layer") / warnDeclaration("layer")) are
// registered in ALLOW_ENTRIES with a reason, so a NEW bare literal still fails.
import { readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  NODE_KEY_PREFIX,
  ORDER_KIND,
  ORDER_KIND_DESCRIPTOR,
  resolveView,
} from "#core/layer/index.js";

const ROOTS = [
  {
    name: "layer",
    base: join(process.cwd(), "foliplus/js/core/layer"),
    dirs: ["resolve"],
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

// Symbol anchors for legitimate coincidental literals. A rel:line lookup went
// stale whenever an import moved; each entry keeps its exact line anchor plus
// a nearby context and line hint, so small moves stay allowed while a NEW bare
// literal still fails.
type AllowEntry = {
  rel: string;
  nearLine: number;
  lineAnchor: string;
  contextAnchor: string;
  reason: string;
};

// Provenance: the main-side `rel:line` keys carried into this merge:
//   "LayerControl/ui/style/index.ts:454":
//   "LayerControl/ui/overlayPanel/attr.ts:243":
//   "LayerControl/ui/overlayPanel/filter.ts:509":
// The live allowlist below uses rel + anchors so an import move does not go stale.

// Provenance: the main-side `rel:line` keys carried into this merge (#1502):
//   "LayerControl/ui/style/index.ts:452":
//   "LayerControl/ui/overlayPanel/attr.ts:244":
//   "LayerControl/ui/overlayPanel/filter.ts:507":
// The live allowlist below uses rel + anchors so an import move does not go stale.
// Provenance (this merge): the Heatmap entries were relocated from
// extract.ts/manager.ts/ui.ts to scan/extract.ts, manager/core.ts and
// ui/panel.ts by the manager/+ui/ split (surface.ts was later folded into
// manager/composition.ts); main's
// reason strings are kept verbatim at the new mirrored paths.

const ALLOW_ENTRIES: readonly AllowEntry[] = [
  {
    rel: "LayerControl/const.ts",
    nearLine: 46,
    lineAnchor: 'identityOf("layer")',
    contextAnchor: "const IDENTITY =",
    reason:
      "the identity stem is the component name, not the ORDER vocabulary; the fields derive in core/lifecycle/componentIdentity",
  },
  {
    rel: "LayerControl/ui/focus/hint.ts",
    nearLine: 15,
    lineAnchor: '| "base"',
    contextAnchor: "type FocusDisabledReason =",
    reason:
      'FocusDisabledReason: "base" is a focus-disabled reason code (a basemap with no bounds), not the layer role; hint.ts:57 already compares ROLE.BASE',
  },
  {
    rel: "LayerControl/ui/rowNoun.ts",
    nearLine: 20,
    lineAnchor: 'LAYER: "layer",',
    contextAnchor: 'const ROW_NOUN = { LAYER: "layer",',
    reason: "ROW_NOUN.LAYER — single source for the row noun vocabulary",
  },
  {
    rel: "LayerControl/ui/rowNoun.ts",
    nearLine: 21,
    lineAnchor: 'FOLDER: "folder",',
    contextAnchor: 'LAYER: "layer", FOLDER: "folder",',
    reason: "ROW_NOUN.FOLDER — single source for the row noun vocabulary",
  },
  {
    rel: "LayerControl/ui/rowNoun.ts",
    nearLine: 22,
    lineAnchor: 'GROUP: "group",',
    contextAnchor: 'FOLDER: "folder", GROUP: "group",',
    reason: "ROW_NOUN.GROUP — single source for the row noun vocabulary",
  },
  {
    rel: "LayerControl/ui/style/dimTable.ts",
    nearLine: 37,
    lineAnchor: 'role: "layer" | "label";',
    contextAnchor: 'key: string; role: "layer" | "label";',
    reason:
      'StyleDimSpec.role: "layer" | "label" — the style panel dimension-role vocabulary, NOT the order node kind',
  },
  {
    rel: "LayerControl/ui/style/dimTable.ts",
    nearLine: 79,
    lineAnchor: 'const PANEL_ROLE = { LAYER: "layer", LABEL: "label" } as const;',
    contextAnchor: "const PANEL_ROLE = {",
    reason:
      'the panel role vocabulary owner: "layer"/"label" are panel roles, not order node kinds',
  },
  {
    rel: "LayerControl/ui/style/dimTable.ts",
    nearLine: 173,
    lineAnchor: "const dimsInRole = (",
    contextAnchor: "const dimsInRole = (",
    reason:
      'dimsInRole role param type "layer" | "label" — style panel dimension role vocabulary',
  },
  {
    rel: "LayerControl/ui/style/dimTable.ts",
    nearLine: 180,
    lineAnchor: "d => !d.isDelegatedOwned && d.role === PANEL_ROLE.LAYER,",
    contextAnchor:
      "const DELEGATED_DIM_ORDER: readonly string[] = STYLE_DIM_TABLE.filter( d => !d.isDelegatedOwned && d.role === PANEL_ROLE.LAYER,",
    reason:
      'DELEGATED_DIM_ORDER filter d.role === "layer" — style panel dimension role',
  },
  {
    rel: "LayerControl/ui/overlayPanel/filterBody.ts",
    nearLine: 317,
    lineAnchor: 'control.setAttribute("role", "group");',
    contextAnchor:
      'control.dataset.filterValue = FILTER_KIND.ENUM; control.setAttribute("role", "group");',
    reason: 'ARIA role="group" (DOM accessibility), not the order kind',
  },
  {
    rel: "LayerControl/ui/style/originalDetail.ts",
    nearLine: 197,
    lineAnchor: '{ role: "group" },',
    contextAnchor: 'CONST.CLASSES.STYLE_FILL_ORIGINAL_METHOD, { role: "group" },',
    reason: 'ARIA role="group" (DOM accessibility), not the order kind',
  },
  {
    rel: "LayerControl/ui/style/originalDetail.ts",
    nearLine: 214,
    lineAnchor: '{ role: "group" },',
    contextAnchor: 'CONST.CLASSES.STYLE_FILL_ORIGINAL_COUNT, { role: "group" },',
    reason: 'ARIA role="group" (DOM accessibility), not the order kind',
  },
  {
    rel: "LayerControl/ui/style/index.ts",
    nearLine: 457,
    lineAnchor: 'owner: "layer",',
    contextAnchor: 'const controller: PanelController = createPanel({ owner: "layer",',
    reason: 'createPanel owner:"layer" — UI panel owner tag, not the order kind',
  },
  {
    rel: "LayerControl/ui/overlayPanel/attr.ts",
    nearLine: 281,
    lineAnchor: 'owner: "layer",',
    contextAnchor: "const controller: PanelController = createPanel({",
    reason: 'createPanel owner:"layer" — UI panel owner tag',
  },
  {
    rel: "LayerControl/ui/overlayPanel/filter.ts",
    nearLine: 536,
    lineAnchor: 'owner: "layer",',
    contextAnchor: 'owner: "layer",',
    reason: 'createPanel owner:"layer" — UI panel owner tag',
  },
  {
    rel: "LayerControl/ui/overlayPanel/menu.ts",
    nearLine: 201,
    lineAnchor: 'owner: "layer",',
    contextAnchor: 'const controller: PanelController = createPanel({ owner: "layer",',
    reason: 'createPanel owner:"layer" — UI panel owner tag',
  },
  {
    rel: "LayerControl/ui/style/registry.ts",
    nearLine: 99,
    lineAnchor: 'const DIM_ORDER = dimsInRole("layer") as readonly string[];',
    contextAnchor: 'const DIM_ORDER = dimsInRole("layer") as readonly string[];',
    reason: 'dimsInRole("layer") — style panel dimension role',
  },
  {
    rel: "LayerControl/declared/const.ts",
    nearLine: 27,
    lineAnchor: 'FOLDER: "folder",',
    contextAnchor: 'ZOOM_RANGE: "zoom_range", FOLDER: "folder",',
    reason:
      'DECLARED_KEY.FOLDER: "folder" — the JS declared-key vocabulary single source (declared/const.ts), not the order node kind',
  },
  {
    rel: "HeatmapControl/scan/extract.ts",
    nearLine: 180,
    lineAnchor: 'm.warnDeclaration("layer", m.state.declaredLayer);',
    contextAnchor: 'm.warnDeclaration("layer", m.state.declaredLayer);',
    reason:
      'warnDeclaration("layer", ...) — Heatmap declaration kind (layer vs field), NOT order node kind; the declared layer now lives on the state holder',
  },
  {
    rel: "HeatmapControl/scan/extract.ts",
    nearLine: 234,
    lineAnchor:
      'const warnDeclaration = (m: HeatmapManager, kind: "layer" | "field", name: string) => {',
    contextAnchor:
      'const warnDeclaration = (m: HeatmapManager, kind: "layer" | "field", name: string) => {',
    reason:
      'warnDeclaration kind: "layer" | "field" — Heatmap declaration kind vocabulary',
  },
  {
    rel: "HeatmapControl/manager/core.ts",
    nearLine: 257,
    lineAnchor: 'warnDeclaration(kind: "layer" | "field", name: string): void {',
    contextAnchor: 'warnDeclaration(kind: "layer" | "field", name: string): void {',
    reason:
      'warnDeclaration(kind: "layer" | "field") — Heatmap declaration kind vocabulary',
  },
  {
    rel: "HeatmapControl/manager/composition.ts",
    nearLine: 84,
    lineAnchor: 'warnDeclaration: (kind: "layer" | "field", name: string) =>',
    contextAnchor:
      'invalidateEffectiveField: () => EXTRACT_METHODS.invalidateEffectiveField(host), warnDeclaration: (kind: "layer" | "field", name: string) => EXTRACT_METHODS.warnDeclaration(host, kind, name),',
    reason:
      'warnDeclaration(kind: "layer" | "field") — Heatmap declaration kind vocabulary',
  },
  {
    rel: "HeatmapControl/template.ts",
    nearLine: 24,
    lineAnchor:
      '<label class="${PANEL_CLASS.FORM_LABEL}">${translate("layer")}</label>',
    contextAnchor:
      '<div class="${PANEL_CLASS.FORM_ROW}"> <label class="${PANEL_CLASS.FORM_LABEL}">${translate("layer")}</label>',
    reason: 'translate("layer") — Heatmap locale key, not the order kind',
  },
  {
    rel: "HeatmapControl/ui/panel.ts",
    nearLine: 65,
    lineAnchor: 'ariaLabel: ctrl.translate("layer"),',
    contextAnchor:
      'nativeSelect: ctrl.layerSelect, ariaLabel: ctrl.translate("layer"),',
    reason: 'translate("layer") — Heatmap locale key, not the order kind',
  },
];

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
 *  the teeth below prove the check fails on a freshly added duplicate.
 *
 *  AST, not a text scan: a prefix counts only when it is spelled inside a real
 *  string/template quasi, so a comment or a regex can never be a false owner
 *  and the line number is the node's own start. */
const foreignPrefixOwners = (sources: { rel: string; src: string }[]): string[] => {
  const found: string[] = [];
  for (const { rel, src } of sources) {
    if (rel === PREFIX_OWNER) continue;
    const file = sourceFile(`${rel}.ts`, src);
    const report = (pos: number, spelled: string): void => {
      for (const prefix of PREFIXES) {
        if (!spelled.includes(prefix)) continue;
        const line = file.getLineAndCharacterOfPosition(pos).line + 1;
        found.push(`${rel}:${line}: second owner of "${prefix}"`);
      }
    };
    const visit = (node: ts.Node): void => {
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
        report(node.getStart(file), node.text);
      } else if (ts.isTemplateExpression(node)) {
        report(node.head.getStart(file), node.head.text);
        for (const span of node.templateSpans) {
          report(span.literal.getStart(file), span.literal.text);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return found;
};

describe("order-vocabulary guard", () => {
  const violations: string[] = [];
  let fileCount = 0;
  for (const root of ROOTS) {
    for (const dir of root.dirs) {
      const scanBase = join(root.base, dir);
      for (const file of walkFiles(scanBase, { extensions: [".ts"] })) {
        fileCount += 1;
        const rel = relative(root.base, file).replace(/\\/g, "/");
        const keyBase = root.name === "layer" ? `layer/${rel}` : `${root.name}/${rel}`;
        if (ALLOW_FILES.has(keyBase)) continue;
        const src = stripComments(readFileSync(file, "utf8"));
        const lines = src.split("\n");
        lines.forEach((line, i) => {
          const lineNo = i + 1;
          // Accept an exempt literal only inside its own source neighbourhood.
          // Moving a line by a few imports no longer invents a new drift, but a
          // new bare literal elsewhere in the file still has no matching anchor.
          const allowed = ALLOW_ENTRIES.some(entry => {
            if (entry.rel !== keyBase || Math.abs(lineNo - entry.nearLine) > 4) {
              return false;
            }
            const around = lines
              .slice(Math.max(0, entry.nearLine - 2), entry.nearLine + 1)
              .join(" ")
              .replace(/\s+/g, " ")
              .trim();
            return (
              around.includes(entry.contextAnchor) && line.includes(entry.lineAnchor)
            );
          });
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
    // invariant-red: test:no bare order-vocabulary literal or hand-made prefix in the engine/UI
    expect(fileCount).toBeGreaterThan(0);
    expect(violations).toEqual([]);
  });

  it("node-key prefixes have exactly one owner (model/kind.ts)", () => {
    const base = join(process.cwd(), "foliplus/js/core/layer");
    const sources = [...walkFiles(base, { extensions: [".ts"] })].map(file => ({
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
      src.indexOf("const violations"),
      src.indexOf('it("no bare order-vocabulary'),
    );
    expect(scan).toContain("spellsPrefix(line, prefix)");
    expect(scan).not.toContain("line.includes(word)");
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

  it("every allowlist entry still finds its anchor near the recorded line", () => {
    const linesByRel = new Map<string, string[]>();
    for (const root of ROOTS) {
      for (const dir of root.dirs) {
        for (const file of walkFiles(join(root.base, dir), { extensions: [".ts"] })) {
          const rel = relative(root.base, file).replace(/\\/g, "/");
          const keyBase =
            root.name === "layer" ? `layer/${rel}` : `${root.name}/${rel}`;
          linesByRel.set(keyBase, readFileSync(file, "utf8").split("\n"));
        }
      }
    }
    for (const entry of ALLOW_ENTRIES) {
      const lines = linesByRel.get(entry.rel);
      expect(lines, `${entry.rel}: allowlist names no source file`).toBeDefined();
      const around = (lines ?? [])
        .slice(Math.max(0, entry.nearLine - 2), entry.nearLine + 1)
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
      expect(
        around.includes(entry.contextAnchor),
        `${entry.rel}: near line ${entry.nearLine} lost ${entry.contextAnchor}`,
      ).toBe(true);
    }
  });

  it("teeth: a bare literal outside its anchor neighbourhood is still reported", () => {
    // Mirrors the live rowNoun LAYER entry (see ALLOW_ENTRIES above): the
    // anchor sits at its recorded nearLine (20), the context window reads
    // lines nearLine-1..nearLine+1, and a drift literal 5 lines below is
    // outside the +/-4 neighbourhood.
    const filler = Array.from({ length: 19 }, () => "// filler");
    const lines = [
      ...filler,
      'const ROW_NOUN = { LAYER: "layer",',
      '  FOLDER: "folder",',
      "};",
      'const drift = "layer";',
    ];
    const probe = {
      rel: "LayerControl/ui/rowNoun.ts",
      nearLine: 20,
      lineAnchor: 'LAYER: "layer",',
      contextAnchor: 'const ROW_NOUN = { LAYER: "layer",',
      reason: "synthetic",
    };
    const allowedAt = (lineNo: number): boolean =>
      Math.abs(lineNo - probe.nearLine) <= 4 &&
      lines
        .slice(Math.max(0, probe.nearLine - 2), probe.nearLine + 1)
        .join(" ")
        .includes(probe.contextAnchor) &&
      lines[lineNo - 1].includes(probe.lineAnchor);
    expect(allowedAt(20)).toBe(true);
    expect(allowedAt(25)).toBe(false);
  });
});

describe("kind descriptor is the single read source", () => {
  it("node-key prefixes are the descriptor\u2019s, pinned to their spelling", () => {
    // Literal pin: comparing the derived map to the descriptor again would stay
    // green if a descriptor prefix were renamed (for example layer: -> lyr:).
    expect(NODE_KEY_PREFIX).toEqual({
      LAYER: "layer:",
      FOLDER: "folder:",
      GROUP: "group:",
    });
    // And no second table: every descriptor prefix is unique.
    const prefixes = Object.values(ORDER_KIND_DESCRIPTOR).map(desc => desc.prefix);
    expect(new Set(prefixes).size).toBe(prefixes.length);
  });

  it("canContain stays a closed, kind-scoped permission set", () => {
    expect(ORDER_KIND_DESCRIPTOR[ORDER_KIND.LAYER].canContain).toEqual([]);
    expect(ORDER_KIND_DESCRIPTOR[ORDER_KIND.FOLDER].canContain).toEqual([
      ORDER_KIND.LAYER,
    ]);
    expect(ORDER_KIND_DESCRIPTOR[ORDER_KIND.GROUP].canContain).toEqual([
      ORDER_KIND.LAYER,
      ORDER_KIND.GROUP,
    ]);
  });

  it("isRoleScoped, depthCost and zContribution match the design contract", () => {
    expect(ORDER_KIND_DESCRIPTOR[ORDER_KIND.FOLDER].isRoleScoped).toBe(true);
    expect(ORDER_KIND_DESCRIPTOR[ORDER_KIND.LAYER].isRoleScoped).toBe(false);
    expect(ORDER_KIND_DESCRIPTOR[ORDER_KIND.GROUP].isRoleScoped).toBe(false);
    for (const kind of Object.values(ORDER_KIND)) {
      expect(ORDER_KIND_DESCRIPTOR[kind].depthCost).toBe(1);
      expect(ORDER_KIND_DESCRIPTOR[kind].zContribution).toBe("none");
    }
  });

  it("negative controls stay red for the four drift shapes", () => {
    expect(ORDER_KIND_DESCRIPTOR[ORDER_KIND.LAYER].canContain).not.toContain(
      ORDER_KIND.FOLDER,
    );
    expect(ORDER_KIND_DESCRIPTOR[ORDER_KIND.GROUP].isRoleScoped).not.toBe(true);
    const wrongRole = {
      ...ORDER_KIND_DESCRIPTOR,
      [ORDER_KIND.GROUP]: {
        ...ORDER_KIND_DESCRIPTOR[ORDER_KIND.GROUP],
        isRoleScoped: true,
      },
    };
    expect(wrongRole[ORDER_KIND.GROUP].isRoleScoped).toBe(
      !ORDER_KIND_DESCRIPTOR[ORDER_KIND.GROUP].isRoleScoped,
    );
    expect(
      foreignPrefixOwners([
        { rel: PREFIX_OWNER, src: 'const P = { LAYER: "layer:" };' },
        { rel: "layer/resolve/folderView.ts", src: 'const ROOT = "layer:";' },
      ]),
    ).toHaveLength(1);
  });
});

describe("kind descriptor owns the kind faces", () => {
  /** Every descriptor field, declarative facts and kind faces alike. A new
   *  field is added here once; the completeness test then fails for every
   *  descriptor that does not carry it, and the teeth test proves a deleted
   *  field is actually reported. */
  const KIND_DESCRIPTOR_FIELDS = [
    "prefix",
    "canContain",
    "depthCost",
    "zContribution",
    "isRoleScoped",
    "projectRow",
    "projectBranch",
    "validate",
  ] as const;

  const missingDescriptorFields = (descriptor: Record<string, unknown>): string[] =>
    KIND_DESCRIPTOR_FIELDS.filter(field => !(field in descriptor));

  it("every kind declares the full descriptor field set", () => {
    for (const kind of Object.values(ORDER_KIND)) {
      expect(
        missingDescriptorFields(
          asDouble<Record<string, unknown>>(ORDER_KIND_DESCRIPTOR[kind]),
        ),
        kind,
      ).toEqual([]);
    }
  });

  it("teeth: a deleted descriptor field is reported", () => {
    const clone: Record<string, unknown> = {
      ...ORDER_KIND_DESCRIPTOR[ORDER_KIND.LAYER],
    };
    delete clone.validate;
    expect(missingDescriptorFields(clone)).toEqual(["validate"]);
  });

  it("projectRow owns each kind's row face", () => {
    expect(
      ORDER_KIND_DESCRIPTOR[ORDER_KIND.LAYER].projectRow({
        kind: ORDER_KIND.LAYER,
        tombstone: true,
      }),
    ).toEqual({ isHidden: true });
    expect(
      ORDER_KIND_DESCRIPTOR[ORDER_KIND.FOLDER].projectRow({
        kind: ORDER_KIND.FOLDER,
        name: "roads",
      }),
    ).toEqual({ name: "roads" });
    expect(
      ORDER_KIND_DESCRIPTOR[ORDER_KIND.GROUP].projectRow({
        kind: ORDER_KIND.GROUP,
        name: "cluster",
      }),
    ).toEqual({ name: "cluster" });
    // A node without a kind-owned field contributes an empty face, not an
    // undefined-valued key: the view adapter spreads it over the shared frame.
    expect(
      ORDER_KIND_DESCRIPTOR[ORDER_KIND.LAYER].projectRow({ kind: ORDER_KIND.LAYER }),
    ).toEqual({});
    expect(
      ORDER_KIND_DESCRIPTOR[ORDER_KIND.FOLDER].projectRow({ kind: ORDER_KIND.FOLDER }),
    ).toEqual({});
    expect(
      ORDER_KIND_DESCRIPTOR[ORDER_KIND.GROUP].projectRow({ kind: ORDER_KIND.GROUP }),
    ).toEqual({});
  });

  it("projectBranch is null for a leaf and carries the subtree leaves for a branch", () => {
    expect(
      ORDER_KIND_DESCRIPTOR[ORDER_KIND.LAYER].projectBranch(
        { kind: ORDER_KIND.LAYER },
        ["layer:a"],
      ),
    ).toBeNull();
    expect(
      ORDER_KIND_DESCRIPTOR[ORDER_KIND.FOLDER].projectBranch(
        { kind: ORDER_KIND.FOLDER, name: "roads" },
        ["layer:a"],
      ),
    ).toEqual({ name: "roads", children: ["layer:a"] });
    // No name: the `?? ""` arm (a folder may exist before its name is set).
    expect(
      ORDER_KIND_DESCRIPTOR[ORDER_KIND.FOLDER].projectBranch(
        { kind: ORDER_KIND.FOLDER },
        ["layer:a"],
      ),
    ).toEqual({ name: "", children: ["layer:a"] });
    expect(
      ORDER_KIND_DESCRIPTOR[ORDER_KIND.GROUP].projectBranch(
        { kind: ORDER_KIND.GROUP },
        ["layer:a"],
      ),
    ).toEqual({ name: "", children: ["layer:a"] });
  });

  it("validate answers the role contract the document model states", () => {
    expect(
      ORDER_KIND_DESCRIPTOR[ORDER_KIND.FOLDER].validate({ kind: ORDER_KIND.FOLDER }),
    ).toBe("role-required");
    expect(
      ORDER_KIND_DESCRIPTOR[ORDER_KIND.FOLDER].validate({
        kind: ORDER_KIND.FOLDER,
        role: "overlay",
      }),
    ).toBeNull();
    expect(
      ORDER_KIND_DESCRIPTOR[ORDER_KIND.LAYER].validate({
        kind: ORDER_KIND.LAYER,
        role: "overlay",
      }),
    ).toBe("role-forbidden");
    expect(
      ORDER_KIND_DESCRIPTOR[ORDER_KIND.GROUP].validate({
        kind: ORDER_KIND.GROUP,
        role: "base",
      }),
    ).toBe("role-forbidden");
    expect(
      ORDER_KIND_DESCRIPTOR[ORDER_KIND.LAYER].validate({ kind: ORDER_KIND.LAYER }),
    ).toBeNull();
    expect(
      ORDER_KIND_DESCRIPTOR[ORDER_KIND.GROUP].validate({ kind: ORDER_KIND.GROUP }),
    ).toBeNull();
  });

  /** A line that special-cases GROUP outside the descriptor is a table
   *  bypass. core/layer is the scope: the panel still maps GROUP to its row
   *  kinds, and that is a UI projection, not an order-engine branch. */
  const groupBranchViolations = (
    sources: readonly { rel: string; src: string }[],
  ): string[] => {
    const violations: string[] = [];
    for (const { rel, src } of sources) {
      if (rel === "model/kind.ts") continue;
      stripComments(src)
        .split("\n")
        .forEach((line, i) => {
          if (line.includes("ORDER_KIND.GROUP")) violations.push(`${rel}:${i + 1}`);
        });
    }
    return violations;
  };

  it("teeth: GROUP has no special-case branch in core/layer outside the descriptor", () => {
    const base = join(process.cwd(), "foliplus/js/core/layer");
    const sources = [...walkFiles(base, { extensions: [".ts"] })].map(file => ({
      rel: relative(base, file).replace(/\\/g, "/"),
      src: readFileSync(file, "utf8"),
    }));
    expect(sources.length).toBeGreaterThan(0);
    expect(groupBranchViolations(sources)).toEqual([]);
    // The same predicate must report an injected bypass: a scan that cannot
    // fail is not a guard.
    expect(
      groupBranchViolations([
        {
          rel: "resolve/tree.ts",
          src: "if (node.kind === ORDER_KIND.GROUP) continue;",
        },
      ]),
    ).toEqual(["resolve/tree.ts:1"]);
  });

  /** A kind special-case or a hand-rolled role split outside the descriptor
   *  is a second implementation: resolve/tree must read only the faces, and
   *  operation must ask validate instead of re-deriving isRoleScoped. */
  const faceBypassViolations = (
    sources: readonly { rel: string; src: string }[],
  ): string[] => {
    const violations: string[] = [];
    for (const { rel, src } of sources) {
      stripComments(src)
        .split("\n")
        .forEach((line, i) => {
          if (rel === "resolve/tree.ts" && line.includes("ORDER_KIND.")) {
            violations.push(`${rel}:${i + 1}`);
          }
          if (rel === "command/operation.ts" && line.includes("isRoleScoped !==")) {
            violations.push(`${rel}:${i + 1}`);
          }
        });
    }
    return violations;
  };

  it("teeth: resolve and operation read the descriptor faces, never a kind branch", () => {
    const base = join(process.cwd(), "foliplus/js/core/layer");
    const sources = [...walkFiles(base, { extensions: [".ts"] })].map(file => ({
      rel: relative(base, file).replace(/\\/g, "/"),
      src: readFileSync(file, "utf8"),
    }));
    expect(sources.length).toBeGreaterThan(0);
    expect(faceBypassViolations(sources)).toEqual([]);
    expect(
      faceBypassViolations([
        {
          rel: "resolve/tree.ts",
          src: "if (node.kind === ORDER_KIND.LAYER) return [key];",
        },
        {
          rel: "command/operation.ts",
          src: "if (ORDER_KIND_DESCRIPTOR[kind].isRoleScoped !== (role !== undefined)) return doc;",
        },
      ]),
    ).toEqual(["resolve/tree.ts:1", "command/operation.ts:1"]);
  });
});

describe("descriptor faces agree with the resolve projection", () => {
  it("projects the same row and branch fields for one document", () => {
    // Parity pin: the descriptor faces are a second expression of what
    // resolve/tree projects. Until the follow-up wiring lands, this test is
    // the mechanism that keeps the two from drifting: any change to
    // one side's name/hidden/children answers RED here.
    const doc = asDouble<Parameters<typeof resolveView>[0]>({
      nodes: {
        "folder:overlay:roads": {
          kind: ORDER_KIND.FOLDER,
          parent: null,
          rank: "a0",
          name: "roads",
          role: "overlay",
        },
        "layer:a": {
          kind: ORDER_KIND.LAYER,
          parent: "folder:overlay:roads",
          rank: "a0",
          tombstone: true,
        },
        "group:overlay:g": {
          kind: ORDER_KIND.GROUP,
          parent: null,
          rank: "a1",
        },
        "layer:b": {
          kind: ORDER_KIND.LAYER,
          parent: "group:overlay:g",
          rank: "a0",
        },
      },
    });
    const view = resolveView(doc, () => true);
    expect(view.rows.length).toBeGreaterThan(0);
    expect(view.branches.length).toBe(2);
    for (const row of view.rows) {
      const face = ORDER_KIND_DESCRIPTOR[row.kind].projectRow(doc.nodes[row.key]);
      expect(face).toEqual(
        row.kind === ORDER_KIND.LAYER
          ? doc.nodes[row.key]?.tombstone === true
            ? { isHidden: true }
            : {}
          : row.name === undefined
            ? {}
            : { name: row.name },
      );
    }
    for (const branch of view.branches) {
      expect(
        ORDER_KIND_DESCRIPTOR[branch.kind].projectBranch(
          doc.nodes[branch.key],
          branch.children,
        ),
      ).toEqual({ name: branch.name, children: branch.children });
    }
  });
});

describe("node-record membership tests use own keys", () => {
  const JS_ROOT = join(process.cwd(), "foliplus/js");
  /** Exact production module count at the pin: a silently dropped directory is
   *  a reviewed change, not a smaller floor. Update when a module is added. */
  // 463 on the merged tree = main's 453 (view-change channel, presence
  // announcement funnel, intent channel) + the persistence kernel's nine modules (the
  // six core/persistence files, core/layer/model/layerDoc/intent.ts, MeasureControl/record.ts
  // and SearchControl/record.ts). The number is the measured walk of
  // foliplus/js, never a sum of two pins.
  // The core content channel adds one: 464.
  // This PR adds the core style funnel plus the border and style write parts.
  // The LayerDoc layout split adds record.ts and type.ts: 469.
  // The visibility change slice replaces intentChange with the change channel
  // and adds the visibility command and policy: 471.
  // The generated component registry adds one: 472.
  // The identity helper adds one: 473.
  // The actual-paint read adds core/layer/paint/read.ts: 474.
  // The prototype-safe helper adds platform/protoSafe.ts: 475.
  // The shared-helper refactor adds platform/object.ts and
  // ui/style/declaredFace.ts: 477.
  // The shared filter-frame protocol adds core/layer/runtime/filterFrame.ts: 478;
  // core/perMap.ts: 479.
  // The six dimension read seams add five modules (border exists): 484.
  // core/layer/model/type.ts (record runtime-facing types moved to the model): 485.
  // Main #2668 pins 484 (its own STATE vocabulary / key-modifier modules); this
  // branch adds core/event/origin.ts, so the merged tree measures 485 production
  // TS files. The pin is recomputed from the guard's own walk; no main hunk is
  // reverted.
  // core/value/string.ts (the one string gate) adds one module: 486.
  // core/leaflet/tileSnap.ts (the device-grid tile snap) adds one: 487;
  // core/leaflet/tileSnapClassName.ts (the snap class owner) adds one: 488.
  // The string gate moved to platform/string.ts (one implementation) and the
  // core/value/string.ts forwarding shell is removed, so the core value barrel
  // re-exports platform/string directly: 488.
  const PRODUCTION_FILES = 488;
  /** One membership test: a textual in test is an InKeyword binary expression. */
  type MembershipHit = { readonly file: string; readonly expr: string };
  /** Reviewed prototype-chain reads: capability probes. Keyed by file + exact
   *  expression text; a hit that disappears is stale. */
  const PROTO_ALLOWED: readonly {
    file: string;
    expr: string;
    reason: string;
  }[] = [
    // Capability probes: the inherited member IS the question.
    {
      file: "foliplus/js/control/FullscreenControl/api.ts",
      expr: '"fullscreenEnabled" in document',
      reason: "Document.prototype member; the inherited value is the point",
    },
    {
      file: "foliplus/js/control/LayerControl/controller.ts",
      expr: '"clearLayers" in layer',
      reason: "Leaflet method lives on the layer prototype, not the instance",
    },
    {
      file: "foliplus/js/control/LayerControl/controller.ts",
      expr: '"eachLayer" in layer',
      reason: "Leaflet method lives on the layer prototype, not the instance",
    },
    {
      file: "foliplus/js/platform/dom.ts",
      expr: '"appendChild" in val',
      reason: "Node.prototype member; the probe asks for the DOM method",
    },
  ];
  /** Reviewed union discriminants: `in` narrows an in-process union, never user
   *  input. A separate list so a probe excuse cannot hide a discriminant. */
  const DISC_ALLOWED: readonly {
    file: string;
    expr: string;
    reason: string;
  }[] = [
    // Union discriminants: in is the TS narrowing idiom on in-process objects.
    {
      file: "foliplus/js/control/LayerControl/ui/listPanel/list.ts",
      expr: '"key" in row.entry',
      reason: "union discriminant on an in-process row entry",
    },
    {
      file: "foliplus/js/core/layer/runtime/leafClassDiff.ts",
      expr: '"leaf" in subject',
      reason: "union discriminant for narrowing",
    },
    {
      file: "foliplus/js/core/layer/command/dispatch.ts",
      expr: '"doc" in cmd',
      reason: "internal command union discriminant",
    },
    {
      file: "foliplus/js/core/layer/command/dispatch.ts",
      expr: '"to" in transition',
      reason: "presence transition union discriminant",
    },
    {
      file: "foliplus/js/core/layer/resolve/filterEval.ts",
      expr: '"field" in prev',
      reason: "filter AST node discriminant",
    },
    {
      file: "foliplus/js/core/layer/runtime/traverse.ts",
      expr: '"feature" in child',
      reason: "Leaflet child shape narrowing on an in-process object",
    },
    {
      file: "foliplus/js/control/LayerControl/ui/listPanel/rowModel.ts",
      expr: "ORDER_KIND.LAYER in entry",
      reason:
        "closed entry/ref union discriminant; the object is an in-process projection, not user input",
    },
    {
      file: "foliplus/js/control/LayerControl/ui/listPanel/railAdapter.ts",
      expr: "ORDER_KIND.LAYER in entry",
      reason:
        "closed entry/ref union discriminant; the object is an in-process projection, not user input",
    },
    {
      file: "foliplus/js/control/LayerControl/ui/listPanel/cursor.ts",
      expr: '"members" in entry',
      reason:
        "closed entry union discriminant; the object is an in-process projection, not user input",
    },
    {
      file: "foliplus/js/control/LayerControl/ui/listPanel/railAdapter.ts",
      expr: '"members" in entry',
      reason:
        "closed entry/ref union discriminant; the object is an in-process projection, not user input",
    },
    {
      file: "foliplus/js/control/LayerControl/ui/listPanel/drag.ts",
      expr: '"members" in row.entry',
      reason:
        "closed entry/ref union discriminant; the object is an in-process projection, not user input",
    },
    {
      file: "foliplus/js/control/LayerControl/ui/listPanel/drag.ts",
      expr: '"members" in candidate',
      reason:
        "closed entry/ref union discriminant; the object is an in-process projection, not user input",
    },
    {
      file: "foliplus/js/control/LayerControl/ui/listPanel/drag.ts",
      expr: "ORDER_KIND.LAYER in candidate",
      reason:
        "closed entry/ref union discriminant; the object is an in-process projection, not user input",
    },
    {
      file: "foliplus/js/control/LayerControl/ui/listPanel/drag.ts",
      expr: '"members" in next',
      reason:
        "closed entry/ref union discriminant; the object is an in-process projection, not user input",
    },
    {
      file: "foliplus/js/control/LayerControl/ui/listPanel/drag.ts",
      expr: "ORDER_KIND.LAYER in next",
      reason:
        "closed entry/ref union discriminant; the object is an in-process projection, not user input",
    },
  ];
  /** Every InKeyword binary expression in one source text, with its file. */
  const membershipTests = (file: string, src: string): MembershipHit[] => {
    const sf = sourceFile(file, src);
    const out: MembershipHit[] = [];
    const visit = (node: ts.Node): void => {
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.InKeyword
      ) {
        out.push({ file, expr: node.getText(sf) });
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    return out;
  };
  const hitKey = (hit: { file: string; expr: string }): string =>
    `${hit.file}: ${hit.expr}`;
  /** Unregistered membership tests plus allowlist entries that no longer hit. */
  const membershipProblems = (
    hits: readonly MembershipHit[],
    allowed: readonly { file: string; expr: string }[] = [
      ...PROTO_ALLOWED,
      ...DISC_ALLOWED,
    ],
  ): string[] => {
    const allowedKeys = new Set(allowed.map(hitKey));
    const hitKeys = new Set(hits.map(hitKey));
    const problems: string[] = [];
    // A duplicated allowlist key would collapse in the Set above, so the exact
    // hit pin could pass while one entry is dead weight; report it explicitly.
    const seen = new Set<string>();
    for (const entry of allowed) {
      const key = hitKey(entry);
      if (seen.has(key)) problems.push(`${key}: duplicate allowlist entry`);
      seen.add(key);
    }
    for (const key of hitKeys) {
      if (!allowedKeys.has(key)) {
        problems.push(`${key} reads the prototype chain - use Object.hasOwn`);
      }
    }
    for (const key of allowedKeys) {
      if (!hitKeys.has(key)) problems.push(`${key}: stale allowlist entry`);
    }
    return problems;
  };
  const productionSources = (): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const file of walkFiles(JS_ROOT, { extensions: [".ts"] })) {
      out[relative(process.cwd(), file).split(sep).join("/")] = readFileSync(
        file,
        "utf8",
      );
    }
    return out;
  };

  // The full-tree scan parses every production module (the membership probe
  // visits each AST node), so the default 10s vitest timeout is too tight for
  // the green path — the count check alone used to fail first. 60s is the
  // measured wall of a cold parse, not a license to grow the tree unbounded.
  it("allows only the reviewed prototype-chain reads", () => {
    const sources = productionSources();
    expect(Object.keys(sources).length).toBe(PRODUCTION_FILES);
    const hits = Object.entries(sources).flatMap(([file, src]) =>
      membershipTests(file, src),
    );
    expect(membershipProblems(hits)).toEqual([]);
    // Non-empty on purpose: a list emptied by a refactor would make every stale
    // check below vacuous.
    expect(PROTO_ALLOWED.length).toBeGreaterThan(0);
    expect(DISC_ALLOWED.length).toBeGreaterThan(0);
    // Exact pin: one unregistered test or one vanished allowed read is red.
    expect(new Set(hits.map(hitKey)).size).toBe(
      PROTO_ALLOWED.length + DISC_ALLOWED.length,
    );
  }, 60_000);

  it("teeth: the AST sees membership tests only", () => {
    const scan = (src: string): MembershipHit[] => membershipTests("probe.ts", src);
    expect(scan("if (node.parent in nodes) return false;")).toHaveLength(1);
    expect(scan("for (const k in nodes) void k;")).toHaveLength(0);
    expect(scan("type M = { [K in LayerDocDomain]?: unknown };")).toHaveLength(0);
    expect(scan('const msg = "a in b";')).toHaveLength(0);
    expect(scan("// x in y")).toHaveLength(0);
  });

  it("teeth: a prototype-key injection is red", () => {
    // A new inherited read on a plain record must not slip in as a probe.
    expect(
      membershipProblems(
        [{ file: "probe.ts", expr: '"__proto__" in record' }],
        PROTO_ALLOWED,
      ),
    ).toContain(
      'probe.ts: "__proto__" in record reads the prototype chain - use Object.hasOwn',
    );
  });

  it("teeth: an unregistered test and a stale allowlist entry are red", () => {
    expect(
      membershipProblems([{ file: "probe.ts", expr: "key in record" }], []),
    ).toEqual([
      "probe.ts: key in record reads the prototype chain - use Object.hasOwn",
    ]);
    expect(
      membershipProblems([], [{ file: "probe.ts", expr: "key in record" }]),
    ).toEqual(["probe.ts: key in record: stale allowlist entry"]);
    expect(
      membershipProblems(
        [],
        [
          { file: "probe.ts", expr: "key in record" },
          { file: "probe.ts", expr: "key in record" },
        ],
      ),
    ).toContain("probe.ts: key in record: duplicate allowlist entry");
  });
});
