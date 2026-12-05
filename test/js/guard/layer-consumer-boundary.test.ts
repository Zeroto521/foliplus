// Static boundary for first-party layer consumers (Search/Heatmap/Measure):
// public LayerAPI + event symbols only, never panel DOM, core internals or a
// second registry/DOM read of layer state.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const CONSUMERS = [
  {
    name: "SearchControl",
    dir: resolve(process.cwd(), "foliplus", "js", "control", "SearchControl"),
  },
  {
    name: "HeatmapControl",
    dir: resolve(process.cwd(), "foliplus", "js", "control", "HeatmapControl"),
  },
  {
    name: "MeasureControl",
    dir: resolve(process.cwd(), "foliplus", "js", "control", "MeasureControl"),
  },
];

const walk = (dir: string): string[] => {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (name.endsWith(".ts")) out.push(p);
  }
  return out;
};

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

describe("layer consumer boundary guard", () => {
  it("keeps every first-party consumer free of panel DOM and core internals", () => {
    const hits = CONSUMERS.flatMap(({ name, dir }) =>
      walk(dir).flatMap(file =>
        violations(readFileSync(file, "utf8")).map(v => `${name}: ${file}: ${v}`),
      ),
    );
    expect(hits).toEqual([]);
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
