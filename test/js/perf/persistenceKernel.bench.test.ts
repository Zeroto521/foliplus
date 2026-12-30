// test/js/perf/persistenceKernel.bench.test.ts
//
// Compares the real pre-kernel LayerDoc write path (a function-level verbatim
// snapshot in ./persistenceKernel.legacy.ts, source-pinned at 64b44829f) with
// the kernel-backed one: same map id, same LayerDoc shape, same mergeFields
// payload, same flush rhythm, interleaved in one process.
//
// Headline: the production debounce path with a flush rhythm of 1/10/100/1000
// patches per flush (the old queue keeps one lazy resolver per domain and
// serializes once per flush). The fully synchronous 10k read-merge-writes is a
// worst-case reference only: it is a real old entry point but not the intent
// debounce path, so its ratio is not comparable to the cadence numbers.
//
// Wall-clock is REPORTED (raw samples + minimum), never gated: the plan's
// >=10x target was written against a per-patch full-merge model that s17 and
// s26 rejected, and the real-path ratios are below it. The acceptance
// criterion is the lead's/user's to confirm; until then this file asserts the
// mechanical invariants (counters, identity), not a duration.
import * as legacy from "./persistenceKernel.legacy.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as current from "#core/layer/index.js";
import { persistenceKernelOf } from "#core/persistence/index.js";
import * as Storage from "#platform/storage.js";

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
  ui: { foldedRoles: { overlay: true }, foldedFolders: {}, isPanelOpen: false },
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

/** One logical writer per map: the bench drives a single intent owner. */
const WRITER: object = {};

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

/** Counters of one cadence run, both sides. The kernel's counters come from its
 *  own stats; the old path's I/O is counted by spying on the platform helpers. */
type RunEvidence = {
  flushes: number;
  oldSaves: number;
  oldLoads: number;
  kernelReads: number;
  kernelSerializes: number;
  kernelWrites: number;
  kernelPending: number;
  readsAfterHotReads: number;
  untouchedUiShared: boolean;
  untouchedOrderShared: boolean;
};

const cadenceEvidence = (cadence: number): RunEvidence => {
  const flushes = PATCHES / cadence;
  // Old path: real queue + flush entry points.
  seed();
  const oldMap = mapOf();
  const save = vi.spyOn(Storage, "saveRecord");
  const load = vi.spyOn(Storage, "loadRecord");
  for (let i = 0; i < PATCHES; i += 1) {
    legacy.queueLayerDoc(oldMap, {
      intent: () => legacy.mergeFields(baseRecord, live),
    });
    if ((i + 1) % cadence === 0) legacy.flushLayerDoc(oldMap);
  }
  const oldSaves = save.mock.calls.length;
  const oldLoads = load.mock.calls.length;
  save.mockRestore();
  load.mockRestore();
  // Kernel path: the same facade workload, with the write payload observed.
  seed();
  const kernelMap = mapOf();
  let firstUi: unknown;
  let firstOrder: unknown;
  let untouchedUiShared = true;
  let untouchedOrderShared = true;
  const kernelSave = vi.spyOn(Storage, "saveRecord");
  persistenceKernelOf(kernelMap);
  for (let i = 0; i < PATCHES; i += 1) {
    current
      .layerIntentDomainOf(kernelMap, WRITER)
      .submitReplace(
        () => legacy.mergeFields(baseRecord, live) as unknown as current.LayerIntentDoc,
      );
    if ((i + 1) % cadence === 0) current.flushLayerDoc(kernelMap);
  }
  for (const [, value] of kernelSave.mock.calls) {
    const envelope = value as Record<string, unknown>;
    if (firstUi === undefined) firstUi = envelope.ui;
    else if (envelope.ui !== firstUi) untouchedUiShared = false;
    if (firstOrder === undefined) firstOrder = envelope.order;
    else if (envelope.order !== firstOrder) untouchedOrderShared = false;
  }
  kernelSave.mockRestore();
  const handle = persistenceKernelOf(kernelMap).registerRecord({
    key: legacy.layerDocKeyOf(kernelMap),
    version: legacy.RECORD_VERSION,
  });
  const stats = handle.stats();
  handle.read();
  handle.read();
  const afterHotReads = handle.stats();
  return {
    flushes,
    oldSaves,
    oldLoads,
    kernelReads: stats.reads,
    kernelSerializes: stats.serializes,
    kernelWrites: stats.writes,
    kernelPending: stats.pending,
    readsAfterHotReads: afterHotReads.reads,
    untouchedUiShared,
    untouchedOrderShared,
  };
};

describe("perf/persistence kernel", { timeout: 180_000 }, () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it("flush cadence 1/10/100/1000: mechanical invariants hold on both paths", () => {
    for (const cadence of [1, 10, 100, 1000]) {
      const evidence = cadenceEvidence(cadence);
      // Old path: one whole-record write per flush and at least one read.
      expect(evidence.oldSaves, `${cadence}/flush old writes`).toBe(evidence.flushes);
      expect(evidence.oldLoads, `${cadence}/flush old reads`).toBe(evidence.flushes);
      // Kernel: one startup read, then one serialize + one write per flush.
      expect(evidence.kernelReads, `${cadence}/flush startup reads`).toBe(1);
      expect(evidence.kernelSerializes, `${cadence}/flush serializes`).toBe(
        evidence.flushes,
      );
      expect(evidence.kernelWrites, `${cadence}/flush writes`).toBe(evidence.flushes);
      expect(evidence.kernelPending).toBe(0);
      // Hot reads are memory only.
      expect(evidence.readsAfterHotReads).toBe(1);
      // Structural sharing: domains nobody wrote keep their exact reference
      // across every flush (no deep copy of the whole record).
      expect(evidence.untouchedUiShared).toBe(true);
      expect(evidence.untouchedOrderShared).toBe(true);
    }
  });

  it("flush cadence 1/10/100/1000: real old path vs kernel (reported, not gated)", () => {
    /** The kernel side speaks through the typed intent owner; the legacy queue
     *  takes a lazy patch object. This adapter keeps both sides on the same
     *  cadence and payload. */
    const queueKernel: typeof legacy.queueLayerDoc = (map, patch) => {
      current.layerIntentDomainOf(map, WRITER).submitReplace(() => {
        const value = patch.intent;
        return typeof value === "function" ? value() : value;
      });
    };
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
        run(queueKernel, current.flushLayerDoc),
        3,
      );
      report(`${String(cadence).padStart(4)} patches/flush`, result);
    }
  });

  it("sync 10k read-merge-writes: worst-case reference only", () => {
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
      const intent = current.layerIntentDomainOf(map, WRITER);
      for (let i = 0; i < PATCHES; i += 1) {
        intent.submitSync(
          () =>
            legacy.mergeFields(baseRecord, live) as unknown as current.LayerIntentDoc,
        );
      }
    };
    const result = compare(runLegacy, runCurrent, 3);
    report("sync 10k (worst case, not the debounce path)", result);
    // No ratio gate: this path is not the intent debounce path.
    expect(result.old.min).toBeGreaterThan(0);
    expect(result.next.min).toBeGreaterThan(0);
  });
});
