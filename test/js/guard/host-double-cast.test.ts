// test/js/guard/host-double-cast.test.ts — the host doubles stay declared once:
// the fetch and 2D-context suites keep their typed `vi.fn<typeof fetch>` /
// `canvasContextDouble` doubles instead of re-widening a fake with a
// `as unknown as` double assertion.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(".");

/** Every test file (and the one shared fixture) that declared a fetch or
 *  2D-context fake with a double assertion before the host-double batch. */
const HOST_DOUBLE_SUBJECTS = [
  "test/js/control/ExportControl/util.test.ts",
  "test/js/control/SearchControl/interaction.test.ts",
  "test/js/control/SearchControl/logic/lifecycle.test.ts",
  "test/js/control/SearchControl/logic/search.crs.test.ts",
  "test/js/control/SearchControl/logic/search.test.ts",
  "test/js/control/SearchControl/logic/search.url.test.ts",
  "test/js/control/ExportControl/renderer/fixture.ts",
  "test/js/control/ExportControl/renderer/marker.sprite.test.ts",
  "test/js/control/ExportControl/renderer/index.test.ts",
  "test/js/control/HeatmapControl/render/canvas.test.ts",
  "test/js/control/HeatmapControl/render/index.test.ts",
  "test/js/control/LayerControl/label/canvas.test.ts",
  "test/js/core/layer/api.test.ts",
  "test/js/core/layer/paint/canvasAlpha.test.ts",
  "test/js/perf/heatmapProjection.bench.test.ts",
  "test/js/perf/render.test.ts",
] as const;

/** The double assertions the batch removed: a `as unknown as` pair that told
 *  tsc the fake had nothing to prove against the host type it claims to be. */
const DOUBLE_ASSERTIONS = [
  "as unknown as typeof fetch",
  "as unknown as CanvasRenderingContext2D",
] as const;

/** The one home the two doubles are declared in. */
const SHARED_DOUBLE = "test/js/hostDouble.fixture.ts";

const read = (rel: string): string => readFileSync(resolve(ROOT, rel), "utf8");

const doubleAssertionsIn = (text: string): string[] =>
  DOUBLE_ASSERTIONS.filter(assertion => text.includes(assertion));

const scan = (sources: ReadonlyArray<{ rel: string; text: string }>): string[] =>
  sources.flatMap(({ rel, text }) =>
    doubleAssertionsIn(text).map(assertion => `${rel}: ${assertion}`),
  );

describe("host doubles keep their single typed declaration", () => {
  const sources = HOST_DOUBLE_SUBJECTS.map(rel => ({ rel, text: read(rel) }));

  it("scans every host-double subject and each is non-empty", () => {
    expect(HOST_DOUBLE_SUBJECTS).toHaveLength(16);
    for (const { rel, text } of sources) {
      expect(text.length, `${rel} must be readable`).toBeGreaterThan(200);
    }
  });

  it("no subject re-widens a host double with a double assertion", () => {
    expect(scan(sources)).toEqual([]);
  });

  it("the shared fixture declares each double once and asserts once", () => {
    const shared = read(SHARED_DOUBLE);
    expect(shared).toContain("const jsonResponse =");
    expect(shared).toContain("const canvasContextDouble =");
    expect(doubleAssertionsIn(shared)).toEqual([]);
    // The assertion itself, not the doc comment that names it: one place in
    // the fixture may declare the subset object to be the context.
    expect(shared.match(/ as CanvasContextDouble\b/g) ?? []).toHaveLength(1);
  });

  it("teeth: an injected double assertion is reported for either host type", () => {
    const sources = [
      {
        rel: "injected.test.ts",
        text: "const f = vi.fn() as unknown as typeof fetch;\nconst c = null as unknown as CanvasRenderingContext2D;",
      },
    ];
    expect(scan(sources)).toEqual([
      "injected.test.ts: as unknown as typeof fetch",
      "injected.test.ts: as unknown as CanvasRenderingContext2D",
    ]);
  });
});
