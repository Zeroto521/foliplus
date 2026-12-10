// test/js/core/layer/command/presenceState.test.ts — the presence table is total, closed, reachable and frozen.
import { describe, expect, it } from "vitest";
import {
  PRESENCE_COMMANDS,
  PRESENCE_KINDS,
  PRESENCE_TRANSITIONS,
  presenceStateOf,
  presenceTableProblems,
  reachablePresenceKinds,
  transitionOf,
} from "#core/layer/command/presenceState.js";

type MutableTable = Record<string, Record<string, any>>;

/** A mutable, still-frozen copy for death cases; the real table never changes. */
const copy = (): MutableTable => {
  const table = JSON.parse(JSON.stringify(PRESENCE_TRANSITIONS)) as MutableTable;
  for (const row of Object.values(table)) {
    for (const cell of Object.values(row)) {
      Object.freeze(cell);
    }
  }
  return table;
};

describe("presenceState", () => {
  it("keeps the real table total, closed, reachable and frozen", () => {
    expect(presenceTableProblems()).toEqual([]);
    expect([...reachablePresenceKinds()].sort()).toEqual([...PRESENCE_KINDS].sort());
    for (const kind of PRESENCE_KINDS) {
      for (const command of PRESENCE_COMMANDS) {
        expect(Object.isFrozen(PRESENCE_TRANSITIONS[kind][command])).toBe(true);
      }
    }
  });

  it("derives the state from hidden first, then registration", () => {
    expect(presenceStateOf(undefined, true)).toBeNull();
    expect(presenceStateOf(undefined, false)).toBeNull();
    expect(presenceStateOf({ hidden: true }, true)).toEqual({ kind: "tombstone" });
    expect(presenceStateOf({ hidden: true }, false)).toEqual({ kind: "tombstone" });
    expect(presenceStateOf({}, true)).toEqual({ kind: "present" });
    expect(presenceStateOf({}, false)).toEqual({ kind: "dormant" });
  });

  it("looks a transition up without hand-indexing the table", () => {
    expect(transitionOf("dormant", "present")).toEqual({ to: "present" });
    expect(transitionOf("tombstone", "present")).toEqual({ to: "tombstone" });
    expect(transitionOf("tombstone", "absent")).toEqual({ to: "tombstone" });
    expect(transitionOf("present", "restore")).toEqual({ reject: "not_a_row" });
  });

  it("D1: reports a missing cell", () => {
    const bad = copy();
    delete bad.dormant.absent;
    expect(presenceTableProblems(bad)).toContain("missing cell: dormant.absent");
  });

  it("D2: reports an unknown command key", () => {
    const bad = copy();
    bad.present.frobnicate = { to: "present" };
    expect(
      presenceTableProblems(bad).some(problem => problem.includes("frobnicate")),
    ).toBe(true);
  });

  it("D3: reports a dangling target", () => {
    const bad = copy();
    bad.present.present = { to: "ghost" };
    expect(presenceTableProblems(bad)).toContain(
      "cell present.present: unknown target ghost",
    );
  });

  it("D4: reports unreachable kinds when every edge returns to present", () => {
    const bad = copy();
    for (const kind of Object.keys(bad)) {
      for (const command of Object.keys(bad[kind])) {
        bad[kind][command] = { to: "present" };
        Object.freeze(bad[kind][command]);
      }
    }
    const problems = presenceTableProblems(bad);
    expect(problems).toContain("unreachable kind: dormant");
    expect(problems).toContain("unreachable kind: tombstone");
  });

  it("D3: reports an unknown rejection word", () => {
    const bad = copy();
    bad.present.restore = { reject: "because" };
    expect(presenceTableProblems(bad)).toContain(
      "cell present.restore: unknown rejection because",
    );
  });

  it("D5: reports a cell with both to and reject", () => {
    const bad = copy();
    bad.present.present = { to: "present", reject: "unsupported" };
    expect(presenceTableProblems(bad)).toContain(
      "cell present.present: exactly one of to/reject required",
    );
  });

  it("D1/D2/D4: reports an empty table (anti-vacuous)", () => {
    const problems = presenceTableProblems({});
    expect(problems).toContain("missing kind row: present");
    expect(problems).toContain("unreachable kind: dormant");
    expect(problems.length).toBeGreaterThan(0);
  });
});
