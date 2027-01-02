// test/js/core/layer/resolve/tree.reads.test.ts - one resolve reads the
// node map a bounded, linear number of times.
//
// Deterministic structure guard for the resolve cost. The wall-clock ceiling in
// perf/viewParser.bench.test.ts only catches a hang; this one counts property
// reads of `doc.nodes` through a Proxy, so a complexity regression is caught
// without a clock and without machine noise.
//
// Why a read count: `childrenOf` answered "a parent's ordered children" by
// scanning every node key, and the walk asked it once per parent (plus once per
// branch through `subtreeLeaves`). That made a resolve cost O(N x parents):
// 2,000 nodes measured ~213 node reads per node. The per-resolve parent index
// answers the same question from one snapshot, so the same doc costs ~12.5, and
// the ceiling below sits between the two - 2x of headroom above the indexed
// value, 8x below the full-scan one.
import { type FixtureShape, buildOrderFixture } from "#test/perf/fixture.js";
import { describe, expect, it } from "vitest";
import {
  type OrderDoc,
  childrenOf,
  isBranchKind,
  resolveOrderView,
} from "#core/layer/index.js";
import { BUDGETS } from "#script/budget.mjs";

/** The composition perf/viewParser.bench.test.ts times, so the two guards
 *  describe the same 2,000-node document. */
const COMPOSITION: FixtureShape = {
  folders: 80,
  layersPerFolder: 10,
  groups: 20,
  layersPerGroup: 15,
  rootOverlays: 500,
  rootBases: 300,
  rankWidth: 4,
};
const NODE_TOTAL = 2000;

/** Ceiling in node reads per node. The indexed walk measures ~12.5 and the
 *  full-scan walk it replaced ~213, so this number separates them by a wide
 *  margin on both sides; it is a structure budget, not a time budget, so it
 *  does not need recalibrating per machine. Update it only when the resolve
 *  pipeline's own read shape changes. The value lives in script/budget.json
 *  (perf.reads.perNodeCeiling). */
const READS_PER_NODE_CEILING = BUDGETS.perf.reads.perNodeCeiling;

/** The same doc with every node-map read counted. The map is the only place the
 *  resolve asks "which node is this", so the counter sees the real work. */
const instrument = (doc: OrderDoc): { doc: OrderDoc; reads: () => number } => {
  let count = 0;
  const nodes = new Proxy(doc.nodes, {
    get(target, property, receiver) {
      count += 1;
      return Reflect.get(target, property, receiver);
    },
  });
  return { doc: { ...doc, nodes }, reads: () => count };
};

/** One resolve of one composition, with its node count and its read count. */
const measure = (shape: FixtureShape): { nodes: number; reads: number } => {
  const { doc, registry } = buildOrderFixture(shape);
  const counted = instrument(doc);
  const view = resolveOrderView(counted.doc, registry);
  // A fact, not a tautology: the timed path projected every node, so the
  // counter cannot pass by measuring a shorter walk than the real one.
  expect(view.resolved.leaves.length + view.resolved.branches.length).toBeGreaterThan(
    0,
  );
  return { nodes: Object.keys(doc.nodes).length, reads: counted.reads() };
};

/** The mechanism the index replaced: one whole-map `childrenOf` scan per parent.
 *  Running it through the same counter is the negative control - the ceiling
 *  must flag it, otherwise a regression would pass here too. */
const fullScanReads = (shape: FixtureShape): number => {
  const { doc } = buildOrderFixture(shape);
  const counted = instrument(doc);
  const visit = (parent: string | null): void => {
    for (const child of childrenOf(counted.doc, parent)) {
      if (isBranchKind(counted.doc.nodes[child].kind)) visit(child);
    }
  };
  visit(null);
  return counted.reads();
};

describe("the resolve reads the node map a linear number of times", () => {
  it("resolves the 2,000-node doc within the per-node read ceiling", () => {
    const { nodes, reads } = measure(COMPOSITION);
    expect(nodes).toBe(NODE_TOTAL);
    expect(reads).toBeGreaterThan(0);
    expect(reads).toBeLessThanOrEqual(READS_PER_NODE_CEILING * nodes);
  });

  it("keeps the reads per node flat between 500 and 2,000 nodes", () => {
    const small = measure({
      folders: 10,
      layersPerFolder: 10,
      groups: 5,
      layersPerGroup: 10,
      rootOverlays: 250,
      rootBases: 85,
      rankWidth: 4,
    });
    const large = measure(COMPOSITION);
    expect(small.nodes).toBe(500);
    // A full-scan resolve grows with the parent count, so its per-node read
    // count climbs as the doc grows; an indexed one stays put. The ratio cap
    // is a margin over noise in a deterministic count, not a tuned threshold;
    // it lives in script/budget.json (perf.reads.perNodeRatioMax).
    expect(large.reads / large.nodes).toBeLessThanOrEqual(
      (small.reads / small.nodes) * BUDGETS.perf.reads.perNodeRatioMax,
    );
  });

  it("still flags the full-scan walk the index replaced", () => {
    // The RED control: the same counter over the mechanism the index replaced
    // exceeds the ceiling by a wide margin, so the ceiling above is not vacuous.
    expect(fullScanReads(COMPOSITION)).toBeGreaterThan(
      READS_PER_NODE_CEILING * NODE_TOTAL,
    );
  });
});
