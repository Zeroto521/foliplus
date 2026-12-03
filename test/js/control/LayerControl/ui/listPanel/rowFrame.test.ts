// test/js/control/LayerControl/ui/listPanel/rowFrame — keyed patch commit.
import { attachedPanel } from "../fixture.js";
import { folderFixture } from "./drag.fixture.js";
import { describe, expect, it, vi } from "vitest";
import * as CONST from "#control/LayerControl/const.js";
import { syncRowOrder } from "#control/LayerControl/ui/listPanel/index.js";
import { ROW_KIND } from "#control/LayerControl/ui/listPanel/railVocabulary.js";
import {
  buildRowFrame,
  commitRowFrame,
} from "#control/LayerControl/ui/listPanel/rowFrame.js";
import { computeRowPatch } from "#control/LayerControl/ui/listPanel/rowPatch.js";

type FixtureUI = ReturnType<typeof folderFixture>["ui"];

const emptyCallbacks = (ui: FixtureUI) => ({
  createNode: (
    row: import("#control/LayerControl/ui/listPanel/rowModel.js").RowModel,
  ) => {
    const el = document.createElement("div");
    el.setAttribute(CONST.DATA.ORDER_KEY, (row as { key: string }).key);
    return el;
  },
  needsMove: (node: HTMLElement, settled: HTMLElement | null) =>
    settled
      ? node.previousElementSibling !== settled
      : attachedPanel(ui).firstElementChild !== node,
});

const domKeys = (ui: FixtureUI): string[] =>
  Array.from(
    attachedPanel(ui).querySelectorAll<HTMLElement>(`[${CONST.DATA.ORDER_KEY}]`),
  ).map(el => el.getAttribute(CONST.DATA.ORDER_KEY) ?? "");

describe("computeRowPatch", () => {
  it("creates only keys absent from the current frame", () => {
    const { ui } = folderFixture(["a"]);
    const frame = buildRowFrame(ui);
    const patch = computeRowPatch([], frame);
    expect(patch.creates.map(r => r.key)).toEqual(frame.map(r => r.key));
    expect(patch.paints).toEqual([]);
    expect(patch.removes).toEqual([]);
  });

  it("paints mounted keys and never removes stray or group rows", () => {
    const { ui } = folderFixture(["a"]);
    const frame = buildRowFrame(ui);
    const withGroup = [...frame, { ...frame[1], kind: ROW_KIND.GROUP }];
    const patch = computeRowPatch(
      frame.map(r => r.key),
      withGroup,
    );
    expect(patch.creates).toEqual([]);
    expect(patch.paints.map(r => r.key)).toEqual(frame.map(r => r.key));
    expect(patch.removes).toEqual([]);
  });
});

describe("commitRowFrame", () => {
  it("syncRowOrder restores a diverged row and keeps focus on its descendant", () => {
    const { ui } = folderFixture(["a", "b"]);
    const panel = attachedPanel(ui);
    const row = panel.querySelector<HTMLElement>(`[${CONST.DATA.LAYER_ID}="a1"]`);
    const input = row?.querySelector<HTMLElement>("input");
    if (!row || !input) throw new Error("fixture row has no checkbox");
    syncRowOrder(ui);
    const expected = domKeys(ui);
    panel.appendChild(row);
    input.focus();
    expect(domKeys(ui)).not.toEqual(expected);
    expect(document.activeElement).toBe(input);
    syncRowOrder(ui);
    expect(domKeys(ui)).toEqual(expected);
    expect(document.activeElement).toBe(input);
  });

  it("buildRowFrame applies default fold facts when the panel omits them", () => {
    const { ui } = folderFixture(["a"]);
    const panel = ui.listPanel as unknown as Record<string, unknown>;
    const saved = {
      foldedRoles: panel.foldedRoles,
      authorDefaultFoldedRoles: panel.authorDefaultFoldedRoles,
      authorFoldedFolders: panel.authorFoldedFolders,
      foldedFolders: panel.foldedFolders,
    };
    panel.foldedRoles = undefined;
    panel.authorDefaultFoldedRoles = undefined;
    panel.authorFoldedFolders = undefined;
    panel.foldedFolders = undefined;
    try {
      const frame = buildRowFrame(ui);
      const role = frame.find(row => row.key === "role:overlay");
      const member = frame.find(row => row.key === "layer:a1");
      expect(role?.folded).toBe(false);
      expect(role?.ariaExpanded).toBe(true);
      expect(member?.hiddenByAncestor).toBe(false);
    } finally {
      Object.assign(panel, saved);
    }
  });

  it("creates a mounted folder branch but skips an unmounted one", () => {
    const { ui } = folderFixture(["a"]);
    const panel = attachedPanel(ui);
    const frame = buildRowFrame(ui);
    const folder = frame.find(row => row.kind === ROW_KIND.FOLDER);
    if (!folder) throw new Error("fixture has no folder row");
    const folderSel = `${CONST.SEL.FOLDER_ROW}[${CONST.DATA.FOLDER_KEY}="a"]`;
    expect(panel.querySelector(folderSel)).not.toBeNull();
    commitRowFrame(ui, frame, {
      ...emptyCallbacks(ui),
      shouldCreate: row =>
        row.kind !== ROW_KIND.FOLDER || panel.querySelector(folderSel) !== null,
    });
    expect(panel.querySelectorAll(folderSel)).toHaveLength(1);
    panel.querySelector(folderSel)?.remove();
    expect(panel.querySelector(folderSel)).toBeNull();
    commitRowFrame(ui, frame, {
      ...emptyCallbacks(ui),
      shouldCreate: row =>
        row.kind !== ROW_KIND.FOLDER || panel.querySelector(folderSel) !== null,
    });
    expect(panel.querySelector(folderSel)).toBeNull();
    expect(domKeys(ui)).toContain("layer:a1");
  });

  it("syncRowOrder only moves mounted rows, never synthesises missing ones", () => {
    const { ui } = folderFixture(["a", "b"]);
    const panel = attachedPanel(ui);
    const expected = domKeys(ui);
    const row = panel.querySelector<HTMLElement>(`[${CONST.DATA.LAYER_ID}="a1"]`);
    if (!row) throw new Error("fixture has no a1 row");
    row.remove();
    syncRowOrder(ui);
    expect(panel.querySelector(`[${CONST.DATA.LAYER_ID}="a1"]`)).toBeNull();
    expect(domKeys(ui).some(key => key === "layer:a1")).toBe(false);
    panel.appendChild(row);
    expect(domKeys(ui)).not.toEqual(expected);
    syncRowOrder(ui);
    expect(domKeys(ui)).toEqual(expected);
  });
  it("commitRowFrame is a no-op with no container", () => {
    const { ui } = folderFixture(["a"]);
    const noContainer = { uiContainer: null } as unknown as FixtureUI;
    const insertBefore = vi.spyOn(attachedPanel(ui), "insertBefore");
    expect(commitRowFrame(noContainer, buildRowFrame(ui), emptyCallbacks(ui))).toEqual(
      [],
    );
    expect(insertBefore).not.toHaveBeenCalled();
  });
});
