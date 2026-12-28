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
  N100: "cff3581c8c7da1fbf833d9a8568b9d859fc1d5fca728e6b6801dc718887cde41",
  N500: "4c95d0a282a4b1d3666524fce10a7fd7c94ebbae4cf703e2df58ae2f9da07952",
  N2000: "addf60f04aa70f8cae8296deb0ea9bc8cefa7482173f3882e7760b4ebe8c1de4",
  F500: "6a22b28cdee4c71f11c8f1a5929ccf2d3e1ef13477063e6ca1a4857509a1c0d6",
  FLAT2000: "9ec8e6b0299981061562703afd359e10fafbbd6d3cb99db183d3c67eac55ee35",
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
