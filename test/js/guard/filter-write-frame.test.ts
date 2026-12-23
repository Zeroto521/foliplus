// test/js/guard/filter-write-frame — panel-originated filter writes are coalesced per source in one frame.
// The shared frame protocol owns the reset/set dispatch and the unconditional queue; the two
// controls only supply their source and post-commit tail. The public setFilter and teardown
// flush the queue; dispose drops pending writes. A capability bound back to the synchronous
// setter, a reset dispatched as a set, a dropped reset write, a missing flush, or a missing
// dispose silently restores the per-slider repaint storm this guard exists to prevent.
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
const CORE_FRAME = "foliplus/js/core/layer/runtime/filterFrame.ts";

/** One declaration body (an arrow function or a method), comments stripped.
 *  The body ends at the first blank line: every scanned declaration is a short
 *  standalone helper. */
const bodyOf = (src: string, marker: string): string => {
  const code = stripComments(src);
  const start = code.indexOf(marker);
  if (start < 0) return "";
  const end = code.indexOf("\n\n", start);
  return start < 0 || end < 0 ? "" : code.slice(start, end);
};

/** The reset arm is the region before the first plain FILTER dispatch. The
 *  shared protocol writes it as a ternary, so the order is the contract. */
const resetProblems = (src: string): string[] => {
  const body = bodyOf(src, "const commitFilterFrame");
  if (!body) return ["commitFilterFrame not found"];
  const branch = body.indexOf("filter === undefined");
  const reset = body.indexOf("LAYER_COMMAND.FILTER_RESET");
  const set = body.search(/LAYER_COMMAND\.FILTER(?!_)/);
  const problems: string[] = [];
  if (branch < 0) {
    problems.push("commitFilterFrame must branch on filter === undefined");
  }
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

/** The shared queue must forward the raw value: undefined is a reset, not a
 *  no-op. The controls' own queue wrappers must not add a truthiness guard. */
const queueProblems = (src: string): string[] => {
  const body = bodyOf(src, "const queueFilterFrame");
  if (!body) return ["queueFilterFrame not found"];
  const problems: string[] = [];
  const addLine = body.split("\n").find(line => line.includes("filterFrame.add")) ?? "";
  if (!/^\s*host\.filterFrame\.add\(/.test(addLine)) {
    problems.push("queueFilterFrame must call filterFrame.add unconditionally");
  }
  if (!/filterFrame\.add\([^)]*filter\)/.test(body)) {
    problems.push("queueFilterFrame must pass the filter through");
  }
  if (/if\s*\(\s*!\s*filter\s*\)/.test(body)) {
    problems.push("queueFilterFrame must not drop an undefined (reset) write");
  }
  if (/filter\s*\?\?/.test(body)) {
    problems.push("queueFilterFrame must not replace the filter");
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
    expect(resetProblems(read(CORE_FRAME)), CORE_FRAME).toEqual([]);
    // Each control delegates with its own source; neither keeps a dispatch copy.
    expect(read(HEAT_FILTER)).toMatch(/commitFilterFrame\(m, sourceId, filter\)/);
    expect(read(MEAS_FILTER)).toMatch(
      /commitFilterFrame\(host, FILTER_SOURCE\.MEASURE, filter\)/,
    );
  });

  it("queues a reset like any other write (last value wins)", () => {
    expect(queueProblems(read(CORE_FRAME)), CORE_FRAME).toEqual([]);
    for (const file of [HEAT_FILTER, MEAS_FILTER]) {
      const queue = bodyOf(read(file), "const queueFilter");
      expect(queue, file).toContain("queueFilterFrame(");
      expect(queue, file).not.toMatch(/if\s*\(\s*!\s*filter\s*\)/);
    }
  });

  it("RED: a reset dispatched as a plain set is detected", () => {
    const src = read(CORE_FRAME);
    const rogue = src.replace("LAYER_COMMAND.FILTER_RESET", "LAYER_COMMAND.FILTER");
    expect(rogue).not.toBe(src);
    expect(resetProblems(rogue)).not.toEqual([]);
    expect(resetProblems(src)).toEqual([]);
  });

  it("RED: a queue that drops reset writes is detected", () => {
    const src = read(CORE_FRAME);
    const rogue = src.replace(
      "host.filterFrame.add(source, filter);",
      "if (filter) host.filterFrame.add(source, filter);",
    );
    expect(rogue).not.toBe(src);
    expect(queueProblems(rogue)).not.toEqual([]);
    expect(queueProblems(src)).toEqual([]);
  });
});
