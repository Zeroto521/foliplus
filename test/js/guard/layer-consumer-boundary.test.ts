import { LAYER_CONSUMERS } from "./shared/layerConsumers.js";
import { walkFiles } from "./shared/source-scan.js";
// Static boundary for first-party layer consumers (Search/Heatmap/Measure):
// public LayerAPI + event symbols only, never panel DOM, core internals or a
// second registry/DOM read of layer state.
// The consumer list lives in shared/layerConsumers.ts; this file owns the
// rules and their burn-down admissions.
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const CONSUMERS = LAYER_CONSUMERS.map(({ name, dir }) => ({
  name,
  dir: resolve(process.cwd(), dir),
}));

/** The rule is one table so the real-tree scan and the injected RED proof
 *  cannot drift apart. Every rule names the read path it forbids. */
const RULES = [
  { label: "rowView import", re: /from\s+\S*rowView\.js/ },
  { label: "roleBlocks import", re: /from\s+\S*roleBlocks/ },
  {
    label: "deep core/layer import",
    re: /from\s+["'][^"']*[/#]core\/layer\/(?!index\.js)/,
  },
  { label: "panel DOM selector", re: /data-layer-id|\.foliplus-layer-item/ },
  { label: "raw Leaflet layer walk", re: /\beachLayer\s*\(/ },
  { label: "registry read-back", re: /(?:LayerAPI[!?]?\.|\bapi\.)layers\b/ },
  { label: "type scan read-back", re: /getLayersByType\s*\(/ },
] as const;

const violations = (src: string): string[] =>
  RULES.filter(rule => rule.re.test(src)).map(rule => rule.label);

/** One violation, with the file normalised to a repo-relative path so an
 *  admission is a stable identity rather than an absolute checkout path. */
type Hit = { consumer: string; file: string; rule: string };

/** One admitted violation: why it is still there and the card that owns it.
 *  The same shape as the public-surface admissions: a burn-down entry, never a
 *  second whitelist. */
type Admission = { reason: string; card: string };
type AdmissionMap = Record<string, Record<string, Admission>>;

const ADMISSION_FILE = resolve(
  process.cwd(),
  "test/js/guard/layer-consumer-admissions.json",
);
const MIN_REASON = 20;
const CARD = /^#\d+$/;

const admissionMap = (): AdmissionMap =>
  JSON.parse(readFileSync(ADMISSION_FILE, "utf8")) as AdmissionMap;

/** Every disagreement between the hits and the admissions: an unadmitted hit,
 *  an admission with no hit (stale), a thin reason or a malformed card. */
const admissionProblems = (hits: readonly Hit[], list: AdmissionMap): string[] => {
  const problems: string[] = [];
  const seen = new Set(hits.map(hit => `${hit.file}\u0000${hit.rule}`));
  for (const hit of hits) {
    if (list[hit.file]?.[hit.rule] === undefined) {
      problems.push(`${hit.consumer}: ${hit.file}: ${hit.rule}: no admission`);
    }
  }
  for (const [file, rules] of Object.entries(list)) {
    for (const [rule, admission] of Object.entries(rules)) {
      const id = `${file}: ${rule}`;
      if (!seen.has(`${file}\u0000${rule}`)) problems.push(`${id}: stale admission`);
      if (admission.reason.trim().length < MIN_REASON) {
        problems.push(`${id}: admission reason is too short`);
      }
      if (!CARD.test(admission.card)) {
        problems.push(`${id}: admission card is not #<number>`);
      }
    }
  }
  return problems;
};

/** Every rule hit in every consumer directory, as an admission key. */
const consumerHits = (): Hit[] =>
  CONSUMERS.flatMap(({ name, dir }) =>
    [...walkFiles(dir, { extensions: [".ts"] })].flatMap(file =>
      violations(readFileSync(file, "utf8")).map(rule => ({
        consumer: name,
        file: relative(process.cwd(), file).replace(/\\/g, "/"),
        rule,
      })),
    ),
  );

/** The model tier is the bottom of core/layer: resolve projects it, never the
 *  reverse. import-boundary only polices tier-to-tier edges, so the model ->
 *  resolve direction needs its own scan (one rule, same walker). */
const MODEL_DIR = resolve(process.cwd(), "foliplus", "js", "core", "layer", "model");
const MODEL_RULES = [
  { label: "resolve import", re: /from\s+["'][^"']*resolve\/[^"']+["']/ },
] as const;

/** Every first-party control directory that reads layer state must have a
 *  CONSUMERS row, or the scan silently skips it. The panel owner is the only
 *  documented non-consumer: it renders the control surface instead of reading
 *  it. */
const CONTROL_DIR = resolve(process.cwd(), "foliplus", "js", "control");
const NON_CONSUMER: Record<string, string> = {
  LayerControl: "the panel owner renders the control surface, it does not consume it",
  FullscreenControl: "map chrome: it reads no layer state",
  LocateControl: "map chrome: it reads no layer state",
  ScaleControl: "map chrome: it reads no layer state",
};
const scanProblems = (
  dirs: readonly string[],
  consumers: readonly string[],
  allowlist: Record<string, string>,
): string[] => {
  if (!dirs.length) return ["no control directory was scanned"];
  const covered = new Set(consumers);
  const problems = dirs
    .filter(dir => !covered.has(dir) && !Object.hasOwn(allowlist, dir))
    .map(dir => `${dir}: no CONSUMERS row and no NON_CONSUMER reason`);
  for (const dir of Object.keys(allowlist)) {
    if (!dirs.includes(dir)) {
      problems.push(
        `${dir}: stale NON_CONSUMER row (the directory is gone or is a consumer now)`,
      );
    }
  }
  return problems;
};
const controlDirs = (): string[] =>
  [
    ...new Set(
      [...walkFiles(CONTROL_DIR, { extensions: [".ts"] })].map(
        file => relative(CONTROL_DIR, file).split(/[\\/]/)[0],
      ),
    ),
  ].sort();

const modelViolations = (sources: Map<string, string>): string[] => {
  const out: string[] = [];
  for (const [rel, src] of sources) {
    for (const rule of MODEL_RULES) {
      if (rule.re.test(src)) out.push(`${rel}: ${rule.label}`);
    }
  }
  return out;
};

const modelSources = (): Map<string, string> =>
  new Map(
    [...walkFiles(MODEL_DIR, { extensions: [".ts"] })].map(
      file =>
        [
          relative(MODEL_DIR, file).replace(/\\/g, "/"),
          readFileSync(file, "utf8"),
        ] as const,
    ),
  );

describe("layer consumer boundary guard", () => {
  it("keeps every first-party consumer free of panel DOM and core internals", () => {
    expect(admissionProblems(consumerHits(), admissionMap())).toEqual([]);
  });

  it("goes RED on an unadmitted hit and GREEN once it is admitted", () => {
    const hit: Hit = {
      consumer: "HeatmapControl",
      file: "foliplus/js/control/HeatmapControl/probe.ts",
      rule: "registry read-back",
    };
    expect(admissionProblems([hit], {})).toContain(
      `${hit.consumer}: ${hit.file}: ${hit.rule}: no admission`,
    );
    expect(
      admissionProblems([hit], {
        [hit.file]: {
          [hit.rule]: {
            reason: "a reason that survives the length gate",
            card: "#1776",
          },
        },
      }),
    ).toEqual([]);
  });

  it("goes RED on a stale, thin or uncarded admission", () => {
    const file = "foliplus/js/control/HeatmapControl/probe.ts";
    const rule = "registry read-back";
    const reason = "a reason that survives the length gate";
    expect(
      admissionProblems([], { [file]: { [rule]: { reason, card: "#1776" } } }),
    ).toContain(`${file}: ${rule}: stale admission`);
    const hit: Hit = { consumer: "HeatmapControl", file, rule };
    expect(
      admissionProblems([hit], {
        [file]: { [rule]: { reason: "short", card: "#1776" } },
      }),
    ).toContain(`${file}: ${rule}: admission reason is too short`);
    expect(
      admissionProblems([hit], { [file]: { [rule]: { reason, card: "1776" } } }),
    ).toContain(`${file}: ${rule}: admission card is not #<number>`);
  });

  it("covers every first-party control directory", () => {
    expect(CONSUMERS.length).toBeGreaterThan(0);
    expect(
      scanProblems(
        controlDirs(),
        CONSUMERS.map(c => c.name),
        NON_CONSUMER,
      ),
    ).toEqual([]);
  });

  it("goes RED on an uncovered directory, a stale row and an empty scan", () => {
    expect(
      scanProblems(["SearchControl", "NewControl"], ["SearchControl"], {}),
    ).toEqual(["NewControl: no CONSUMERS row and no NON_CONSUMER reason"]);
    expect(scanProblems(["SearchControl"], ["SearchControl"], { Gone: "x" })).toEqual([
      "Gone: stale NON_CONSUMER row (the directory is gone or is a consumer now)",
    ]);
    expect(scanProblems([], [], {})).toEqual(["no control directory was scanned"]);
  });

  it("rejects synthetic violations for every rule (injected RED)", () => {
    const samples = [
      'import { rowView } from "../LayerControl/ui/listPanel/rowView.js";',
      'import { roleBlocks } from "../LayerControl/ui/listPanel/roleBlocks.js";',
      // Split literal: the import-boundary guard scans this file's source too,
      // so the synthetic specifier must not appear contiguously here.
      'import { buildRows } from "#core/layer/' + 'resolve/rows.js";',
      'querySelector("[data-layer-id]")',
      "map.eachLayer(layer => {});",
      "const info = map.foliplus!.LayerAPI!.layers[0];",
      'api.getLayersByType("point")',
    ];
    samples.forEach((sample, i) => {
      expect(violations(sample)).toContain(RULES[i].label);
    });
  });
});

describe("layer model boundary guard", () => {
  it("keeps every model module free of a resolve import", () => {
    const sources = modelSources();
    expect(sources.size).toBeGreaterThan(0);
    expect(sources.has("kind.ts")).toBe(true);
    expect(modelViolations(sources)).toEqual([]);
  });

  it("goes RED on a resolve import in the model", () => {
    const sources = modelSources();
    // Split literal: the import-boundary guard scans this file's source too,
    // so the synthetic specifier must not appear contiguously here.
    sources.set(
      "injected.ts",
      'import { resolveView } from "../resolve/' + 'view.js";',
    );
    expect(modelViolations(sources)).toEqual(["injected.ts: resolve import"]);
  });
});
