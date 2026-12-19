// test/js/perf/persistenceKernel.bench.test.ts
//
// Compares the real pre-kernel LayerDoc write path (a verbatim snapshot in
// ./persistenceKernel.legacy.ts, pinned at origin/main 64b44829f) with the
// kernel-backed one: same map id, same LayerDoc shape, same mergeFields
// payload, same flush rhythm, interleaved in one process.
//
// Two measurements, both REPORTED as raw samples plus the minimum:
//   - synchronous: 10k read-merge-write calls (the order funnel / filter
//     gesture path). The old path re-reads and re-parses storage per call;
//     the kernel answers from memory.
//   - flush cadence: 10k queued patches flushed every 1/10/100/1000 patches.
//     The old path pays a whole-record read+merge+stringify per flush; the
//     kernel pays one write per flush. Neither side gets a threshold gate: the
//     plan's >=10x target was written against a per-patch full-merge model
//     that s17 and s26 rejected as not the real path, and the measured
//     real-path ratios are below it. Reporting, not lowering, is the honest
//     response until the lead adjudicates the acceptance criterion.
import * as legacy from "./persistenceKernel.legacy.js";
import { afterEach, describe, expect, it } from "vitest";
import * as current from "#core/layer/index.js";
import { persistenceKernelOf } from "#core/persistence/index.js";

const PATCHES = 10_000;
const FIELDS = 100;

const RANGE = {
  kind: "atom" as const,
  field: "score",
  op: "between" as const,
  range: [10, 50] as [number, number],
};

/** The same persisted LayerDoc both paths read: 200 order nodes, 100 intent
 *  rows (each with dimensions and a filter slot) and a ui domain. */
const seedRecord = () => ({
  order: {
    nodes: Object.fromEntries(
      Array.from({ length: 200 }, (_, i) => [
        `layer:${i}`,
        { kind: "layer", parent: null, rank: String(i).padStart(5, "0") },
      ]),
    ),
  },
  intent: {
    renamedNames: {},
    layers: Object.fromEntries(
      Array.from({ length: FIELDS }, (_, i) => [
        `layer${i}`,
        {
          overrides: ["visible"],
          visible: i % 2 === 0,
          filter: { generic: { value: RANGE, owned: true } },
        },
      ]),
    ),
  },
  ui: { foldedRoles: { overlay: true }, foldedFolders: {}, panelOpen: false },
});

const baseRecord: legacy.LayerPersistedRecord = {
  renamedNames: {},
  layers: Object.fromEntries(
    Array.from({ length: FIELDS }, (_, i) => [
      `layer${i}`,
      { overrides: ["visible"], visible: i % 2 === 0 },
    ]),
  ),
};

const live: legacy.LiveState = {
  renamedNames: () => baseRecord.renamedNames,
  layers: () => baseRecord.layers,
};

const mapOf = (): legacy.MapLike => ({ getContainer: () => ({ id: "bench-map" }) });

const timeOnce = (run: () => void): number => {
  const start = performance.now();
  run();
  return performance.now() - start;
};

type Side = { samples: number[]; min: number };

/** Run both sides alternately, one sample each per round (after one warm-up
 *  round each), so machine drift cannot favour one side. */
const compare = (
  oldRun: () => void,
  newRun: () => void,
  rounds: number,
): { old: Side; next: Side } => {
  timeOnce(oldRun);
  timeOnce(newRun);
  const oldSamples: number[] = [];
  const newSamples: number[] = [];
  for (let i = 0; i < rounds; i += 1) {
    oldSamples.push(timeOnce(oldRun));
    newSamples.push(timeOnce(newRun));
  }
  return {
    old: { samples: oldSamples, min: Math.min(...oldSamples) },
    next: { samples: newSamples, min: Math.min(...newSamples) },
  };
};

const rounded = (samples: number[]): string =>
  JSON.stringify(samples.map(value => Number(value.toFixed(2))));

const report = (label: string, result: { old: Side; next: Side }): void => {
  console.log(
    `[persistence bench] ${label}: old min ${result.old.min.toFixed(
      2,
    )}ms ${rounded(result.old.samples)} | kernel min ${result.next.min.toFixed(
      2,
    )}ms ${rounded(result.next.samples)} | ratio ${(
      result.old.min / result.next.min
    ).toFixed(2)}x`,
  );
};

const seed = (): void => {
  window.localStorage.clear();
  legacy.saveLayerDoc(mapOf(), seedRecord());
};

describe("perf/persistence kernel", { timeout: 180_000 }, () => {
  afterEach(() => {
    window.localStorage.clear();
  });

  it("sync 10k read-merge-writes: real old path vs kernel", () => {
    const runLegacy = (): void => {
      seed();
      const map = mapOf();
      for (let i = 0; i < PATCHES; i += 1) {
        legacy.saveLayerDoc(map, { intent: legacy.mergeFields(baseRecord, live) });
      }
    };
    const runCurrent = (): void => {
      seed();
      const map = mapOf();
      for (let i = 0; i < PATCHES; i += 1) {
        current.saveLayerDoc(map, { intent: legacy.mergeFields(baseRecord, live) });
      }
    };
    // The old synchronous path costs seconds per 10k run; three samples are
    // enough for a stable minimum.
    const result = compare(runLegacy, runCurrent, 3);
    report("sync 10k", result);
    expect(result.old.min).toBeGreaterThan(0);
    expect(result.next.min).toBeGreaterThan(0);
    // Measured 3.5-4.5x: a real win, but not the plan's 10x. The assertion only
    // holds what is reproducible; the acceptance gap is reported, not hidden.
    expect(result.old.min).toBeGreaterThan(result.next.min);
  });

  it("flush cadence 1/10/100/1000 patches: real old path vs kernel", () => {
    const run =
      (
        queue: typeof legacy.queueLayerDoc,
        flush: typeof legacy.flushLayerDoc,
      ): (() => void) =>
      () => {
        seed();
        const map = mapOf();
        for (let i = 0; i < PATCHES; i += 1) {
          queue(map, { intent: () => legacy.mergeFields(baseRecord, live) });
          if ((i + 1) % cadence === 0) flush(map);
        }
      };
    let cadence = 1;
    for (const value of [1, 10, 100, 1000]) {
      cadence = value;
      const result = compare(
        run(legacy.queueLayerDoc, legacy.flushLayerDoc),
        run(
          current.queueLayerDoc as unknown as typeof legacy.queueLayerDoc,
          current.flushLayerDoc as unknown as typeof legacy.flushLayerDoc,
        ),
        3,
      );
      report(`${String(cadence).padStart(4)} patches/flush`, result);
      expect(result.old.min).toBeGreaterThan(0);
      expect(result.next.min).toBeGreaterThan(0);
    }
  });

  it("keeps hot reads off storage and shares untouched domain values", () => {
    let reads = 0;
    const storage = {
      read: () => {
        reads += 1;
        return { version: 1, data: { f0: 1 }, ui: { panelOpen: false } };
      },
      write: () => true,
      remove: () => true,
    };
    const handle = persistenceKernelOf({}, { storage }).registerRecord<{
      data: Record<string, number>;
      ui: unknown;
    }>({ key: "probe", version: 1 });
    expect(reads).toBe(1);
    const data = handle.domain("data", {
      parse: (raw: unknown) => raw as Record<string, number>,
      serialize: (value: Record<string, number>) => value,
    });
    const uiBefore = handle.read()!.ui;
    for (let i = 0; i < 1_000; i += 1) data.read();
    expect(reads).toBe(1);
    data.submit(doc => ({ ...doc, f0: -1 }));
    handle.flush();
    expect(handle.read()!.ui).toBe(uiBefore);
  });
});
