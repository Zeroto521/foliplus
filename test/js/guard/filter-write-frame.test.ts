// test/js/guard/filter-write-frame — panel-originated filter writes are coalesced per source in one frame.
// The public setFilter and teardown flush the queue; dispose drops pending writes. A capability
// bound back to the synchronous setter, a missing flush, or a missing dispose silently restores
// the per-slider repaint storm this guard exists to prevent.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const read = (file: string): string =>
  readFileSync(resolve(ROOT, file), "utf8").replace(/\r\n/g, "\n");
const HEAT_INIT = "foliplus/js/control/HeatmapControl/render/init.ts";
const HEAT_FILTER = "foliplus/js/control/HeatmapControl/scan/filter.ts";
const HEAT_ENTRY = "foliplus/js/control/HeatmapControl/index.ts";
const MEAS_MANAGER = "foliplus/js/control/MeasureControl/manager/index.ts";
const MEAS_FILTER = "foliplus/js/control/MeasureControl/manager/filter.ts";

const stripComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

describe("filter write frame", () => {
  it("binds both capability setters to the queued write, never the synchronous one", () => {
    expect(read(HEAT_INIT)).toMatch(/filterSetter:\s*m\.queueFilter\.bind\(m\)/);
    expect(read(MEAS_MANAGER)).toMatch(
      /filterSetter:\s*filter => this\.queueFilter\(filter\)/,
    );
  });

  it("public setters flush pending writes before committing", () => {
    const heat = stripComments(read(HEAT_FILTER));
    const meas = stripComments(read(MEAS_FILTER));
    expect(heat).toMatch(
      /const setFilter[\s\S]*?m\.flushFilterFrame\(\);[\s\S]*?commitFilter/,
    );
    expect(meas).toMatch(
      /const setFilter[\s\S]*?host\.flushFilterFrame\(\);[\s\S]*?commitFilter/,
    );
  });

  it("both teardown paths flush then dispose the frame", () => {
    const heat = read(HEAT_ENTRY);
    const meas = read(MEAS_MANAGER);
    for (const src of [heat, meas]) {
      const flush = src.indexOf('["flush-filter-frame"');
      const dispose = src.indexOf('["dispose-filter-frame"');
      expect(flush).toBeGreaterThanOrEqual(0);
      expect(dispose).toBeGreaterThanOrEqual(0);
      expect(flush).toBeLessThan(dispose);
    }
  });

  it("RED: a capability bound back to setFilter is detected", () => {
    const rogue = read(HEAT_INIT).replace(
      /filterSetter:\s*m\.queueFilter\.bind\(m\)/,
      "filterSetter: m.setFilter.bind(m)",
    );
    expect(rogue).toMatch(/filterSetter:\s*m\.setFilter\.bind\(m\)/);
    expect(read(HEAT_INIT)).not.toMatch(/filterSetter:\s*m\.setFilter\.bind\(m\)/);
  });

  it("RED: a missing flush in the public setter is detected", () => {
    const src = stripComments(read(HEAT_FILTER));
    const rogue = src.replace(
      /const setFilter[\s\S]*?m\.flushFilterFrame\(\);\n/,
      "const setFilter = (m, filter) => {\n",
    );
    expect(rogue).not.toMatch(
      /const setFilter[\s\S]*?m\.flushFilterFrame\(\);[\s\S]*?commitFilter/,
    );
    expect(src).toMatch(
      /const setFilter[\s\S]*?m\.flushFilterFrame\(\);[\s\S]*?commitFilter/,
    );
  });

  it("RED: a removed dispose step is detected", () => {
    const src = read(HEAT_ENTRY);
    const rogue = src.replace(
      '["dispose-filter-frame", () => this.manager?.disposeFilterFrame?.()],\n',
      "",
    );
    expect(rogue).not.toContain('["dispose-filter-frame"');
    expect(src).toContain('["dispose-filter-frame"');
  });
});
