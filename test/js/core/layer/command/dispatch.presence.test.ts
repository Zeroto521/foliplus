// test/js/core/layer/command/presence-command — intent commands build the presence doc in core.
import { describe, expect, it } from "vitest";
import {
  type ApplyPorts,
  COMMAND_TYPES,
  type Command,
  type OrderDoc,
  dispatchCommand,
} from "#core/layer/index.js";
import type { LayerInfo } from "#core/layer/model/layer.js";

const layers = [{ id: "a", role: "overlay", name: "a" }] as unknown as LayerInfo[];

const empty = (): OrderDoc => ({ nodes: {} }) as unknown as OrderDoc;

const docWith = (node: Record<string, unknown>): OrderDoc =>
  ({ nodes: { "layer:a": node } }) as unknown as OrderDoc;

const layer = (extra: Record<string, unknown> = {}): OrderDoc =>
  docWith({ kind: "layer", rank: "a0", parent: null, ...extra });

const portsFor = (current: OrderDoc) => {
  const calls: string[] = [];
  const ports: ApplyPorts = {
    current,
    layers,
    assign: doc => calls.push(`assign:${Object.keys(doc.nodes).join(",")}`),
    commit: () => calls.push("commit"),
    normalizeGroups: () => calls.push("normalizeGroups"),
    persist: () => calls.push("persist"),
    nextViewVersion: () => 1,
    hasViewChangedListeners: () => false,
    rebuild: () => calls.push("rebuild"),
    publish: () => calls.push("publish"),
  };
  return { ports, calls };
};

describe("presence commands", () => {
  it("present seeds a declared root slot from runtime facts", () => {
    const current = empty();
    const { ports, calls } = portsFor(current);
    dispatchCommand(
      {
        type: COMMAND_TYPES.PRESENT,
        input: { id: "a", role: "overlay", folder: null },
        opts: { persist: "auto", force: true },
      },
      ports,
    );
    expect(calls).toEqual([
      "assign:layer:a",
      "commit",
      "normalizeGroups",
      "persist",
      "rebuild",
      "publish",
    ]);
  });

  it("present materialises a declared folder in one doc chain", () => {
    const current = empty();
    const { ports } = portsFor(current);
    let assigned: OrderDoc | null = null;
    ports.assign = doc => {
      assigned = doc;
    };
    dispatchCommand(
      {
        type: COMMAND_TYPES.PRESENT,
        input: { id: "a", role: "overlay", folder: "Ops", baseInsert: "bottom" },
        opts: { persist: "auto", force: true },
      },
      ports,
    );
    const nodes = assigned!.nodes;
    expect(nodes["layer:a"]).toMatchObject({
      parent: "folder:overlay:ops",
      assignment: "declared",
    });
    expect(nodes["folder:overlay:ops"]).toMatchObject({
      kind: "folder",
      role: "overlay",
    });
  });

  it("present restores a user-deleted tombstone", () => {
    const current = layer({ tombstone: true });
    const { ports } = portsFor(current);
    let assigned: OrderDoc | null = null;
    ports.assign = doc => {
      assigned = doc;
    };
    dispatchCommand(
      {
        type: COMMAND_TYPES.PRESENT,
        input: { id: "a", role: "overlay", folder: null },
        opts: { persist: "auto", force: true },
      },
      ports,
    );
    expect(assigned!.nodes["layer:a"].tombstone).toBeUndefined();
    expect(assigned).not.toBe(current);
  });

  it("present never overrides an intent-placed node (intent > declared)", () => {
    const current = layer({ assignment: "intent", parent: "folder:overlay:ops" });
    const { ports, calls } = portsFor(current);
    dispatchCommand(
      {
        type: COMMAND_TYPES.PRESENT,
        input: { id: "a", role: "overlay", folder: "Other" },
        opts: { persist: "auto" },
      },
      ports,
    );
    expect(calls).toEqual([]);
  });

  it("request-delete writes the reversible tombstone and auto-persists once", () => {
    const current = layer();
    const { ports, calls } = portsFor(current);
    let assigned: OrderDoc | null = null;
    ports.assign = doc => {
      assigned = doc;
    };
    dispatchCommand(
      {
        type: COMMAND_TYPES.REQUEST_DELETE,
        input: { id: "a" },
        opts: { persist: "auto" },
      },
      ports,
    );
    expect(assigned!.nodes["layer:a"].tombstone).toBe(true);
    expect(calls.filter(c => c === "persist")).toHaveLength(1);
  });

  it("absent re-applies the unchanged doc only when forced", () => {
    const current = layer();
    const { ports, calls } = portsFor(current);
    dispatchCommand(
      { type: COMMAND_TYPES.ABSENT, opts: { persist: false, force: true } },
      ports,
    );
    expect(calls).toEqual([
      "assign:layer:a",
      "commit",
      "normalizeGroups",
      "rebuild",
      "publish",
    ]);
    const again = portsFor(current);
    dispatchCommand(
      { type: COMMAND_TYPES.ABSENT, opts: { persist: false } },
      again.ports,
    );
    expect(again.calls).toEqual([]);
  });

  it("auto persist skips a no-op doc", () => {
    const current = layer();
    const { ports, calls } = portsFor(current);
    dispatchCommand(
      {
        type: COMMAND_TYPES.REQUEST_DELETE,
        input: { id: "missing" },
        opts: { persist: "auto", force: true },
      },
      ports,
    );
    expect(calls).not.toContain("persist");
  });

  it("keeps the legacy doc-command surface on the same funnel", () => {
    const current = layer();
    const next = layer({ rank: "a1" });
    const { ports, calls } = portsFor(current);
    const cmd: Command = {
      type: COMMAND_TYPES.MOVE,
      doc: next,
      opts: { persist: true },
    };
    const outcome = dispatchCommand(cmd, ports);
    expect(outcome.ok).toBe(true);
    expect(calls[0]).toBe("assign:layer:a");
    expect(calls.filter(c => c === "persist")).toHaveLength(1);
  });

  it("rejects an unknown type before any port runs", () => {
    const current = layer();
    const { ports, calls } = portsFor(current);
    const outcome = dispatchCommand(
      {
        type: "legacy-unknown",
        doc: current,
        opts: { persist: false, force: true },
      } as unknown as Command,
      ports,
    );
    expect(outcome).toEqual({
      ok: false,
      reason: "commandRejection.unknownType",
    });
    expect(calls).toEqual([]);
  });

  it("rejects an invalid doc before any port runs", () => {
    const current = layer();
    const { ports, calls } = portsFor(current);
    const outcome = dispatchCommand(
      {
        type: COMMAND_TYPES.MOVE,
        doc: { nodes: { bad: 1 } } as unknown as OrderDoc,
        opts: { persist: false },
      },
      ports,
    );
    expect(outcome).toEqual({
      ok: false,
      reason: "commandRejection.invalidDoc",
    });
    expect(calls).toEqual([]);
  });

  it("rejects an invalid persist option before any port runs", () => {
    const current = layer();
    const { ports, calls } = portsFor(current);
    const outcome = dispatchCommand(
      {
        type: COMMAND_TYPES.ABSENT,
        opts: { persist: "bad", force: true },
      } as unknown as Command,
      ports,
    );
    expect(outcome).toEqual({
      ok: false,
      reason: "commandRejection.invalidPersist",
    });
    expect(calls).toEqual([]);
  });
});
