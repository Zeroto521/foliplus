// test/js/core/layer/command/presenceState.test.ts - the presence table is total,
// closed and frozen through its one lookup, and the state derivation is ordered.
import { describe, expect, it } from "vitest";
import { presenceStateOf, transitionOf } from "#core/layer/command/presenceState.js";

const KINDS = ["present", "dormant", "tombstone"] as const;
const COMMANDS = ["present", "absent", "requestDelete", "restore"] as const;
const REJECTIONS = ["unknown_id", "not_a_row", "unsupported"] as const;

describe("presenceState", () => {
  it("derives the state from the tombstone first, then registration", () => {
    expect(presenceStateOf(undefined, true)).toBeNull();
    expect(presenceStateOf(undefined, false)).toBeNull();
    expect(presenceStateOf({ tombstone: true }, true)).toEqual({ kind: "tombstone" });
    expect(presenceStateOf({ tombstone: true }, false)).toEqual({ kind: "tombstone" });
    expect(presenceStateOf({}, true)).toEqual({ kind: "present" });
    expect(presenceStateOf({}, false)).toEqual({ kind: "dormant" });
  });

  it("answers every state/command pair with one frozen transition", () => {
    for (const kind of KINDS) {
      for (const command of COMMANDS) {
        const cell = transitionOf(kind, command);
        expect(cell, `${kind}.${command}`).toBeDefined();
        expect(Object.isFrozen(cell), `${kind}.${command}`).toBe(true);
        const valid =
          "to" in cell
            ? (KINDS as readonly string[]).includes(cell.to)
            : (REJECTIONS as readonly string[]).includes(cell.reject);
        expect(valid, `${kind}.${command}`).toBe(true);
      }
    }
  });

  it("pins the tombstone semantics the presence branches rely on", () => {
    // A tombstone is a no-op for present/absent; only restore moves it.
    expect(transitionOf("tombstone", "present")).toEqual({ to: "tombstone" });
    expect(transitionOf("tombstone", "absent")).toEqual({ to: "tombstone" });
    expect(transitionOf("tombstone", "requestDelete")).toEqual({ to: "tombstone" });
    expect(transitionOf("tombstone", "restore")).toEqual({ to: "dormant" });
    expect(transitionOf("present", "restore")).toEqual({ reject: "not_a_row" });
    expect(transitionOf("dormant", "restore")).toEqual({ reject: "not_a_row" });
  });

  it("is not vacuous: the vocabulary is the full 3 x 4 matrix", () => {
    expect(KINDS).toHaveLength(3);
    expect(COMMANDS).toHaveLength(4);
    expect(new Set(KINDS).size).toBe(3);
    expect(new Set(COMMANDS).size).toBe(4);
  });
});
