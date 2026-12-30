// test/js/core/layer/command/dispatch.rejections - every rejection is a closed reason code and runs no port.
//
// A rejection is the funnel's answer before any port: the caller must branch on
// the code, never on a message, and nothing may have happened. The code table is
// asserted against the runtime vocabulary so a new code cannot land without a
// case; REENTRANT is the one asynchronous code, covered by the controller
// reentrancy test instead of a unit case.
import { asDouble } from "#test/fixture.js";
import { describe, expect, it } from "vitest";
import {
  type ApplyPorts,
  type Command,
  LAYER_REASON,
  type LayerRecord,
  type OrderDoc,
  type OrderView,
  dispatchCommand,
} from "#core/layer/index.js";

const layers = [{ id: "a", role: "overlay", name: "a" }] as LayerRecord[];

const doc = (): OrderDoc =>
  ({
    nodes: { "layer:a": { kind: "layer", rank: "a0", parent: null } },
  }) as unknown as OrderDoc;

const ports = (current: OrderDoc) => {
  const calls: string[] = [];
  let committed: OrderView | null = null;
  const p: ApplyPorts = {
    current,
    layers,
    assign: () => calls.push("assign"),
    commit: view => {
      calls.push("commit");
      committed = view;
    },
    normalizeGroups: () => calls.push("normalizeGroups"),
    persist: () => calls.push("persist"),
    nextViewVersion: () => {
      calls.push("version");
      return 1;
    },
    hasViewChangedListeners: () => false,
    rebuild: () => calls.push("rebuild"),
    publish: () => calls.push("publish"),
  };
  return { p, calls, committed: () => committed };
};

type RejectionCase = {
  readonly name: string;
  readonly command: Command;
  readonly reason: string;
};

const CASES: readonly RejectionCase[] = [
  {
    name: "unknown command type",
    command: asDouble<Command>({
      kind: "legacy-not-in-vocabulary",
      doc: doc(),
      opts: { persist: true },
    }),
    reason: LAYER_REASON.commandRejection.UNKNOWN_TYPE,
  },
  {
    name: "invalid order doc",
    command: asDouble<Command>({
      kind: "reapply",
      doc: { nodes: "not-a-node-map" },
      opts: { persist: true },
    }),
    reason: LAYER_REASON.commandRejection.INVALID_DOC,
  },
  {
    name: "invalid persist option",
    command: asDouble<Command>({
      kind: "reapply",
      doc: doc(),
      opts: { persist: "sometimes" },
    }),
    reason: LAYER_REASON.commandRejection.INVALID_PERSIST,
  },
];

describe("dispatchCommand rejections", () => {
  for (const { name, command, reason } of CASES) {
    it(`rejects ${name} with ${reason} before any port`, () => {
      const originalDoc = "doc" in command ? command.doc : undefined;
      const { p, calls } = ports(doc());
      expect(dispatchCommand(command, p)).toEqual({ ok: false, reason });
      // A rejection never re-points or mutates the command's doc: the caller
      // keeps the same reference it handed in (P3-2043-4).
      expect("doc" in command ? command.doc : undefined).toBe(originalDoc);
      expect(calls).toEqual([]);
    });
  }

  it("covers every synchronous rejection code", () => {
    const covered = new Set(CASES.map(entry => entry.reason));
    const synchronous = Object.values(LAYER_REASON.commandRejection).filter(
      code => code !== LAYER_REASON.commandRejection.REENTRANT,
    );
    expect([...covered].sort()).toEqual([...synchronous].sort());
  });

  it("keeps the vocabulary closed: four codes, one asynchronous", () => {
    expect(Object.values(LAYER_REASON.commandRejection).sort()).toEqual([
      "commandRejection.invalidDoc",
      "commandRejection.invalidPersist",
      "commandRejection.reentrant",
      "commandRejection.unknownType",
    ]);
    // REENTRANT has no synchronous case: the apply queue produces it, and
    // controller.applyReentrancy.test.ts pins that path.
  });
});
