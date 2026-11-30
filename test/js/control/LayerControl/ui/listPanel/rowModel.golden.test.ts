// test/js/control/LayerControl/ui/listPanel/rowModel.golden — model projection matches the current DOM exactly.
import { attachedPanel, initFixture } from "../fixture.js";
import { domRowKeys, modelInputOf } from "./rowModel.fixture.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ROLE } from "#core/layer/index.js";
import * as CONST from "#control/LayerControl/const.js";
import { toggleFolderFold } from "#control/LayerControl/ui/listPanel/drag.js";
import {
  renderInitialList,
  toggleFold,
} from "#control/LayerControl/ui/listPanel/index.js";
import { RAIL_ATTRIBUTE } from "#control/LayerControl/ui/listPanel/railVocabulary.js";
import { buildRowsModel } from "#control/LayerControl/ui/listPanel/rowModel.js";

const data = [
  { id: "a", name: "A", role: ROLE.OVERLAY, folder: "Roads" },
  { id: "b", name: "B", role: ROLE.OVERLAY },
  { id: "m", name: "M", role: ROLE.BASE },
];

const expectGolden = (ui: Parameters<typeof modelInputOf>[0]): void => {
  const panel = attachedPanel(ui);
  const model = buildRowsModel(modelInputOf(ui));
  expect(domRowKeys(panel)).toEqual(model.map(row => row.key));
  Array.from(panel.children).forEach((child, idx) => {
    const el = child as HTMLElement;
    const row = model[idx];
    if (row.key.startsWith("role:") || row.key.startsWith("folder:")) {
      // The role header carries aria-expanded on its fold button; the folder
      // row carries it both on the row and on its button. Read whichever owns it.
      const expanded =
        el.getAttribute("aria-expanded") ??
        el.querySelector("[aria-expanded]")?.getAttribute("aria-expanded");
      expect(expanded).toBe(row.folded ? "false" : "true");
    }
    if (row.key.startsWith("folder:")) {
      expect(el.classList.contains(CONST.CLASSES.FOLDED)).toBe(row.folded);
    }
    if (row.key.startsWith("layer:")) {
      expect(el.classList.contains(CONST.CLASSES.GROUP_FOLDED)).toBe(
        row.hiddenByAncestor,
      );
      // Tree facts are part of the model contract: the connector glyph must
      // agree with isLastSibling; a rail-depth attribute, when present, must
      // agree with the model depth.
      if (row.parentKey !== null) {
        const tree = el.querySelector<HTMLElement>(CONST.SEL.FOLD_TREE);
        expect(tree?.classList.contains(CONST.CLASSES.FOLD_TREE_LAST)).toBe(
          row.isLastSibling,
        );
        expect(tree?.classList.contains(CONST.CLASSES.FOLD_TREE_MID)).toBe(
          !row.isLastSibling,
        );
        const rail = el.querySelector<HTMLElement>(`[${RAIL_ATTRIBUTE.DEPTH}]`);
        if (rail) {
          expect(Number(rail.getAttribute(RAIL_ATTRIBUTE.DEPTH))).toBe(row.depth);
        }
      }
    }
  });
};

describe("row model golden DOM parity", () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.body.innerHTML = "";
  });
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("matches the initial render", () => {
    const { ui } = initFixture({ data });
    renderInitialList(ui);
    expectGolden(ui);
  });

  it("documents the pre-existing late-registration drift (P3 target)", () => {
    const { manager, ui } = initFixture({ data });
    renderInitialList(ui);
    manager.registerLayer({ id: "late", name: "Late", role: ROLE.OVERLAY });
    const modelKeys = buildRowsModel(modelInputOf(ui)).map(row => row.key);
    // The model follows the single source (orderView entries): a root layer
    // sits before the folder branch. insertLayerItem still anchors on the
    // first ROW of the role (list.ts:666-766), so the live DOM puts the late
    // row just after the folder header. Pin both sides: P3 removes this
    // second criterion, and this test must then flip to expectGolden.
    expect(modelKeys).toEqual([
      "role:overlay",
      "layer:late",
      "folder:overlay:roads",
      "layer:a",
      "layer:b",
      "role:base",
      "layer:m",
      "layer:foliplus_color_map",
    ]);
    expect(domRowKeys(attachedPanel(ui))).toEqual([
      "role:overlay",
      "folder:overlay:roads",
      "layer:late",
      "layer:a",
      "layer:b",
      "role:base",
      "layer:m",
      "layer:foliplus_color_map",
    ]);
  });

  it("matches a folded role and a folded folder", () => {
    const { ui } = initFixture({ data });
    renderInitialList(ui);
    toggleFolderFold(ui, ROLE.OVERLAY, "Roads");
    expectGolden(ui);
    toggleFold(ui, ROLE.OVERLAY);
    expectGolden(ui);
  });

  it("matches a reorder", () => {
    const { manager, ui } = initFixture({
      data: [
        { id: "z", name: "Z", role: ROLE.OVERLAY },
        { id: "y", name: "Y", role: ROLE.OVERLAY },
      ],
    });
    renderInitialList(ui);
    manager.moveLayerUp("y");
    expectGolden(ui);
  });
});
