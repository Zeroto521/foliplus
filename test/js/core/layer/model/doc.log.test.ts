// test/js/core/layer/model/doc.log.test.ts — the order-doc depth clamp reports through the module logger.
import { describe, expect, it, vi } from "vitest";
import { ORDER_KIND, type OrderDoc, layerKeyOf, rankStart } from "#core/layer/index.js";

const loggerNames = vi.hoisted(() => [] as string[]);

vi.mock("#platform/log.js", async importOriginal => {
  const actual = await importOriginal<typeof import("#platform/log.js")>();
  return {
    createLogger: (name: string) => {
      loggerNames.push(name);
      return actual.createLogger(name);
    },
  };
});

describe("order-doc depth clamp diagnostics", () => {
  it("warns once through createLogger with a single prefix", async () => {
    // The setup fixtures already loaded the layer graph with the real logger,
    // so reload the cluster under the wrapper to observe this module's prefix.
    vi.resetModules();
    const { sanitizeOrderDoc } = await import("#core/layer/index.js");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // Three nested folders put the leaf past ORDER_MAX_DEPTH (3).
    const doc: OrderDoc = {
      nodes: {
        "folder:overlay:f": {
          kind: ORDER_KIND.FOLDER,
          parent: null,
          rank: rankStart(),
          name: "F",
          role: "overlay",
        },
        "folder:overlay:g": {
          kind: ORDER_KIND.FOLDER,
          parent: "folder:overlay:f",
          rank: rankStart(),
          name: "G",
          role: "overlay",
        },
        "folder:overlay:h": {
          kind: ORDER_KIND.FOLDER,
          parent: "folder:overlay:g",
          rank: rankStart(),
          name: "H",
          role: "overlay",
        },
        [layerKeyOf("x")]: {
          kind: ORDER_KIND.LAYER,
          parent: "folder:overlay:h",
          rank: rankStart(),
        },
      },
    };
    sanitizeOrderDoc(doc);
    // The prefix comes from createLogger, not a hand-written literal.
    expect(loggerNames).toContain("layer-order");
    expect(warn).toHaveBeenCalledTimes(1);
    const message = String(warn.mock.calls[0][0]);
    expect(message).toMatch(/^\[layer-order\] clamped 1 node\(s\) deeper than 3 /);
    expect(message.match(/\[layer-order\]/g)).toHaveLength(1);
    warn.mockRestore();
  });
});
