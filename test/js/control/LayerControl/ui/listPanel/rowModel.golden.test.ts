// test/js/control/LayerControl/ui/listPanel/rowModel.golden — model projection matches the current DOM exactly.
import { attachedPanel, initFixture } from "../fixture.js";
import { domRowKeys, modelInputOf } from "./rowModel.fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ROLE } from "#core/layer/index.js";
import * as CONST from "#control/LayerControl/const.js";
import { setActiveItem } from "#control/LayerControl/ui/listPanel/cursor.js";
import { toggleFolderFold } from "#control/LayerControl/ui/listPanel/drag.js";
import { rebuildList, toggleFold } from "#control/LayerControl/ui/listPanel/index.js";
import { RAIL_ATTRIBUTE } from "#control/LayerControl/ui/listPanel/railVocabulary.js";
import { buildRowsModel } from "#control/LayerControl/ui/listPanel/rowModel.js";

const data = [
  { id: "a", name: "A", role: ROLE.OVERLAY, folder: "Roads" },
  { id: "b", name: "B", role: ROLE.OVERLAY },
  { id: "m", name: "M", role: ROLE.BASE },
];

/** Content attributes of every mounted row, read from the DOM alone.
 *  Order is covered by the key assertion, so the index is the row identity here. */
const contentSnapshot = (panel: HTMLElement) =>
  Array.from(panel.children).map((child, idx) => {
    const el = child as HTMLElement;
    const label = el.querySelector<HTMLElement>(`.${CONST.CLASSES.LAYER_LABEL}`);
    const count = el.querySelector<HTMLElement>(CONST.SEL.COUNT_COL);
    const type = el.querySelector<HTMLElement>(`.${CONST.CLASSES.TYPE_ICON_COL}`);
    const toggle = el.querySelector<HTMLInputElement>(
      'input[type="checkbox"], input[type="color"]',
    );
    return {
      idx,
      label: label?.textContent ?? null,
      labelTitle: label?.getAttribute("title") ?? null,
      count: count?.textContent ?? null,
      countClass: count?.className ?? null,
      countTitle: count?.getAttribute("title") ?? null,
      countAria: count?.getAttribute("aria-label") ?? null,
      typeSvg: type?.innerHTML ?? null,
      typeTitle: type?.getAttribute("title") ?? null,
      rowTitle: el.title || null,
      dataTitle: el.getAttribute(CONST.DATA.TITLE),
      checked: toggle ? toggle.checked : null,
      toggleAria: toggle?.getAttribute("aria-label") ?? null,
      toggles: Array.from(el.querySelectorAll<HTMLInputElement>("input")).map(
        input => ({ type: input.type, checked: input.checked }),
      ),
      ariaExpanded: el.getAttribute("aria-expanded"),
      active: el.classList.contains(CONST.CLASSES.ACTIVE),
      groupRow: el.classList.contains(CONST.CLASSES.GROUP_ROW),
      focused: el.classList.contains(CONST.CLASSES.FOCUSED),
    };
  });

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
      // The type cell repeats the count ("count · what it is"). Both halves
      // must come from the same aggregate: render writes the sentence once,
      // and a count-only repaint must refresh the count half or they drift.
      const countEl = el.querySelector<HTMLElement>(CONST.SEL.COUNT_COL);
      expect(
        countEl,
        "a role/folder row must own a count column; a missing column must fail instead of skipping the mirror check",
      ).not.toBeNull();
      const countText = countEl?.textContent ?? "";
      const typeTitle =
        el
          .querySelector<HTMLElement>(`.${CONST.CLASSES.TYPE_ICON_COL}`)
          ?.getAttribute("title") ?? "";
      expect(typeTitle.split(" · ")[0]).toBe(countText);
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
  // Content parity: the incremental (keyed commit) DOM must equal a full
  // rebuild of the same state. This is the half the key/fold checks above
  // cannot see - a count, label, checkbox or type-cell sentence that one
  // path writes and the other does not.
  const committed = contentSnapshot(panel);
  rebuildList(ui);
  expect(contentSnapshot(panel)).toEqual(committed);
};

describe("row model golden DOM parity", () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.body.innerHTML = "";
  });
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("snapshots every toggle and the count class, not just the first control", () => {
    const panel = document.createElement("div");
    const row = document.createElement("div");
    const count = document.createElement("div");
    count.className = `${CONST.SEL.COUNT_COL.slice(1)} count-on`;
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = true;
    const range = document.createElement("input");
    range.type = "range";
    range.value = "0.5";
    row.append(count, checkbox, range);
    panel.append(row);

    const [snap] = contentSnapshot(panel) as unknown as {
      toggles: { type: string; checked: boolean }[];
      countClass: string | null;
    }[];
    expect(snap.toggles).toHaveLength(2);
    expect(snap.toggles.map(t => t.type)).toEqual(["checkbox", "range"]);
    expect(snap.toggles[0].checked).toBe(true);
    expect(snap.countClass).toBe("foliplus-layer-count count-on");
  });
  it("matches the initial render", () => {
    const { ui } = initFixture({ data });
    rebuildList(ui);
    expectGolden(ui);
    // A checked layer row is highlighted; an all-false snapshot would make the
    // ACTIVE comparison vacuous. Target a layer row: role/folder rows get
    // ACTIVE from their own visibility writer, not from applyRowView.
    const layerRow = attachedPanel(ui).querySelector(`[${CONST.DATA.LAYER_ID}="a"]`);
    expect(layerRow?.classList.contains(CONST.CLASSES.ACTIVE)).toBe(true);
  });

  it("late registration follows the same pure frame as the initial render", () => {
    const { manager, ui } = initFixture({ data });
    rebuildList(ui);
    manager.registerLayer({ id: "late", name: "Late", role: ROLE.OVERLAY });
    // A base-role late row repaints the base role header too: its sentence label
    // is the one branch the overlay registration never reaches.
    manager.registerLayer({ id: "lateBase", name: "Late Base", role: ROLE.BASE });
    expectGolden(ui);
  });

  it("matches a folded role and a folded folder", () => {
    const { ui } = initFixture({ data });
    rebuildList(ui);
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
    rebuildList(ui);
    manager.moveLayerUp("y");
    expectGolden(ui);
  });

  it("matches a group row's classes and content", () => {
    const leaf: any = { options: {} };
    const group: any = {
      options: {},
      clearLayers: vi.fn(),
      getBounds: vi.fn(),
      addLayer: vi.fn(),
      removeLayer: vi.fn(),
      getLayers: vi.fn(() => [leaf, leaf]),
      _layers: {},
    };
    group.eachLayer = vi.fn((fn: (child: unknown) => void) => {
      for (const child of [leaf, leaf]) fn(child);
    });
    const { ui } = initFixture({
      data: [...data, { id: "grp", name: "Group", role: ROLE.OVERLAY, layer: group }],
    });
    rebuildList(ui);
    expectGolden(ui);
    const panel = attachedPanel(ui);
    const groupRow = panel.querySelector(`[${CONST.DATA.LAYER_ID}="grp"]`);
    expect(groupRow?.classList.contains(CONST.CLASSES.GROUP_ROW)).toBe(true);
    const leafRow = panel.querySelector(`[${CONST.DATA.LAYER_ID}="a"]`);
    expect(leafRow?.classList.contains(CONST.CLASSES.GROUP_ROW)).toBe(false);
  });

  it("keeps the cursor's FOCUSED class on exactly one row", () => {
    const { ui } = initFixture({ data });
    rebuildList(ui);
    const panel = attachedPanel(ui);
    expect(panel.querySelectorAll(`.${CONST.CLASSES.FOCUSED}`).length).toBe(0);
    setActiveItem(ui, 0);
    expect(panel.querySelectorAll(`.${CONST.CLASSES.FOCUSED}`).length).toBe(1);
    // Moving the cursor must move the marker, not accumulate a second one.
    setActiveItem(ui, 1);
    expect(panel.querySelectorAll(`.${CONST.CLASSES.FOCUSED}`).length).toBe(1);
    // The full rebuild is the other path that mounts rows: it must not drop
    // the cursor marker that the keyed commit path owns.
    expectGolden(ui);
    setActiveItem(ui, -1);
    expect(panel.querySelectorAll(`.${CONST.CLASSES.FOCUSED}`).length).toBe(0);
  });
});
