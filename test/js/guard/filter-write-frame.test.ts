// test/js/guard/filter-write-frame — panel-originated filter writes are coalesced per source in one frame.
// The public setFilter and teardown flush the queue; dispose drops pending writes. A capability
// bound back to the synchronous setter, a missing flush, or a missing dispose silently restores
// the per-slider repaint storm this guard exists to prevent.
import { stripComments } from "./shared/source-scan.js";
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

/** The `commitFilter` declaration body, comments stripped. */
const commitBody = (src: string): string => {
  const code = stripComments(src);
  const start = code.indexOf("const commitFilter");
  const end = code.indexOf("\n};", start);
  return start < 0 || end < 0 ? "" : code.slice(start, end);
};

/** The reset arm is the region before the first plain FILTER dispatch: both
 *  controls write it as an if/else or a ternary, so the order is the contract. */
const resetProblems = (src: string): string[] => {
  const body = commitBody(src);
  if (!body) return ["commitFilter not found"];
  const branch = body.indexOf("filter === undefined");
  const reset = body.indexOf("LAYER_COMMAND.FILTER_RESET");
  const set = body.search(/LAYER_COMMAND\.FILTER(?!_)/);
  const problems: string[] = [];
  if (branch < 0) problems.push("commitFilter must branch on filter === undefined");
  if (!(branch >= 0 && reset > branch && set > reset)) {
    problems.push("reset arm must dispatch FILTER_RESET before the FILTER arm");
  }
  const resetArm = reset >= 0 && set > reset ? body.slice(reset, set) : "";
  if (!/source:/.test(resetArm)) problems.push("reset arm must name its source");
  if (/value:\s*filter/.test(resetArm)) {
    problems.push("reset arm must not carry a value");
  }
  if (set >= 0 && !/value:\s*filter/.test(body.slice(set))) {
    problems.push("set arm must carry the filter value");
  }
  return problems;
};

/** The queue must forward the raw value: undefined is a reset, not a no-op. */
const queueProblems = (src: string): string[] => {
  const code = stripComments(src);
  const start = code.indexOf("const queueFilter");
  const end = code.indexOf("\n};", start);
  const body = start < 0 || end < 0 ? "" : code.slice(start, end);
  if (!body) return ["queueFilter not found"];
  const problems: string[] = [];
  const addLine = body.split("\n").find(line => line.includes("filterFrame.add")) ?? "";
  if (!/^\s*(m|host)\.filterFrame\.add\(/.test(addLine)) {
    problems.push("queueFilter must call filterFrame.add unconditionally");
  }
  if (!/filterFrame\.add\([^)]*filter\)/.test(body)) {
    problems.push("queueFilter must pass the filter through");
  }
  if (/if\s*\(\s*!\s*filter\s*\)/.test(body)) {
    problems.push("queueFilter must not drop an undefined (reset) write");
  }
  if (/filter\s*\?\?/.test(body)) {
    problems.push("queueFilter must not replace the filter");
  }
  return problems;
};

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

  it("commits reset and set writes through their own command", () => {
    for (const file of [HEAT_FILTER, MEAS_FILTER]) {
      expect(resetProblems(read(file)), file).toEqual([]);
    }
  });

  it("queues a reset like any other write (last value wins)", () => {
    for (const file of [HEAT_FILTER, MEAS_FILTER]) {
      expect(queueProblems(read(file)), file).toEqual([]);
    }
  });

  it("RED: a reset dispatched as a plain set is detected", () => {
    const src = read(HEAT_FILTER);
    const rogue = src.replace("LAYER_COMMAND.FILTER_RESET", "LAYER_COMMAND.FILTER");
    expect(rogue).not.toBe(src);
    expect(resetProblems(rogue)).not.toEqual([]);
    expect(resetProblems(src)).toEqual([]);
  });

  it("RED: a queue that drops reset writes is detected", () => {
    const src = read(MEAS_FILTER);
    const rogue = src.replace(
      "host.filterFrame.add(FILTER_SOURCE.MEASURE, filter);",
      "if (filter) host.filterFrame.add(FILTER_SOURCE.MEASURE, filter);",
    );
    expect(rogue).not.toBe(src);
    expect(queueProblems(rogue)).not.toEqual([]);
    expect(queueProblems(src)).toEqual([]);
  });
});
