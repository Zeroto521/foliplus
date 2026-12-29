// test/js/perf/persistenceKernel.pathWrite.bench.test.ts
//
// path-write workload: the same 10k one-field updates through the kernel,
// once as whole-domain submits (baseline) and once as path patches. Both sides
// use `compose`, so every entry's reducer runs on both sides and the reported
// ratio isolates the kernel's merge-back and ownership cost (a whole-domain
// write assigns the full domain; a path write merges one field into one
// owner's slice). `submitReplace` is deliberately not the baseline: it
// collapses an owner's pending updates to one reducer per flush, so the ratio
// would mostly measure reducer count instead of merge-back.
//
// Wall-clock is REPORTED, never gated here: rows feed
// script/check/persistence-bench.mjs, which aggregates independent processes
// and applies the release admission bars against a saved baseline.
import { afterEach, describe, expect, it, vi } from "vitest";
import { persistenceKernelOf } from "#core/persistence/index.js";

const PATCHES = 10_000;
const FIELDS = 100;
/** Each sample repeats the workload: a single 10k pass at cadence 1 is a few
 *  milliseconds on one side, so one GC pause would dominate the ratio. */
const REPEATS = 3;
const ROUNDS = 9;
const CADENCES = [1, 10, 100, 1000];

type Tree = Record<string, unknown>;

const treeCodec = {
  parse: (raw: unknown): Tree | undefined =>
    raw !== null && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Tree)
      : undefined,
  serialize: (value: Tree): unknown => value,
};

/** The persisted domain shape under test: 100 layer entries plus the two
 *  sibling fields an intent slice carries. */
const seed = (): Tree => ({
  renamedNames: {},
  layers: Object.fromEntries(
    Array.from({ length: FIELDS }, (_, i) => [
      `layer${i}`,
      { visible: i % 2 === 0, filter: {} },
    ]),
  ),
  ui: { isPanelOpen: false },
});

/** One logical update: toggle one layer's `visible`. Identical on both sides. */
const update = (doc: Tree | undefined, index: number): Tree => {
  const base = doc ?? seed();
  const id = `layer${index % FIELDS}`;
  const layers = base.layers as Tree;
  // A path write only persists declared fields, so a layer may be absent from
  // the authority the first time its path is touched; the reducer must tolerate
  // that exactly as a real owner does.
  const entry = (layers[id] ?? {}) as Tree;
  return {
    ...base,
    layers: { ...layers, [id]: { ...entry, visible: !(entry.visible as boolean) } },
  };
};

const memoryStorage = () => {
  const store = new Map<string, unknown>();
  return {
    store,
    port: {
      read: (): unknown => null,
      write: (key: string, value: unknown): boolean => {
        store.set(key, value);
        return true;
      },
      remove: (key: string): boolean => store.delete(key),
    },
  };
};

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
};

/** Run one side once: `PATCHES` updates, a flush every `cadence`. */
const runRound = (cadence: number, patch: boolean): { ms: number; owned: number } => {
  const { port } = memoryStorage();
  const handle = persistenceKernelOf({}, { storage: port }).registerRecord<{
    intent: Tree;
  }>({ key: "path-write-bench", version: 1 });
  const domain = handle.domain("intent", treeCodec);
  const start = performance.now();
  for (let repeat = 0; repeat < REPEATS; repeat += 1) {
    for (let i = 0; i < PATCHES; i += 1) {
      if (patch) {
        domain.patch([["layers", `layer${i % FIELDS}`, "visible"]], doc =>
          update(doc, i),
        );
      } else {
        domain.submit(doc => update(doc, i));
      }
      if ((i + 1) % cadence === 0) handle.flush();
    }
  }
  const ms = performance.now() - start;
  expect(handle.stats().pending).toBe(0);
  const owned = handle.stats().ownedPaths;
  domain.dispose();
  expect(handle.stats().ownedPaths).toBe(0);
  handle.dispose();
  return { ms, owned };
};

const rounded = (samples: number[]): string =>
  JSON.stringify(samples.map(value => Number(value.toFixed(2))));

const report = (label: string, whole: number[], patch: number[]): void => {
  const wholeMedian = median(whole);
  const patchMedian = median(patch);
  console.log(
    `[persistence bench] ${label}: old med ${wholeMedian.toFixed(
      2,
    )}ms ${rounded(whole)} | kernel med ${patchMedian.toFixed(
      2,
    )}ms ${rounded(patch)} | ratio ${(wholeMedian / patchMedian).toFixed(2)}x`,
  );
};

describe("perf/persistence kernel path writes", { timeout: 180_000 }, () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("1/10/100/1000 patches per flush: whole-domain vs path write (reported, not gated)", () => {
    for (const cadence of CADENCES) {
      // Two warm-up rounds per side (the first ones are visibly slower while
      // the JIT settles), then the sides run one after the other so the patch
      // side's garbage does not land inside the baseline's timed rounds.
      for (let warmup = 0; warmup < 2; warmup += 1) {
        runRound(cadence, false);
        runRound(cadence, true);
      }
      const whole: number[] = [];
      const patch: number[] = [];
      for (let round = 0; round < ROUNDS; round += 1) {
        const baseline = runRound(cadence, false);
        whole.push(baseline.ms);
        expect(baseline.owned).toBe(0);
      }
      let patchOwned = 0;
      for (let round = 0; round < ROUNDS; round += 1) {
        const result = runRound(cadence, true);
        patch.push(result.ms);
        patchOwned = result.owned;
      }
      // Mechanical invariants, not durations: a path write owns one path per
      // touched layer, a whole-domain write owns none.
      expect(patchOwned).toBe(FIELDS);
      report(`path ${cadence} patches/flush`, whole, patch);
    }
  });
});
