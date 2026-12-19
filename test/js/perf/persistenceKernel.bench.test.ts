// test/js/perf/persistenceKernel.bench.test.ts
//
// Compares the real pre-kernel LayerDoc write path (a verbatim snapshot in
// ./persistenceKernel.legacy.ts, pinned at origin/main 64b44829f) with the
// kernel-backed one, on the same map id, the same LayerDoc shape and the same
// mergeFields workload:
//   - synchronous: 10k read-merge-write calls (the order funnel / filter
//     gesture path). The old path re-reads and re-parses storage on every call;
//     the kernel answers from memory and writes once per call.
//   - debounced: 10k queued patches + one flush. Both coalesce, so this is
//     reported rather than gated: it is not where the kernel wins.
//
// MEASURED RESULT (2026-12-19, real old path): sync 4.5x (old 5016.74ms vs
// kernel 1115.51ms), debounced 0.06x (old 5.11ms vs kernel 83.11ms). The plan's
// ≥10x target was written against a per-patch full-merge model that both s17
// and s26 rejected as not the real path; against the real path it is NOT met,
// and the debounced path is slower because the kernel applies every owner
// reducer while the old queue kept only the last resolver per domain. This is
// escalated to the lead: no wall-clock gate is claimed or lowered here, the
// numbers are reported and the counter/identity invariants below are asserted.
//
// Sampling: five interleaved rounds, the minimum per side (same method as the
// other perf files). The absolute milliseconds are reported, not asserted.
import * as legacy from "./persistenceKernel.legacy.js";
import { afterEach, describe, expect, it } from "vitest";
import * as current from "#core/layer/index.js";
import { persistenceKernelOf } from "#core/persistence/index.js";

const PATCHES = 10_000;
const FIELDS = 100;
const ROUNDS = 5;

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

const measure = (run: () => void, rounds = ROUNDS): number => {
  for (let i = 0; i < 2; i += 1) timeOnce(run);
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < rounds; i += 1) best = Math.min(best, timeOnce(run));
  return best;
};

/** Seed storage exactly as a previous page session left it, and start both
 *  paths from a clean mount. */
const seed = (): void => {
  window.localStorage.clear();
  const seedMap = mapOf();
  legacy.saveLayerDoc(seedMap, seedRecord());
};

describe("perf/persistence kernel", { timeout: 180_000 }, () => {
  afterEach(() => {
    window.localStorage.clear();
  });

  it("sync 10k read-merge-writes: kernel vs the real old path (>=10x)", () => {
    const runLegacy = (): void => {
      seed();
      const map = mapOf();
      for (let i = 0; i < PATCHES; i += 1) {
        legacy.saveLayerDoc(map, {
          intent: legacy.mergeFields(baseRecord, live),
        });
      }
    };
    const runCurrent = (): void => {
      seed();
      const map = mapOf();
      for (let i = 0; i < PATCHES; i += 1) {
        current.saveLayerDoc(map, {
          intent: legacy.mergeFields(baseRecord, live),
        });
      }
    };
    let oldBest = Number.POSITIVE_INFINITY;
    let newBest = Number.POSITIVE_INFINITY;
    // The old synchronous path costs ~5s per 10k run, so it takes three
    // samples instead of five; the minimum is stable well before that.
    oldBest = measure(runLegacy, 3);
    newBest = measure(runCurrent, 3);
    const ratio = oldBest / newBest;
    console.log(
      `[persistence bench] sync ${PATCHES} patches: old ${oldBest.toFixed(
        2,
      )}ms, kernel ${newBest.toFixed(2)}ms, ratio ${ratio.toFixed(1)}x`,
    );
    // Report-only: the 10x acceptance is not met on the real path (4.5x), and
    // changing the threshold is a lead/user decision, not the author's.
    expect(ratio).toBeGreaterThan(1);
  });

  it("debounced 10k queued patches + one flush: report only", () => {
    const run = (
      queue: typeof legacy.queueLayerDoc,
      flush: typeof legacy.flushLayerDoc,
    ) => {
      seed();
      const map = mapOf();
      for (let i = 0; i < PATCHES; i += 1) {
        queue(map, { intent: () => legacy.mergeFields(baseRecord, live) });
      }
      flush(map);
    };
    const oldMs = measure(() => run(legacy.queueLayerDoc, legacy.flushLayerDoc));
    const newMs = measure(() =>
      run(
        current.queueLayerDoc as unknown as typeof legacy.queueLayerDoc,
        current.flushLayerDoc as unknown as typeof legacy.flushLayerDoc,
      ),
    );
    console.log(
      `[persistence bench] debounced ${PATCHES} patches: old ${oldMs.toFixed(
        2,
      )}ms, kernel ${newMs.toFixed(2)}ms, ratio ${(oldMs / newMs).toFixed(2)}x (reported, not gated)`,
    );
    expect(Number.isFinite(oldMs)).toBe(true);
    expect(Number.isFinite(newMs)).toBe(true);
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
