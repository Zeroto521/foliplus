// test/js/control/LayerControl/ui/listPanel/rowFrame — keyed DOM order commit.
import { attachedPanel } from "../fixture.js";
import { folderFixture } from "./drag.fixture.js";
import { describe, expect, it } from "vitest";
import * as CONST from "#control/LayerControl/const.js";
import { syncRowOrder } from "#control/LayerControl/ui/listPanel/index.js";
import { ROW_KEY_PREFIX } from "#control/LayerControl/ui/listPanel/railVocabulary.js";
import {
  buildRowFrame,
  commitRowFrame,
  rowFrameTargets,
} from "#control/LayerControl/ui/listPanel/rowFrame.js";

type FixtureUI = ReturnType<typeof folderFixture>["ui"];

type Index = {
  rows: Map<string, HTMLElement>;
  anchors: Map<string, HTMLElement>;
  folders: Map<string, HTMLElement>;
};

const indexOf = (ui: FixtureUI): Index => {
  const panel = attachedPanel(ui);
  const index: Index = {
    rows: new Map(),
    anchors: new Map(),
    folders: new Map(),
  };
  for (const child of Array.from(panel.children)) {
    const el = child as HTMLElement;
    const id = el.getAttribute(CONST.DATA.LAYER_ID);
    const folder = el.getAttribute(CONST.DATA.FOLDER_KEY);
    const role = el.getAttribute(CONST.DATA.ROLE);
    if (id) index.rows.set(id, el);
    else if (folder) index.folders.set(folder, el);
    else if (role && el.classList.contains(CONST.CLASSES.TOGGLE_ALL)) {
      index.anchors.set(role, el);
    }
  }
  return index;
};

const domKeys = (ui: FixtureUI): string[] =>
  Array.from(
    attachedPanel(ui).querySelectorAll<HTMLElement>(`[${CONST.DATA.ORDER_KEY}]`),
  ).map(el => el.getAttribute(CONST.DATA.ORDER_KEY) ?? "");

const commit = (
  ui: FixtureUI,
  entries: readonly { key: string }[],
  index: RowFrameDomIndex,
): void => {
  const targets = rowFrameTargets(ui, entries as never, index);
  const container = attachedPanel(ui);
  commitRowFrame(ui, targets, (node, settled) =>
    settled
      ? node.previousElementSibling !== settled
      : container.firstElementChild !== node,
  );
};

describe("commitRowFrame", () => {
  it("matches the frame order and is idempotent on a second commit", () => {
    const { ui } = folderFixture(["a", "b"]);
    const frame = buildRowFrame(ui);
    const index = indexOf(ui);
    const expected = frame
      .filter(row => !row.key.startsWith(ROW_KEY_PREFIX.ROLE))
      .map(row => row.key);
    commit(ui, frame, index);
    expect(domKeys(ui)).toEqual(expected);
    const html = attachedPanel(ui).innerHTML;
    commit(ui, frame, index);
    expect(attachedPanel(ui).innerHTML).toBe(html);
  });

  it("moves rows to a new frame order without rebuilding them", () => {
    const { ui } = folderFixture(["a", "b"]);
    const frame = buildRowFrame(ui);
    const index = indexOf(ui);
    const firstRow = index.rows.get("a1");
    const reversed = [...frame].reverse();
    commit(ui, reversed, index);
    expect(domKeys(ui)).toEqual(
      reversed
        .filter(row => !row.key.startsWith(ROW_KEY_PREFIX.ROLE))
        .map(row => row.key),
    );
    expect(index.rows.get("a1")).toBe(firstRow);
  });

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
});
