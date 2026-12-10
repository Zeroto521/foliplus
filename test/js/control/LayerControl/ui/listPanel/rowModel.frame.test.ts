// test/js/control/LayerControl/ui/listPanel/rowModel.frame — order frame projection.
import { folderFixture } from "./drag.fixture.js";
import { describe, expect, it } from "vitest";
import { NODE_KEY_PREFIX, ORDER_KIND } from "#core/layer/index.js";
import { ROW_KIND } from "#control/LayerControl/ui/listPanel/railVocabulary.js";
import { buildRowsModel } from "#control/LayerControl/ui/listPanel/rowModel.js";
import type { LayerUI } from "#control/LayerControl/ui/surface.js";

type RowsModelInput = Parameters<typeof buildRowsModel>[0];

const inputOf = (ui: LayerUI): RowsModelInput => ({
  entries: ui.c.orderView().entries,
  layers: ui.c.layers,
  folderView: ui.c.folderView,
  fold: {
    intentRoles: ui.listPanel.foldedRoles ?? {},
    authorRoles: ui.listPanel.authorDefaultFoldedRoles ?? {},
    authorFolders: ui.listPanel.authorFoldedFolders ?? new Set<string>(),
    intentFolders: ui.listPanel.foldedFolders ?? {},
  },
});

describe("buildRowsModel — order frame", () => {
  it("emits role → folder → member rows in View order", () => {
    const { ui } = folderFixture(["a", "b"]);
    const keys = buildRowsModel(inputOf(ui))
      .filter(row => row.role === "overlay")
      .map(row => row.key);
    expect(keys).toEqual([
      "role:overlay",
      `${NODE_KEY_PREFIX.FOLDER}overlay:a`,
      `${NODE_KEY_PREFIX.LAYER}a1`,
      `${NODE_KEY_PREFIX.FOLDER}overlay:b`,
      `${NODE_KEY_PREFIX.LAYER}b1`,
    ]);
  });

  it("projects a late member into its folder slot from the same View", () => {
    const { ui } = folderFixture(["a", "b"]);
    const input = inputOf(ui);
    const late = { ...input.layers[0], id: "late1", name: "late1" };
    const entries = {
      ...input.entries,
      overlay: input.entries.overlay.map(entry =>
        entry.kind === ORDER_KIND.LAYER
          ? entry
          : { ...entry, members: [...entry.members, late] },
      ),
    };
    const keys = buildRowsModel({
      ...input,
      entries,
      layers: [...input.layers, late],
    }).map(row => row.key);
    expect(keys.indexOf(`${NODE_KEY_PREFIX.LAYER}late1`)).toBe(
      keys.indexOf(`${NODE_KEY_PREFIX.FOLDER}overlay:a`) + 2,
    );
  });

  it("honors an explicit roleOrder without inventing a second projection", () => {
    const { ui } = folderFixture(["a"]);
    const input = inputOf(ui);
    const base = { ...input.layers[0], id: "base0", role: "base" as const };
    const frame = buildRowsModel({
      ...input,
      layers: [base, ...input.layers],
      entries: {
        ...input.entries,
        base: [{ kind: ORDER_KIND.LAYER, layer: base }],
      },
      roleOrder: ["overlay", "base"],
    });
    const roles = frame.filter(row => row.kind === ROW_KIND.ROLE).map(row => row.role);
    expect(roles).toEqual(["overlay", "base"]);
    expect(frame.filter(row => row.role === "base").map(row => row.key)).toEqual([
      "role:base",
      `${NODE_KEY_PREFIX.LAYER}base0`,
    ]);
  });
});
