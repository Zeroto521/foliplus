// test/js/guard/filter-source-unique — first-party filter sources stay layer-unique.
//
// `source` is one layer-level filter channel: the public LayerAPI addresses a
// slot by (layerId, source) and the store keeps one host per pair. A control
// must therefore use a stable, layer-unique source name, never a generic word
// or another control's name. This guard pins the three first-party producers and
// rejects any new raw source literal; third-party naming is documented in
// layer-api.md (reverse-domain/package prefix) and enforced at registration by
// the one-host-per-source rule.
import { walkProductionTs } from "./shared/source-scan.js";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const JS = join(ROOT, "foliplus", "js");
const read = (rel: string): string =>
  readFileSync(join(JS, rel), "utf8").replace(/\r\n/g, "\n");

/** One entry per allowed registration site. The key is `file|source expr`.
 *  Every first-party source is either a built-in constant owned by its one
 *  control, or Heatmap's selected layer id (unique per layer). */
const SOURCE_ALLOWED: Record<string, string> = {
  "control/HeatmapControl/scan/filter.ts|sourceId":
    "Heatmap keys its filter by the selected layer id, which is unique per layer",
  "control/LayerControl/domain/filterHost.ts|FILTER_SOURCE.GENERIC":
    "the generic slot is core-reserved and owned by LayerControl",
  "control/MeasureControl/manager/index.ts|FILTER_SOURCE.MEASURE":
    "the measure slot is core-reserved and owned by MeasureControl",
};

/** The balanced object argument of every `registerFilterHost({ ... })` call. */
const registrationArgs = (src: string): string[] => {
  const out: string[] = [];
  const marker = "registerFilterHost({";
  let from = 0;
  while ((from = src.indexOf(marker, from)) >= 0) {
    let depth = 1;
    let i = from + marker.length;
    for (; i < src.length && depth > 0; i += 1) {
      if (src[i] === "{") depth += 1;
      else if (src[i] === "}") depth -= 1;
    }
    out.push(src.slice(from + marker.length, i - 1));
    from = i;
  }
  return out;
};

const sourceOf = (args: string): string | null => {
  const match = /source:\s*("[^"]*"|'[^']*'|[A-Za-z0-9_.]+)/.exec(args);
  return match ? match[1] : null;
};

/** Every first-party registration as `file|source`, in tree order. */
const registrations = (files: Map<string, string>): string[] => {
  const out: string[] = [];
  for (const [file, src] of files) {
    for (const args of registrationArgs(src)) {
      const source = sourceOf(args);
      out.push(`${file}|${source ?? "<missing>"}`);
    }
  }
  return out;
};

const productionFiles = (): Map<string, string> => {
  const out = new Map<string, string>();
  for (const file of walkProductionTs(JS)) {
    out.set(
      relative(JS, file).replace(/\\/g, "/"),
      readFileSync(file, "utf8").replace(/\r\n/g, "\n"),
    );
  }
  return out;
};

describe("filter source is one layer-level channel", () => {
  it("registers every first-party source through the reviewed allowlist", () => {
    const found = registrations(productionFiles());
    expect(found.length).toBeGreaterThanOrEqual(3);
    expect(found.filter(entry => SOURCE_ALLOWED[entry] === undefined)).toEqual([]);
    // Stale entries: a registration that moved or disappeared must be re-reviewed.
    expect(Object.keys(SOURCE_ALLOWED).filter(key => !found.includes(key))).toEqual([]);
  });

  it("keeps Heatmap's source the selected layer id and refuses built-ins", () => {
    const heat = read("control/HeatmapControl/scan/filter.ts");
    expect(heat).toMatch(
      /ensureFilterHost\s*=\s*\(m: HeatmapManager, sourceId: string\)/,
    );
    expect(heat).toMatch(/isBuiltinFilterSource\(sourceId\)/);
    expect(heat).toMatch(
      /const queueFilter[\s\S]*?const sourceId = m\.selectedLayerId;[\s\S]*?filterFrame\.add\(sourceId, filter\)/,
    );
    expect(heat).toMatch(
      /if \(m\.selectedLayerId\) commitFilter\(m, m\.selectedLayerId, filter\)/,
    );
  });

  it("RED: a new raw source literal is rejected", () => {
    const files = productionFiles();
    files.set(
      "control/Probe/index.ts",
      'api.registerFilterHost({ layerId: "L1", source: "value", host });',
    );
    expect(registrations(files)).toContain('control/Probe/index.ts|"value"');
    expect(SOURCE_ALLOWED['control/Probe/index.ts|"value"']).toBeUndefined();
  });

  it("RED: another control's reserved source is rejected", () => {
    const files = productionFiles();
    files.set(
      "control/Probe/index.ts",
      "api.registerFilterHost({ layerId: id, source: FILTER_SOURCE.GENERIC, host });",
    );
    expect(registrations(files)).toContain(
      "control/Probe/index.ts|FILTER_SOURCE.GENERIC",
    );
    expect(
      SOURCE_ALLOWED["control/Probe/index.ts|FILTER_SOURCE.GENERIC"],
    ).toBeUndefined();
  });
});
