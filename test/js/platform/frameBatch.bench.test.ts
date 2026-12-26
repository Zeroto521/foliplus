// test/js/platform/frameBatch.bench — 12k slider writes, batched vs direct.
//
// Wall-clock numbers are reported, not gated absolutely: CI asserts the apply
// counts and that batching stays far below the direct time, so a slow runner
// cannot fake a red (a fixed millisecond bound did exactly that on Windows).
// The per-test timeout is raised too: 12 direct passes over 12k features can
// exceed the 10 s default on a loaded machine, independent of the assertion.
import { asLayer } from "#test/core/fixture.js";
import { describe, expect, it, vi } from "vitest";
import { filterLeafSet } from "#core/layer/index.js";
import { type FrameScheduler, createFrameBatch } from "#platform/frameBatch.js";

const N = 12000;
const features = Array.from({ length: N }, (_unused, i) => ({
  leaf: asLayer({ id: i }),
  fields: { v: i % 2000 },
}));
const steps = Array.from({ length: 19 }, (_unused, i) => ({
  kind: "atom" as const,
  field: "v",
  op: "between" as const,
  range: [i * 10, i * 10 + 100] as readonly [number, number],
}));
const scheduler: FrameScheduler = {
  schedule: flush => {
    queueMicrotask(flush);
    return 0;
  },
  cancel: () => {},
};
const timed = (run: () => void): number => {
  const start = performance.now();
  run();
  return performance.now() - start;
};
const median = (xs: number[]): number =>
  [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;

describe("12k slider frame", () => {
  it("turns 19 scans into one and stays under the loose bound", () => {
    let directScans = 0;
    const directApply = () => {
      directScans += 1;
      filterLeafSet(features, steps[directScans % steps.length]);
    };
    let batchedScans = 0;
    const batch = createFrameBatch<string, (typeof steps)[number]>((_id, filter) => {
      batchedScans += 1;
      filterLeafSet(features, filter);
    }, scheduler);

    for (let i = 0; i < steps.length; i += 1) {
      directApply();
      batch.add("layer", steps[i]);
    }
    batch.flushNow();
    expect(directScans).toBe(19);
    expect(batchedScans).toBe(1);

    for (let warm = 0; warm < 3; warm += 1) {
      for (let i = 0; i < steps.length; i += 1) directApply();
      for (const step of steps) batch.add("layer", step);
      batch.flushNow();
    }
    directScans = 0;
    batchedScans = 0;
    const directTimes = Array.from({ length: 12 }, () =>
      timed(() => {
        for (let i = 0; i < steps.length; i += 1) directApply();
      }),
    );
    const batchedTimes = Array.from({ length: 12 }, () => {
      const start = performance.now();
      for (const step of steps) batch.add("layer", step);
      batch.flushNow();
      return performance.now() - start;
    });
    const d = median(directTimes);
    const b = median(batchedTimes);
    console.log(
      `12k slider median ms: direct 19 scans ${d.toFixed(3)}, batched 1 scan ${b.toFixed(3)}`,
    );
    expect(directScans).toBe(19 * 12);
    expect(batchedScans).toBe(12);
    // Relative, not absolute: the batch does one scan where direct does 19, so
    // it must stay far below the direct median on any runner speed.
    expect(b).toBeLessThan(d / 5);
    expect(vi.isMockFunction(batch.flushNow)).toBe(false);
  }, 60_000);
});
