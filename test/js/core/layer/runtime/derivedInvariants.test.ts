import { assertDerivedAgree } from "./derivedInvariants.fixture.js";
import { describe, expect, it } from "vitest";

type Entry = { id: string; role: "base" | "overlay" };

const makeSnapshot = () => {
  const list: Entry[] = [
    { id: "o1", role: "overlay" },
    { id: "b1", role: "base" },
  ];
  return {
    list,
    byId: new Map(list.map(entry => [entry.id, entry])),
    idsView: list.map(entry => entry.id),
    positionById: new Map(list.map((entry, i) => [entry.id, i])),
    firstBaseIdx: 1,
  };
};

const errorOf = (run: () => void): string => {
  try {
    run();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("expected the assertion to throw");
};

describe("assertDerivedAgree", () => {
  it("accepts a snapshot whose projections match the list", () => {
    assertDerivedAgree(makeSnapshot(), { label: "consistent" });
    assertDerivedAgree(makeSnapshot(), {
      label: "consistent with a rebuild",
      rebuild: () => makeSnapshot(),
    });
  });

  it("reports a byId row missing from the index", () => {
    const snapshot = makeSnapshot();
    snapshot.byId.delete("b1");
    expect(() => assertDerivedAgree(snapshot)).toThrow(
      /byId has 1 rows for 2 list entries/,
    );
    expect(() => assertDerivedAgree(snapshot)).toThrow(
      /byId\.get\("b1"\) is undefined, not list\[1\]/,
    );
  });

  it("reports an index entry that is not the list object", () => {
    const snapshot = makeSnapshot();
    snapshot.byId.set("o1", { id: "o1", role: "overlay" });
    expect(() => assertDerivedAgree(snapshot)).toThrow(
      /byId\.get\("o1"\) is another object, not list\[0\]/,
    );
  });

  it("reports an idsView that drifted from the list", () => {
    const snapshot = makeSnapshot();
    snapshot.idsView = ["b1", "o1"];
    expect(() => assertDerivedAgree(snapshot)).toThrow(/idsView .* != list ids/);
  });

  it("reports a wrong position and a stale position row", () => {
    const snapshot = makeSnapshot();
    snapshot.positionById = new Map([
      ["o1", 1],
      ["b1", 1],
      ["gone", 0],
    ]);
    expect(() => assertDerivedAgree(snapshot)).toThrow(
      /positionById\["o1"\] = 1, expected 0/,
    );
    expect(() => assertDerivedAgree(snapshot)).toThrow(
      /positionById keeps a stale row for "gone"/,
    );
  });

  it("reports a stale base boundary, with the role predicate configurable", () => {
    const snapshot = makeSnapshot();
    snapshot.firstBaseIdx = 0;
    expect(() => assertDerivedAgree(snapshot)).toThrow(/firstBaseIdx = 0, expected 1/);
    // The default predicate reads `role`; a caller whose entries carry the
    // boundary elsewhere passes its own.
    assertDerivedAgree(
      { ...makeSnapshot(), firstBaseIdx: 0 },
      { isBase: entry => entry.id === "o1" },
    );
  });

  it("compares the live snapshot against a full rebuild", () => {
    const rebuilt = makeSnapshot();
    rebuilt.list = [rebuilt.list[1], rebuilt.list[0]];
    expect(() =>
      assertDerivedAgree(makeSnapshot(), { rebuild: () => rebuilt }),
    ).toThrow(/list order .* != rebuilt/);
  });

  it("names an inconsistent rebuild as the reference's fault", () => {
    const rebuilt = makeSnapshot();
    rebuilt.byId.delete("o1");
    expect(() =>
      assertDerivedAgree(makeSnapshot(), { rebuild: () => rebuilt }),
    ).toThrow(/rebuilt reference: byId has 1 rows/);
  });

  it("reports a rebuild whose idsView disagrees with the live projection", () => {
    const rebuilt = makeSnapshot();
    rebuilt.idsView = ["b1", "o1"];
    expect(() =>
      assertDerivedAgree(makeSnapshot(), { rebuild: () => rebuilt }),
    ).toThrow(/idsView .* != rebuilt/);
  });

  it("reports a rebuild whose positionById disagrees with the live projection", () => {
    const rebuilt = makeSnapshot();
    rebuilt.positionById = new Map([
      ["o1", 1],
      ["b1", 0],
    ]);
    expect(() =>
      assertDerivedAgree(makeSnapshot(), { rebuild: () => rebuilt }),
    ).toThrow(/positionById\["o1"\] = 0, rebuilt 1/);
  });

  it("reports a rebuild whose base boundary disagrees with the live projection", () => {
    const rebuilt = makeSnapshot();
    rebuilt.firstBaseIdx = 0;
    expect(() =>
      assertDerivedAgree(makeSnapshot(), { rebuild: () => rebuilt }),
    ).toThrow(/firstBaseIdx = 1, rebuilt 0/);
  });

  it("aggregates every problem into one labelled error", () => {
    const snapshot = makeSnapshot();
    snapshot.idsView = ["b1"];
    snapshot.firstBaseIdx = 0;
    const message = errorOf(() =>
      assertDerivedAgree(snapshot, { label: "after mutant" }),
    );
    expect(message).toContain("derived index invariants failed after mutant:");
    expect(message).toContain('idsView ["b1"]');
    expect(message).toContain("firstBaseIdx = 0, expected 1");
  });
});
