// test/js/core/layer/resolve/tree.index.test.ts - the per-resolve parent index
// projects exactly what the full-scan walk projected.
//
// `resolveView` derives one parent -> ordered children index per document
// snapshot instead of asking `childrenOf` (a whole `doc.nodes` scan) once per
// parent. Both order by the same `byRank`, so equivalence is structural; the
// pinned digests are the observable half. They were taken from the pre-index
// implementation on the same fixtures, so a projection that drifts by one row,
// one branch or one z slot fails here rather than in a screenshot.
//
// The layouts are the review's five: 100 / 500 / 2000 nodes, a 500-folder doc
// (the shape the index helps most) and a flat 0-branch doc (where the index is
// the only new work, so it must not change anything at all).
import { type FixtureShape, buildOrderFixture } from "#test/perf/fixture.js";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { resolveOrderView } from "#core/layer/index.js";

/** One reviewed layout, its exact composition and its pinned projection digest. */
type Layout = {
  readonly name: string;
  readonly nodes: number;
  readonly branches: number;
  readonly leaves: number;
  readonly shape: FixtureShape;
};

const LAYOUTS: readonly Layout[] = [
  {
    name: "N100",
    nodes: 100,
    branches: 5,
    leaves: 95,
    shape: {
      folders: 3,
      layersPerFolder: 5,
      groups: 2,
      layersPerGroup: 5,
      rootOverlays: 40,
      rootBases: 30,
      rankWidth: 3,
    },
  },
  {
    name: "N500",
    nodes: 500,
    branches: 15,
    leaves: 485,
    shape: {
      folders: 10,
      layersPerFolder: 10,
      groups: 5,
      layersPerGroup: 10,
      rootOverlays: 250,
      rootBases: 85,
      rankWidth: 4,
    },
  },
  {
    name: "N2000",
    nodes: 2000,
    branches: 100,
    leaves: 1900,
    shape: {
      folders: 80,
      layersPerFolder: 10,
      groups: 20,
      layersPerGroup: 15,
      rootOverlays: 500,
      rootBases: 300,
      rankWidth: 4,
    },
  },
  {
    name: "F500",
    nodes: 2500,
    branches: 500,
    leaves: 2000,
    shape: {
      folders: 500,
      layersPerFolder: 4,
      groups: 0,
      layersPerGroup: 0,
      rootOverlays: 0,
      rootBases: 0,
      rankWidth: 4,
    },
  },
  {
    name: "FLAT2000",
    nodes: 2000,
    branches: 0,
    leaves: 2000,
    shape: {
      folders: 0,
      layersPerFolder: 0,
      groups: 0,
      layersPerGroup: 0,
      rootOverlays: 1200,
      rootBases: 800,
      rankWidth: 5,
    },
  },
];

/** The whole panel projection of one layout, hashed: rows, entries, z, the
 *  engine's leaves/branches and the folder mirror, in that fixed order. A digest
 *  keeps the pin small enough to read while still failing on any field drift. */
const digestOf = (layout: Layout): string => {
  const { doc, registry } = buildOrderFixture(layout.shape);
  const view = resolveOrderView(doc, registry);
  const json = JSON.stringify({
    rows: view.rows,
    entries: view.entries,
    z: view.z,
    leaves: view.resolved.leaves,
    branches: view.resolved.branches,
    folderView: view.folderView,
  });
  return createHash("sha256").update(json).digest("hex");
};

/** One layout's projected shape, so a digest mismatch can be localised to the
 *  layout whose composition broke instead of only to the hash. */
const shapeOf = (
  layout: Layout,
): { nodes: number; branches: number; leaves: number } => {
  const { doc, registry } = buildOrderFixture(layout.shape);
  const view = resolveOrderView(doc, registry);
  return {
    nodes: Object.keys(doc.nodes).length,
    branches: view.resolved.branches.length,
    leaves: view.resolved.leaves.length,
  };
};

/** The pre-index implementation's projection of each layout (same fixtures,
 *  same facade), pinned by digest. These were produced on origin/main before
 *  the index landed and are unchanged after it, which is the equivalence claim
 *  in executable form. */
const EXPECTED_DIGESTS: Readonly<Record<string, string>> = {
  N100: "fcfe9e4d97f9a16a10fcf982feb197ab7346538c2ac4c5b9c0415a31ea40812d",
  N500: "f8bec353620c4614efd0d78e41840e30600f7eb2f9d4e362e41f866baff2d85c",
  N2000: "7193af48260e911e380ce2d65a3bb3eeeed63b53844f190c35570b1c77d500c2",
  F500: "05101c189e610ec40808789725ae19935f99274b16c0381ff323f9c9190ea820",
  FLAT2000: "3696b59641e83da9ddd6ae0f3cf43b0c4cc602e8c88a75214eeee94f29af7bae",
};

describe("the per-resolve parent index is output-equivalent", () => {
  it("keeps every reviewed layout's composition", () => {
    for (const layout of LAYOUTS) {
      expect(shapeOf(layout), layout.name).toEqual({
        nodes: layout.nodes,
        branches: layout.branches,
        leaves: layout.leaves,
      });
    }
  });

  it("projects the same view the full-scan walk did, layout by layout", () => {
    const digests = Object.fromEntries(
      LAYOUTS.map(layout => [layout.name, digestOf(layout)]),
    );
    expect(digests).toEqual(EXPECTED_DIGESTS);
  });
});
