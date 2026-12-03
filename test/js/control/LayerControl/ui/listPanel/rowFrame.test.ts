// test/js/control/LayerControl/ui/listPanel/rowFrame — keyed DOM order commit.
import { attachedPanel } from "../fixture.js";
import { folderFixture } from "./drag.fixture.js";
import { describe, expect, it, vi } from "vitest";
import * as CONST from "#control/LayerControl/const.js";
import { syncRowOrder } from "#control/LayerControl/ui/listPanel/index.js";
import {
  ROW_KEY_PREFIX,
  ROW_KIND,
} from "#control/LayerControl/ui/listPanel/railVocabulary.js";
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
  index: Index,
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

describe("rowFrame adapter fallbacks have observable behavior", () => {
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

  it("a missing role anchor is warned and omitted from the target list", () => {
    const { ui } = folderFixture(["a"]);
    const warn = vi.fn();
    (ui as unknown as { log: { warn: (message: string) => void } }).log = { warn };
    const index = indexOf(ui);
    index.anchors.clear();
    const targets = rowFrameTargets(ui, buildRowFrame(ui), index);
    expect(
      targets.filter(el => el.classList.contains(CONST.CLASSES.TOGGLE_ALL)),
    ).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      "syncRowOrder: role rows present, anchor missing",
    );
  });

  it("a layer frame entry without a layer id and a branch without a key are skipped", () => {
    const { ui } = folderFixture(["a"]);
    const frame = buildRowFrame(ui);
    const layer = frame.find(row => row.kind === ROW_KIND.LAYER);
    const branch = frame.find(row => row.key.startsWith("folder:"));
    if (!layer || !branch) throw new Error("fixture frame lacks layer or folder");
    const malformed = [
      { ...layer, layer: undefined },
      { ...branch, entry: undefined },
    ] as never as typeof frame;
    expect(rowFrameTargets(ui, malformed, indexOf(ui))).toEqual([]);

    const orphanBranch = [
      { ...branch, entry: { ...(branch.entry as object), key: "missing" } },
    ] as never as typeof frame;
    expect(rowFrameTargets(ui, orphanBranch, indexOf(ui))).toEqual([]);
  });

  it("commitRowFrame is a no-op with no targets or no container", () => {
    const { ui } = folderFixture(["a"]);
    const panel = attachedPanel(ui);
    const before = panel.innerHTML;
    const insertBefore = vi.spyOn(panel, "insertBefore");
    expect(commitRowFrame(ui, [], () => true)).toBe(0);
    expect(insertBefore).not.toHaveBeenCalled();

    const noContainer = { uiContainer: null } as unknown as FixtureUI;
    const row = panel.firstElementChild as HTMLElement;
    expect(commitRowFrame(noContainer, [row], () => true)).toBe(0);
    expect(insertBefore).not.toHaveBeenCalled();
    expect(panel.innerHTML).toBe(before);
  });

  it("a false needsMove decision performs no DOM write", () => {
    const { ui } = folderFixture(["a"]);
    const insertBefore = vi.spyOn(attachedPanel(ui), "insertBefore");
    const targets = rowFrameTargets(ui, buildRowFrame(ui), indexOf(ui));
    expect(commitRowFrame(ui, targets, () => false)).toBe(0);
    expect(insertBefore).not.toHaveBeenCalled();
  });
});
