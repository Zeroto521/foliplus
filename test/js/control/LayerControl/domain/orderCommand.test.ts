// test/js/control/LayerControl/domain/orderCommand — direct coverage for the moved folder/order command part.
import { asDouble, asInvalidInput } from "#test/fixture.js";
import { initFixture } from "../ui/fixture.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  COMMAND_TYPES,
  type FolderView,
  type LayerRegistry,
  ORDER_KIND,
  type OrderDoc,
  folderDocKey,
} from "#core/layer/index.js";
import { createOrderCommands } from "#control/LayerControl/domain/orderCommand.js";
import type { LayerUI } from "#control/LayerControl/ui/index.js";

type Internals = {
  orderDoc: { nodes: Record<string, unknown> };
  layerRegistry: unknown;
  folderViewValue: unknown;
  applyCommand: (cmd: unknown) => void;
};

type Deps = Parameters<typeof createOrderCommands>[0];

const depsFor = (manager: unknown, applySpy = vi.fn()): Deps => {
  const i = manager as Internals;
  return {
    docOf: () => asInvalidInput<OrderDoc>(i.orderDoc),
    registryOf: () => asInvalidInput<LayerRegistry>(i.layerRegistry),
    folderViewOf: () => asInvalidInput<FolderView>(i.folderViewValue),
    uiOf: () => null,
    uiContainerOf: () => null,
    apply: cmd => {
      applySpy(cmd);
      i.applyCommand(cmd);
    },
    enforceOrder: () => {},
    reapplyCurrentDoc: () => {},
    canReorderBetween: () => true,
    warn: vi.fn(),
  };
};

const partFor = (
  manager: unknown,
  applySpy = vi.fn(),
  overrides: Partial<Deps> = {},
) => ({
  applySpy,
  part: createOrderCommands({ ...depsFor(manager, applySpy), ...overrides }),
});

beforeEach(() => {
  window.localStorage.clear();
  window.CONFIG = { ...window.CONFIG, name: "LayerControl", locale_code: "en" };
});

describe("createOrderCommands", () => {
  it("refuses blank folder names and duplicates without a second doc write", () => {
    const { manager } = initFixture();
    const { part, applySpy } = partFor(manager);
    expect(part.createFolder("overlay", "  ")).toEqual({ ok: false, reason: "blank" });
    expect(applySpy).not.toHaveBeenCalled();
    expect(part.createFolder("overlay", "Ops")).toEqual({ ok: true, key: "ops" });
    expect(applySpy).toHaveBeenCalledTimes(1);
    expect(applySpy.mock.calls[0][0]).toMatchObject({
      type: COMMAND_TYPES.CREATE_FOLDER,
    });
    expect(part.createFolder("overlay", "Ops")).toEqual({
      ok: false,
      reason: "duplicate",
    });
    expect(applySpy).toHaveBeenCalledTimes(1);
  });

  it("returns false for unknown layers, self-drops and unknown rows", () => {
    const { manager } = initFixture();
    const { part, applySpy } = partFor(manager);
    expect(part.bringLayerToFront("ghost")).toBe(false);
    expect(part.reorderLayer("ghost", "overlay1")).toBe(false);
    expect(part.reorderLayer("overlay1", "overlay1")).toBe(false);
    expect(part.reorderLayer("overlay1", "ghost")).toBe(false);
    expect(part.moveLayerToFolder("ghost", "nope")).toBe(false);
    expect(part.moveLayerToRootAt("ghost", null)).toBe(false);
    expect(part.nodeRoleOf("ghost")).toBeNull();
    expect(part.stepRow("ghost", true)).toBe(false);
    expect(part.moveRow("ghost", true)).toBe(false);
    expect(applySpy).not.toHaveBeenCalled();
  });

  it("refuses a cross-role drop before touching the doc", () => {
    const { manager } = initFixture();
    const { part, applySpy } = partFor(manager, vi.fn(), {
      canReorderBetween: () => false,
    });
    expect(part.reorderLayer("overlay1", "base1")).toBe(false);
    expect(applySpy).not.toHaveBeenCalled();
  });

  it("steps folder rows and resolves a folder role from its first member", () => {
    const { manager } = initFixture();
    const { part } = partFor(manager);
    expect(part.createFolder("overlay", "Alpha")).toEqual({
      ok: true,
      key: "alpha",
    });
    expect(part.createFolder("overlay", "Beta")).toEqual({
      ok: true,
      key: "beta",
    });
    const alpha = folderDocKey("overlay", "alpha");
    const beta = folderDocKey("overlay", "beta");
    expect(part.nodeRoleOf(beta)).toBe("overlay");
    expect(part.moveLayerToFolder("overlay1", "alpha")).toBe(true);
    expect(part.nodeRoleOf(alpha)).toBe("overlay");
    expect(part.moveLayerToFolder("overlay1", "missing")).toBe(false);
    expect(part.stepRow(alpha, false)).toBe(true);
    expect(part.moveRow(alpha, true)).toBe(true);
  });

  it("reports a second commit failure, then throws the first", () => {
    const { manager } = initFixture();
    const first = new Error("price-order failed");
    const second = new Error("reapply-current-doc failed");
    const warn = vi.fn();
    const { part } = partFor(manager, vi.fn(), {
      enforceOrder: () => {
        throw first;
      },
      reapplyCurrentDoc: () => {
        throw second;
      },
      warn,
    });
    // A failed commit has no panel fan-out: the doc apply never ran, so the
    // one view channel has no order hint to publish. Both commit failures are
    // still reported by finalize; only the first reaches the caller.
    expect(() => part.reorderLayer("overlay1", "base1")).toThrow(first);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("failed after an earlier error"),
      second,
    );
  });

  type DocNode = {
    kind: string;
    parent: string | null;
    rank: string;
    role?: string;
    name?: string;
  };
  const syntheticDoc = (
    manager: unknown,
    edit: (nodes: Record<string, DocNode>) => void,
  ) => {
    const nodes = structuredClone((manager as Internals).orderDoc.nodes) as Record<
      string,
      DocNode
    >;
    edit(nodes);
    return { nodes };
  };
  const syntheticRegistry = (ids: string[], baseId = "") => {
    const entries = ids.map(id => ({ id, role: id === baseId ? "base" : "overlay" }));
    return {
      layers: entries,
      get: (id: string) => entries.find(entry => entry.id === id),
      indexOf: (item: unknown) => entries.indexOf(item as (typeof entries)[number]),
    };
  };
  const syntheticPart = (
    manager: unknown,
    doc: unknown,
    registry: unknown,
    canReorderBetween: () => boolean = () => true,
  ) =>
    partFor(manager, vi.fn(), {
      docOf: () => asInvalidInput<OrderDoc>(doc),
      registryOf: () => asInvalidInput<LayerRegistry>(registry),
      apply: vi.fn(),
      canReorderBetween,
    }).part;

  it("returns the no-op verdict when the doc and registry disagree", () => {
    const { manager } = initFixture();
    const registry = syntheticRegistry(["overlay1", "base1"]);
    const missingLayer = syntheticDoc(manager, nodes => {
      delete nodes["layer:overlay1"];
      delete nodes["layer:base1"];
    });
    const part = syntheticPart(manager, missingLayer, registry);
    expect(part.bringLayerToFront("base1")).toBe(false);
    expect(part.reorderLayer("overlay1", "base1")).toBe(false);
    expect(part.moveLayerToFolder("overlay1", "")).toBe(false);
    expect(part.moveLayerToRootAt("overlay1", null)).toBe(false);
    expect(part.stepRow("layer:overlay1", true)).toBe(false);

    const badParent = syntheticDoc(manager, nodes => {
      nodes["layer:overlay1"].parent = "folder:overlay:ghost";
      nodes["layer:base1"].parent = "folder:overlay:ghost";
    });
    expect(
      syntheticPart(manager, badParent, registry).stepRow("layer:overlay1", false),
    ).toBe(false);
  });

  it("resolves folder names, prefixed keys and out-of-range roots", () => {
    const { manager } = initFixture();
    const registry = syntheticRegistry(["overlay1", "base1"]);
    const rank = (syntheticDoc(manager, () => {}).nodes as Record<string, DocNode>)[
      "layer:overlay1"
    ].rank;
    const doc = syntheticDoc(manager, nodes => {
      nodes["folder:overlay:alpha"] = {
        kind: ORDER_KIND.FOLDER,
        parent: null,
        rank,
        role: "overlay",
        name: "Alpha",
      };
      nodes["folder:overlay:weird"] = {
        kind: ORDER_KIND.FOLDER,
        parent: null,
        rank,
        role: "overlay",
        name: "Legacy Name",
      };
    });
    const part = syntheticPart(manager, doc, registry);
    expect(part.moveLayerToRootAt("overlay1", "Alpha")).toBe(true);
    expect(part.moveLayerToRootAt("overlay1", "Legacy Name")).toBe(true);
    expect(part.moveLayerToRootAt("overlay1", "layer:base1")).toBe(true);
    expect(part.moveLayerToRootAt("overlay1", "layer:ghost")).toBe(true);
    expect(
      part.reorderFolder(
        "overlay",
        "folder:overlay:alpha",
        "folder:overlay:weird",
        false,
      ),
    ).toBe(true);
    expect(part.reorderFolder("overlay", "alpha", "weird", true)).toBe(true);
  });

  it("resolves every node-role branch, including missing registrants and group rows", () => {
    const { manager } = initFixture();
    const doc = syntheticDoc(manager, nodes => {
      const rank = nodes["layer:overlay1"].rank;
      nodes["folder:overlay:empty"] = {
        kind: ORDER_KIND.FOLDER,
        parent: null,
        rank,
        name: "Empty",
      };
      nodes["folder:overlay:outer"] = {
        kind: ORDER_KIND.FOLDER,
        parent: null,
        rank,
        name: "Outer",
      };
      nodes["folder:overlay:inner"] = {
        kind: ORDER_KIND.FOLDER,
        parent: "folder:overlay:outer",
        rank,
      };
      nodes["folder:overlay:with-member"] = {
        kind: ORDER_KIND.FOLDER,
        parent: null,
        rank,
      };
      nodes["layer:unregistered"] = {
        kind: ORDER_KIND.LAYER,
        parent: "folder:overlay:with-member",
        rank,
      };
      nodes["group:ghost"] = { kind: ORDER_KIND.GROUP, parent: null, rank };
      // A group whose first member is a registered layer: the member arm of
      // nodeRoleOf returns that layer's registry role.
      nodes["group:live"] = { kind: ORDER_KIND.GROUP, parent: null, rank };
      nodes["layer:base1"].parent = "group:live";
    });
    const part = syntheticPart(manager, doc, syntheticRegistry(["base1"]));
    expect(part.nodeRoleOf("layer:overlay1")).toBeNull();
    expect(part.nodeRoleOf("folder:overlay:empty")).toBeNull();
    expect(part.nodeRoleOf("folder:overlay:inner")).toBeNull();
    expect(part.nodeRoleOf("folder:overlay:with-member")).toBeNull();
    expect(part.nodeRoleOf("group:ghost")).toBeNull();
    expect(part.nodeRoleOf("group:live")).toBe("overlay");
  });

  it("reports the move verdict and takes the early no-op branches", () => {
    const { manager } = initFixture();
    const doc = syntheticDoc(manager, () => {});
    const registry = syntheticRegistry(["overlay1", "base1"]);
    // A registry with a real base layer: front is a no-op for the top overlay
    // and for a base layer.
    const frontRegistry = syntheticRegistry(["overlay1", "base1"], "base1");
    expect(
      syntheticPart(manager, doc, frontRegistry).bringLayerToFront("overlay1"),
    ).toBe(false);
    expect(syntheticPart(manager, doc, frontRegistry).bringLayerToFront("base1")).toBe(
      false,
    );
    expect(syntheticPart(manager, doc, registry).bringLayerToFront("ghost")).toBe(
      false,
    );

    const sourceMissing = syntheticDoc(manager, nodes => {
      delete nodes["layer:overlay1"];
    });
    expect(
      syntheticPart(manager, sourceMissing, registry).reorderLayer("overlay1", "base1"),
    ).toBe(false);
    expect(
      syntheticPart(manager, doc, registry).moveLayerToRootAt("overlay1", "Unknown"),
    ).toBe(true);

    const single = syntheticDoc(manager, nodes => {
      delete nodes["layer:base1"];
    });
    expect(
      syntheticPart(manager, single, registry).stepRow("layer:overlay1", true),
    ).toBe(false);
    expect(
      syntheticPart(
        manager,
        doc,
        syntheticRegistry(["overlay1", "base1"], "base1"),
      ).stepRow("layer:overlay1", false),
    ).toBe(false);
    expect(
      syntheticPart(manager, doc, syntheticRegistry(["base1"])).stepRow(
        "layer:overlay1",
        true,
      ),
    ).toBe(false);

    const roles = syntheticDoc(manager, nodes => {
      const rank = nodes["layer:overlay1"].rank;
      nodes["folder:overlay:outer"] = {
        kind: ORDER_KIND.FOLDER,
        parent: null,
        rank,
        name: "Outer",
      };
      nodes["folder:overlay:inner"] = {
        kind: ORDER_KIND.FOLDER,
        parent: "folder:overlay:outer",
        rank,
      };
      nodes["folder:overlay:with-member"] = {
        kind: ORDER_KIND.FOLDER,
        parent: null,
        rank,
      };
      nodes["layer:overlay1"].parent = "folder:overlay:with-member";
    });
    const rolePart = syntheticPart(manager, roles, registry);
    expect(rolePart.nodeRoleOf("folder:overlay:outer")).toBeNull();
    expect(rolePart.nodeRoleOf("folder:overlay:with-member")).toBe("overlay");
  });

  it("returns the same no-op verdict as the controller forwarding for an unknown folder", () => {
    const { manager } = initFixture();
    const { part } = partFor(manager);
    expect(part.reorderFolder("overlay", "ghost", "nope", false)).toBe(false);
    expect(manager.reorderFolder("overlay", "ghost", "nope", false)).toBe(false);
  });

  it("a folder rename rebuilds the panel exactly once", () => {
    // The P3 asked to quantify the rename rebuild: the LAYER_VIEW_CHANGED
    // subscriber only patches row content, so the explicit call is the one
    // full rebuild. Pin the count so a second one (or a silent removal) is RED.
    const { manager } = initFixture();
    const rebuild = vi.fn();
    const { part, applySpy } = partFor(manager, vi.fn(), {
      uiOf: () => asDouble<LayerUI>({ rebuildAfterLayoutChange: rebuild }),
    });
    expect(part.createFolder("overlay", "Ops")).toEqual({ ok: true, key: "ops" });
    rebuild.mockClear();
    applySpy.mockClear();
    expect(part.renameFolder("overlay", "ops", "Operations")).toEqual({ ok: true });
    expect(applySpy).toHaveBeenCalledTimes(1);
    expect(rebuild).toHaveBeenCalledTimes(1);
  });
});
