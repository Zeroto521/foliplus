// test/js/core/layer/command/dispatch.extension — plugin writes use the one apply funnel.
import { describe, expect, it, vi } from "vitest";
import type { ViewChangeHint } from "#core/event/index.js";
import {
  type ApplyPorts,
  COMMAND_TYPES,
  EXTENSION_MAX_BYTES,
  type LayerInfo,
  type OrderDoc,
  type OrderView,
  dispatchCommand,
  extensionRejectionOf,
} from "#core/layer/index.js";

const layers = [] as unknown as LayerInfo[];
const baseDoc = (extensions?: Record<string, unknown>): OrderDoc =>
  ({ nodes: {}, ...(extensions ? { extensions } : {}) }) as unknown as OrderDoc;

const portsFor = (current: OrderDoc) => {
  const calls: string[] = [];
  let assigned: OrderDoc | null = null;
  let hints: readonly ViewChangeHint[] = [];
  const p: ApplyPorts = {
    current,
    layers,
    assign: doc => {
      assigned = doc;
      calls.push("assign");
    },
    commit: (_view: OrderView) => calls.push("commit"),
    normalizeGroups: () => calls.push("normalizeGroups"),
    persist: () => calls.push("persist"),
    nextViewVersion: () => {
      calls.push("version");
      return 7;
    },
    hasViewChangedListeners: () => true,
    rebuild: () => calls.push("rebuild"),
    publish: (_version, next) => {
      hints = next;
      calls.push("publish");
    },
  };
  return { p, calls, assigned: () => assigned!, hints: () => hints };
};

const STEPS = [
  "assign",
  "version",
  "commit",
  "normalizeGroups",
  "persist",
  "rebuild",
  "publish",
];

describe("extension commands in the apply funnel", () => {
  it("set derives the next doc and publishes one view hint", () => {
    const current = baseDoc({ "acme.other": { keep: 1 } });
    const { p, calls, assigned, hints } = portsFor(current);
    const value = { moment: 12, nested: { tags: ["a", null] } };
    dispatchCommand(
      {
        type: COMMAND_TYPES.EXTENSION,
        plugin: "acme.timeline",
        value,
        opts: { persist: "auto" },
      },
      p,
    );
    expect(calls).toEqual(STEPS);
    expect(assigned().extensions).toEqual({
      "acme.other": { keep: 1 },
      "acme.timeline": value,
    });
    expect(hints()).toEqual([{ kind: "view", key: "extensions" }]);
    expect(current.extensions).toEqual({ "acme.other": { keep: 1 } });
  });

  it("clear removes only that plugin and is a no-op when absent", () => {
    const current = baseDoc({
      "acme.timeline": { moment: 1 },
      "acme.other": { keep: 1 },
    });
    const { p, calls, assigned } = portsFor(current);
    dispatchCommand(
      {
        type: COMMAND_TYPES.EXTENSION_CLEAR,
        plugin: "acme.timeline",
        opts: { persist: true },
      },
      p,
    );
    expect(assigned().extensions).toEqual({ "acme.other": { keep: 1 } });
    calls.length = 0;
    const again = portsFor(assigned());
    dispatchCommand(
      {
        type: COMMAND_TYPES.EXTENSION_CLEAR,
        plugin: "missing.plugin",
        opts: { persist: true },
      },
      again.p,
    );
    expect(again.calls).toEqual([]);
  });

  it("rejects a bad id or over-quota value before apply, even with force", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const cmd of [
      {
        type: COMMAND_TYPES.EXTENSION,
        plugin: "nodot",
        value: {},
        opts: { persist: true, force: true },
      },
      {
        type: COMMAND_TYPES.EXTENSION,
        plugin: "acme.timeline",
        value: "x".repeat(EXTENSION_MAX_BYTES + 1),
        opts: { persist: true, force: true },
      },
      {
        type: COMMAND_TYPES.EXTENSION_CLEAR,
        plugin: "Acme.x",
        opts: { persist: true, force: true },
      },
    ] as const) {
      const { p, calls } = portsFor(baseDoc());
      dispatchCommand(cmd, p);
      expect(calls).toEqual([]);
    }
    expect(warn).toHaveBeenCalledTimes(3);
    expect(warn.mock.calls.map(call => String(call[0]))).toEqual([
      expect.stringContaining("plugin_id_invalid"),
      expect.stringContaining("over_quota"),
      expect.stringContaining("plugin_id_invalid"),
    ]);
    warn.mockRestore();
  });

  it("checks opts.persist before an extension reason", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { p, calls } = portsFor(baseDoc());
    dispatchCommand(
      {
        type: COMMAND_TYPES.EXTENSION,
        plugin: "acme.x",
        value: {},
        opts: { persist: "bad" as never },
      },
      p,
    );
    expect(calls).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain("opts.persist");
    warn.mockRestore();
  });

  it("reports the same rejection to an API caller before any write", () => {
    expect(extensionRejectionOf("set", "acme.x", () => 1)).toBe("invalid_value");
  });
});
