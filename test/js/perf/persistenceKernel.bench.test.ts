// test/js/perf/persistenceKernel.bench.test.ts
//
// The kernel's two cost contracts, measured:
//   - a hot apply is O(touched): 10k patches into one 100-field domain cost
//     about one object spread each, while the pre-kernel path (merge the whole
//     record, then stringify it) pays the record size on every patch;
//   - a flush is one serialize + one write per record, and startup is one read
//     + one record parse.
//
// The ratio gate is a lower bound (10x) with the plan's sampling method: five
// interleaved rounds, the minimum per side. The absolute milliseconds are
// reported, not asserted: a fixed ceiling measures the host, not the code.
import { describe, expect, it } from "vitest";
import { persistenceKernelOf } from "#core/persistence/index.js";

const PATCHES = 10_000;
const FIELDS = 100;
const ROUNDS = 5;

/** The real record shape this kernel replaces: one LayerDoc with an order
 *  domain, a 100-layer intent domain and a ui domain. The patch touches one
 *  intent layer, so the old path paid the whole record on every patch while
 *  the kernel copies only the intent domain. */
const order: Record<string, { rank: string }> = Object.fromEntries(
  Array.from({ length: 200 }, (_, i) => [
    `node${i}`,
    { rank: String(i).padStart(5, "0") },
  ]),
);
const layers: Record<string, { overrides: string[]; label?: object }> =
  Object.fromEntries(
    Array.from({ length: FIELDS }, (_, i) => [
      `layer${i}`,
      {
        overrides: ["visible"],
        label: { show: true, field: `f${i}`, color: "#123456" },
      },
    ]),
  );
const ui = { foldedRoles: { overlay: true }, foldedFolders: {}, panelOpen: false };
const stored = { version: 2, order, intent: { layers }, ui };

const codec = {
  parse: (raw: unknown): { layers: typeof layers } => raw as { layers: typeof layers },
  serialize: (value: { layers: typeof layers }): unknown => value,
};

/** One real kernel run: register, patch 10k times through the typed handle and
 *  flush once. Returns the elapsed apply+flush time and the observed counters. */
const runKernel = (): { ms: number; stats: Record<string, number> } => {
  let writes = 0;
  const storage = {
    read: () => stored,
    write: (): boolean => {
      writes += 1;
      return true;
    },
    remove: () => true,
  };
  const handle = persistenceKernelOf({}, { storage, debounceMs: 100 }).registerRecord<{
    intent: { layers: typeof layers };
  }>({ key: "bench", version: 2 });
  const domain = handle.domain("intent", codec);
  const start = performance.now();
  for (let i = 0; i < PATCHES; i += 1) {
    const id = `layer${i % FIELDS}`;
    domain.submit(doc => ({
      layers: { ...doc!.layers, [id]: { ...doc!.layers[id]!, overrides: [`p${i}`] } },
    }));
  }
  handle.flush();
  const ms = performance.now() - start;
  const stats = handle.stats() as unknown as Record<string, number>;
  return { ms, stats: { ...stats, storageWrites: writes } };
};

/** The pre-kernel path: every patch merges the whole record and serializes it.
 *  The sink keeps the work observable so the engine cannot elide it. */
const runBaseline = (): number => {
  let record = stored;
  let sink = 0;
  const start = performance.now();
  for (let i = 0; i < PATCHES; i += 1) {
    const id = `layer${i % FIELDS}`;
    record = {
      ...record,
      intent: {
        layers: {
          ...record.intent.layers,
          [id]: { ...record.intent.layers[id]!, overrides: [`p${i}`] },
        },
      },
    };
    sink += JSON.stringify(record).length;
  }
  const ms = performance.now() - start;
  expect(sink).toBeGreaterThan(0);
  return ms;
};

describe("perf/persistence kernel", { timeout: 120_000 }, () => {
  it("applies 10k patches at least 10x faster than per-patch full merge+serialize", () => {
    let kernelBest = Number.POSITIVE_INFINITY;
    let baselineBest = Number.POSITIVE_INFINITY;
    let lastStats: Record<string, number> = {};
    for (let round = 0; round < ROUNDS; round += 1) {
      // Interleave the sides so a warm-up drift cannot favour one of them.
      const kernel = runKernel();
      kernelBest = Math.min(kernelBest, kernel.ms);
      lastStats = kernel.stats;
      baselineBest = Math.min(baselineBest, runBaseline());
    }
    const ratio = baselineBest / kernelBest;
    console.log(
      `[persistence bench] ${PATCHES} patches x ${FIELDS} fields: kernel ${kernelBest.toFixed(
        2,
      )}ms, baseline ${baselineBest.toFixed(2)}ms, ratio ${ratio.toFixed(1)}x`,
    );
    expect(ratio).toBeGreaterThanOrEqual(10);
    // One flush for the whole batch: exactly one serialize and one write.
    expect(lastStats.serializes).toBe(1);
    expect(lastStats.storageWrites).toBe(1);
    expect(lastStats.reads).toBe(1);
    expect(lastStats.pending).toBe(0);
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
    // Structural sharing: the untouched raw domain is the very same reference,
    // so memory stays one record plus the touched domain, never a clone per
    // patch.
    expect(handle.read()!.ui).toBe(uiBefore);
  });
});
