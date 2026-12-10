// menu.reset - the explicit Reset entries in the layer, folder and role menus.
import { findItem, initFixture } from "../fixture.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { INTENT } from "#core/layer/index.js";
import * as CONST from "#control/LayerControl/const.js";
import { readRoleFold } from "#control/LayerControl/fold/index.js";
import {
  isFolderFolded,
  toggleFold,
  toggleFolderFold,
} from "#control/LayerControl/ui/listPanel/drag.js";
import { applyVisibility } from "#control/LayerControl/ui/listPanel/index.js";
import { runMenuAction } from "#control/LayerControl/ui/overlayPanel/menu.js";

describe("ui/list reset entries (menu)", () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.body.innerHTML = "";
  });
  afterEach(() => {
    document.body.innerHTML = "";
  });

  const polygonLayer = () => ({
    options: {},
    getBounds: () => ({ isValid: () => true }),
  });

  const folderFixture = () =>
    initFixture({
      seedLayout: {
        version: 2,
        folders: [{ key: "roads", name: "roads" }],
        order: { overlay: ["roads"] },
        members: {},
      },
      data: [
        {
          id: "rd1",
          name: "Roads",
          role: "overlay",
          folder: "roads",
          layer: polygonLayer(),
        },
      ],
    });

  const entryOf = (row: HTMLElement, action: string): HTMLElement => {
    const entry = row.querySelector(
      `button[data-action="${action}"]`,
    ) as HTMLElement | null;
    expect(entry, action).not.toBeNull();
    return entry!;
  };

  const folderRowOf = (ui: any): HTMLElement =>
    ui.uiContainer!.querySelector(`.${CONST.CLASSES.FOLDER_ROW}`) as HTMLElement;

  const roleRowOf = (ui: any): HTMLElement =>
    ui.uiContainer!.querySelector(
      `[data-role="overlay"].${CONST.CLASSES.ROLE_ROW}`,
    ) as HTMLElement;

  it("layer menu resets the visibility intent to the author default", () => {
    const { ui } = initFixture({});
    const item = findItem(ui, "overlay1");
    applyVisibility(ui, "overlay1", false);
    expect(ui.intentStore.isIntentSet("overlay1", INTENT.VISIBLE)).toBe(true);

    ui.openMoreMenu(item);

    const entry = entryOf(item, CONST.ACTION.RESET_VISIBLE);
    expect(entry.getAttribute("aria-disabled")).not.toBe("true");
    runMenuAction(ui, entry);
    expect(ui.intentStore.isIntentSet("overlay1", INTENT.VISIBLE)).toBe(false);
  });

  it("folder menu resets the fold opinion to the author default", () => {
    const { ui } = folderFixture();
    ui.listPanel.authorFoldedFolders = new Set(["folder:overlay:roads"]);
    expect(isFolderFolded(ui, "overlay", "roads")).toBe(true);
    toggleFolderFold(ui, "overlay", "roads"); // explicit expand over the author fold
    expect(ui.listPanel.foldedFolders["folder:overlay:roads"]).toBe(false);
    const row = folderRowOf(ui);

    ui.openMoreMenu(row);

    const entry = entryOf(row, CONST.ACTION.RESET_FOLDER_FOLD);
    expect(entry.getAttribute("aria-disabled")).not.toBe("true");
    runMenuAction(ui, entry);
    expect(ui.listPanel.foldedFolders["folder:overlay:roads"]).toBeUndefined();
    // The effective state, not just the map key, is back on the author default.
    expect(isFolderFolded(ui, "overlay", "roads")).toBe(true);
  });

  it("role menu resets the fold opinion to the author default", () => {
    const { ui } = initFixture({});
    ui.listPanel.authorDefaultFoldedRoles = { overlay: true };
    toggleFold(ui, "overlay"); // explicit expand over the author fold
    expect(ui.listPanel.foldedRoles.overlay).toBe(false);
    const row = roleRowOf(ui);

    ui.openRoleMenu(row);

    const entry = entryOf(row, CONST.ACTION.RESET_ROLE_FOLD);
    expect(entry.getAttribute("aria-disabled")).not.toBe("true");
    runMenuAction(ui, entry);
    expect(ui.listPanel.foldedRoles.overlay).toBeUndefined();
    expect(readRoleFold(ui.listPanel, "overlay")).toBe(true);
  });

  it("is a no-op when the menu context is gone", () => {
    const { ui } = initFixture({});
    for (const action of [
      CONST.ACTION.RESET_VISIBLE,
      CONST.ACTION.RESET_FOLDER_FOLD,
      CONST.ACTION.RESET_ROLE_FOLD,
    ]) {
      const mi = document.createElement("button");
      mi.setAttribute("data-action", action);
      runMenuAction(ui, mi);
      expect(ui.overlayPanel.activeMenu).toBeNull();
    }
  });

  it("disables every reset entry while the user holds no opinion", () => {
    const { ui } = folderFixture();
    const item = findItem(ui, "rd1");
    ui.openMoreMenu(item);
    expect(
      entryOf(item, CONST.ACTION.RESET_VISIBLE).getAttribute("aria-disabled"),
    ).toBe("true");

    const folderRow = folderRowOf(ui);
    ui.openMoreMenu(folderRow);
    expect(
      entryOf(folderRow, CONST.ACTION.RESET_FOLDER_FOLD).getAttribute("aria-disabled"),
    ).toBe("true");

    const roleRow = roleRowOf(ui);
    ui.openRoleMenu(roleRow);
    expect(
      entryOf(roleRow, CONST.ACTION.RESET_ROLE_FOLD).getAttribute("aria-disabled"),
    ).toBe("true");
  });
});
