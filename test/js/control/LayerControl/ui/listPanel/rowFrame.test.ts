// test/js/control/LayerControl/ui/listPanel/rowFrame — keyed patch commit.
import { asDouble } from "../../../../fixture.js";
import { attachedPanel, initFixture, polygonLayer } from "../fixture.js";
import { folderFixture } from "./drag.fixture.js";
import { benchData, rowOf } from "./list.fixture.js";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { type LayerRecord, type OrderView } from "#core/layer/index.js";
import * as CONST from "#control/LayerControl/const.js";
import { syncRowOrder } from "#control/LayerControl/ui/listPanel/index.js";
import { ROW_KIND } from "#control/LayerControl/ui/listPanel/railVocabulary.js";
import {
  buildRowFrame,
  commitRowFrame,
  frameRows,
  publishRowFrame,
  rowAt,
  rowNode,
} from "#control/LayerControl/ui/listPanel/rowFrame.js";
import type { RowModel } from "#control/LayerControl/ui/listPanel/rowModel.js";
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
  /** Manual child-walk shapes syncRowOrder must not carry again. */
  const manualRowScans = (src: string): string[] => {
    const shapes: Array<[string, RegExp]> = [
      ["container.children", /container\.children/],
      ["container.querySelectorAll", /container\.querySelectorAll\(/],
      ["container.firstElementChild", /container\.firstElementChild/],
      ["container.lastElementChild", /container\.lastElementChild/],
    ];
    return shapes.filter(([, shape]) => shape.test(src)).map(([name]) => name);
  };

  it("syncRowOrder keeps one commit and no hand-written child scan", () => {
    // The pre-scan that duplicated commitRowFrame's identity walk is gone: one
    // keyed commit owns scanning, repair, placement and the drift diagnostic.
    const src = readFileSync(
      "foliplus/js/control/LayerControl/ui/listPanel/list.ts",
      "utf8",
    );
    const start = src.indexOf("const syncRowOrder");
    const end = src.indexOf("const refreshTreeConnectors", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const body = src.slice(start, end);
    expect(body.match(/commitRowFrame\(/g)).toHaveLength(1);
    expect(manualRowScans(body)).toEqual([]);
  });

  it("the manual-scan matcher catches every equivalent shape", () => {
    // 判死: each spelling of "walk the container by hand" must be recognised,
    // so a future variant cannot hide from the test above.
    for (const shape of [
      "for (const child of Array.from(container.children)) {}",
      'container.querySelectorAll("[data-layer-id]")',
      "container.firstElementChild",
      "container.lastElementChild",
    ]) {
      expect(manualRowScans(shape).length).toBeGreaterThan(0);
    }
    expect(manualRowScans("commitRowFrame(ui, frame, {})")).toEqual([]);
  });

  it("falls back to the first focusable descendant when the exact path is gone", () => {
    const { ui } = initFixture({ data: benchData(3, 1) });
    const original = rowOf(ui, "overlay_1");
    const duplicate = original.cloneNode(true) as HTMLElement;
    attachedPanel(ui).appendChild(duplicate);
    // Focus a descendant the survivor no longer carries: the exact path fails,
    // so the repair must land on the survivor's first focusable descendant
    // instead of leaving focus on <body>.
    const box = original.querySelector("input")!;
    box.focus();
    duplicate.querySelector("input")?.remove();

    syncRowOrder(ui);

    const fallback = duplicate.querySelector<HTMLElement>("input, button, [tabindex]");
    expect(fallback).not.toBeNull();
    expect(document.activeElement).toBe(fallback);
  });

  it("carries a zero count for a folder row the aggregate table omits", () => {
    // An empty folder (declared in the layout, no live member) has a row but no
    // entry in buildRoleAggregates' folder table. The frame must still carry a
    // complete paint payload for it instead of leaving the count cell stale.
    const { ui } = initFixture({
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
    // Retire the only member: the folder branch stays, its aggregate entry goes.
    ui.c.unregisterLayer("rd1");

    const frame = buildRowFrame(ui);
    const folderRow = frame.find(row => row.kind === ROW_KIND.FOLDER);
    expect(folderRow).toBeDefined();
    expect(folderRow!.paint?.()).toMatchObject({
      kind: ROW_KIND.FOLDER,
      total: 0,
      on: 0,
    });
  });

  it("paints, orders and removes keyed nodes through every applier branch", () => {
    const { ui } = folderFixture(["a"]);
    const panel = attachedPanel(ui);
    const row = (
      key: string,
      kind: (typeof ROW_KIND)[keyof typeof ROW_KIND],
      role = "overlay",
    ) =>
      ({
        key,
        kind,
        depth: 0,
        parentKey: null,
        isLastSibling: true,
        role,
        folded: true,
        hiddenByAncestor: true,
        ariaExpanded: null,
      }) as import("#control/LayerControl/ui/listPanel/rowModel.js").RowModel;
    const group = { ...row("group:g", ROW_KIND.GROUP), ariaExpanded: true };
    const onDuplicate = vi.fn();
    const warnDuplicate = vi.fn();
    commitRowFrame(ui, [], {
      needsMove: () => false,
      onDuplicate,
      warnDuplicate,
    });
    expect(warnDuplicate).not.toHaveBeenCalled();
    const groupNode = document.createElement("div");
    groupNode.setAttribute(CONST.DATA.ORDER_KEY, "group:g");
    const duplicate = document.createElement("div");
    duplicate.setAttribute(CONST.DATA.ORDER_KEY, "group:g");
    panel.appendChild(groupNode);
    panel.appendChild(duplicate);
    commitRowFrame(ui, [], {
      needsMove: () => false,
      onDuplicate,
      warnDuplicate,
      duplicateFallback: el => () => el,
    });
    expect(warnDuplicate).toHaveBeenCalledWith("group:g");
    expect(onDuplicate).toHaveBeenCalledTimes(1);
    expect(panel.querySelectorAll(`[${CONST.DATA.ORDER_KEY}="group:g"]`)).toHaveLength(
      1,
    );
    const created = commitRowFrame(ui, [group, row("layer:painted", ROW_KIND.LAYER)], {
      createNode: r => {
        const el = document.createElement("div");
        if ((r as { key: string }).key === "group:g") return el;
        return document.createElement("div");
      },
      needsMove: () => true,
    });
    expect(created.map(el => el.getAttribute(CONST.DATA.ORDER_KEY))).toEqual([
      "layer:painted",
    ]);
    expect(panel.querySelector(`[${CONST.DATA.ORDER_KEY}="group:g"]`)).not.toBeNull();
  });

  it("buildRowFrame includes a late layer already absent from the view", () => {
    const { ui } = folderFixture(["a"]);
    const late = asDouble<LayerRecord>({
      id: "late",
      name: "Late",
      role: "overlay",
    });
    const frame = buildRowFrame(ui, late);
    expect(frame.some(r => r.key === "layer:late")).toBe(true);
    const present = asDouble<LayerRecord>({ ...late, id: "a1" });
    const same = buildRowFrame(ui, present);
    expect(same.filter(r => r.key === "layer:a1")).toHaveLength(1);
  });
  it("resolves every keyed identity variant without inferring order", () => {
    const { ui } = folderFixture([]);
    const panel = attachedPanel(ui);
    panel.innerHTML = "";
    const node = (attrs: Record<string, string>, className = "") => {
      const el = document.createElement("div");
      el.className = className;
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
      panel.appendChild(el);
      return el;
    };
    node({}, CONST.CLASSES.TOGGLE_ALL);
    node({ [CONST.DATA.FOLDER_KEY]: "no-role" });
    node({ [CONST.DATA.ORDER_KEY]: "group:g" });
    node({});
    node({ [CONST.DATA.LAYER_ID]: "stray" });
    node({ [CONST.DATA.ROLE]: "overlay", [CONST.DATA.FOLDER_KEY]: "a" });
    const makeRow = (
      key: string,
      kind: (typeof ROW_KIND)[keyof typeof ROW_KIND],
      role = "overlay",
    ) =>
      ({
        key,
        kind,
        depth: 0,
        parentKey: null,
        isLastSibling: true,
        role,
        folded: false,
        hiddenByAncestor: false,
        ariaExpanded: null,
      }) as import("#control/LayerControl/ui/listPanel/rowModel.js").RowModel;
    node({ [CONST.DATA.LAYER_ID]: "dup" });
    node({ [CONST.DATA.LAYER_ID]: "dup" });
    commitRowFrame(
      ui,
      [
        makeRow("role:overlay", ROW_KIND.ROLE),
        makeRow("layer:stray", ROW_KIND.LAYER),
        makeRow("group:g", ROW_KIND.GROUP),
      ],
      {
        needsMove: () => false,
        warnDuplicate: vi.fn(),
        duplicateFallback: () => () => panel.firstElementChild as HTMLElement,
        onDuplicate: vi.fn(),
      },
    );
    expect(panel.querySelectorAll(`[${CONST.DATA.LAYER_ID}="dup"]`)).toHaveLength(1);
    expect(panel.querySelector(`[${CONST.DATA.FOLDER_KEY}="a"]`)).not.toBeNull();
  });
  it("skips creation when no renderer is supplied and keeps unmatched nodes untouched", () => {
    const { ui } = folderFixture(["a"]);
    const panel = attachedPanel(ui);
    const stray = document.createElement("div");
    stray.setAttribute("data-stray", "1");
    panel.appendChild(stray);
    const before = Array.from(panel.children);
    commitRowFrame(ui, [], { needsMove: () => false });
    expect(Array.from(panel.children)).toEqual(before);
    const frame = buildRowFrame(ui);
    commitRowFrame(ui, frame, { needsMove: () => false });
    expect(panel.contains(stray)).toBe(true);
  });

  it("creates a keyed placeholder when the renderer declines a row", () => {
    const { ui } = folderFixture([]);
    const panel = attachedPanel(ui);
    const row = {
      key: "layer:ghost",
      kind: ROW_KIND.LAYER,
      depth: 0,
      parentKey: null,
      isLastSibling: true,
      role: "overlay",
      folded: false,
      hiddenByAncestor: false,
      ariaExpanded: null,
      layer: { id: "ghost" },
    } as import("#control/LayerControl/ui/listPanel/rowModel.js").RowModel;
    const created = commitRowFrame(ui, [row], {
      createNode: () => null,
      needsMove: () => false,
    });
    expect(created.map(el => el.getAttribute(CONST.DATA.ORDER_KEY))).toEqual([
      "layer:ghost",
    ]);
    expect(
      panel.querySelector(`[${CONST.DATA.ORDER_KEY}="layer:ghost"]`),
    ).not.toBeNull();
  });
  it("paints existing keyed nodes when the patch has no creations", () => {
    const { ui } = folderFixture(["a"]);
    const panel = attachedPanel(ui);
    const role = panel.querySelector<HTMLElement>(`${CONST.SEL.TOGGLE_ALL}`);
    if (!role) throw new Error("fixture has no role header");
    const edited = buildRowFrame(ui).map(row =>
      row.kind === ROW_KIND.ROLE ? { ...row, folded: true, ariaExpanded: false } : row,
    );
    commitRowFrame(ui, edited, { needsMove: () => false });
    expect(role.classList.contains(CONST.CLASSES.FOLDED)).toBe(true);
    expect(role.querySelector("[aria-expanded]")?.getAttribute("aria-expanded")).toBe(
      "false",
    );
  });
  it("paints only resolvable nodes and registers every created kind", () => {
    const { ui } = folderFixture(["a"]);
    const panel = attachedPanel(ui);
    const makeRow = (
      key: string,
      kind: (typeof ROW_KIND)[keyof typeof ROW_KIND],
      role = "overlay",
    ) =>
      ({
        key,
        kind,
        depth: 0,
        parentKey: null,
        isLastSibling: true,
        role,
        folded: false,
        hiddenByAncestor: false,
        ariaExpanded: null,
      }) as import("#control/LayerControl/ui/listPanel/rowModel.js").RowModel;
    const frame = [
      makeRow("group:missing", ROW_KIND.GROUP),
      makeRow("folder:overlay:missing", ROW_KIND.FOLDER),
      makeRow("layer:painted", ROW_KIND.LAYER),
    ];
    const created = commitRowFrame(ui, frame, {
      createNode: r => {
        const el = document.createElement("div");
        if ((r as { kind: string }).kind === ROW_KIND.GROUP) return null;
        return el;
      },
      needsMove: () => false,
    });
    expect(
      created.some(el => el.getAttribute(CONST.DATA.ORDER_KEY) === "layer:painted"),
    ).toBe(true);
    expect(
      panel.querySelector(`[${CONST.DATA.ORDER_KEY}="folder:overlay:missing"]`),
    ).not.toBeNull();
  });
  it("repairs duplicate keys and indexes every mounted node identity", () => {
    const { ui } = folderFixture(["a"]);
    const panel = attachedPanel(ui);
    const role = panel.querySelector<HTMLElement>(CONST.SEL.TOGGLE_ALL);
    if (!role) throw new Error("fixture has no role header");
    const extra = role.cloneNode(true) as HTMLElement;
    panel.appendChild(extra);
    const warn = vi.fn();
    const beforeRemove = vi.fn();
    const onDuplicate = vi.fn();
    commitRowFrame(ui, buildRowFrame(ui), {
      warnDuplicate: warn,
      beforeRemove,
      onDuplicate,
      duplicateFallback: () => () => extra,
      needsMove: () => false,
    });
    expect(warn).toHaveBeenCalled();
    expect(beforeRemove).toHaveBeenCalled();
    expect(onDuplicate).toHaveBeenCalled();
    expect(panel.querySelectorAll(CONST.SEL.TOGGLE_ALL)).toHaveLength(2);
  });

  it("adds a late layer to a missing role bucket and resolves folder identity variants", () => {
    const { ui } = folderFixture([]);
    const panel = attachedPanel(ui);
    const late = asDouble<LayerRecord>({
      id: "late",
      name: "Late",
      role: "overlay",
    });
    const frame = buildRowFrame(ui, late);
    const created = commitRowFrame(ui, frame, {
      createNode: r => {
        const el = document.createElement("div");
        el.setAttribute(CONST.DATA.ORDER_KEY, r.key);
        return el;
      },
      needsMove: () => false,
    });
    expect(created.length).toBeGreaterThan(0);
    expect(panel.querySelector(`[${CONST.DATA.LAYER_ID}="late"]`)).toBeNull();
    const missing = commitRowFrame(ui, buildRowFrame(ui), {
      needsMove: () => false,
      shouldCreate: () => false,
    });
    expect(missing.length).toBeGreaterThan(0);
  });
  it("covers defensive index and fallback branches of the keyed commit", () => {
    const { ui } = folderFixture([]);
    const panel = attachedPanel(ui);
    const mk = (key: string, attrs: Record<string, string>) => {
      const el = document.createElement("div");
      el.setAttribute(CONST.DATA.ORDER_KEY, key);
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
      panel.appendChild(el);
      return el;
    };
    mk("role:", { [CONST.DATA.ROLE]: "" });
    mk("group:ghost", {});
    mk("folder:overlay:ghost", { [CONST.DATA.FOLDER_KEY]: "" });
    mk("layer:ghost", { [CONST.DATA.LAYER_ID]: "" });
    const frame = [
      ...buildRowFrame(ui),
      asDouble<RowModel>({
        key: "group:absent",
        kind: ROW_KIND.GROUP,
        role: "overlay",
        layer: null,
        entry: undefined,
        depth: 0,
        parentKey: null,
        folded: false,
        hiddenByAncestor: false,
        ariaExpanded: null,
      }),
    ];
    const onDuplicate = vi.fn();
    commitRowFrame(ui, frame, {
      onDuplicate,
      needsMove: () => false,
      shouldCreate: () => false,
    });
    expect(onDuplicate).not.toHaveBeenCalled();
  });
  it("places a late layer into a role bucket with no mounted rows", () => {
    const { ui } = folderFixture([]);
    const realView = ui.c.orderView();
    const late = asDouble<LayerRecord>({
      id: "late",
      name: "Late",
      role: "overlay",
    });
    vi.spyOn(ui.c, "orderView").mockReturnValue(
      asDouble<OrderView>({ ...realView, entries: {} }),
    );
    const frame = buildRowFrame(ui, late);
    const created = commitRowFrame(ui, frame, {
      createNode: r => {
        const el = document.createElement("div");
        el.setAttribute(CONST.DATA.ORDER_KEY, r.key);
        return el;
      },
      needsMove: () => false,
    });
    expect(created.length).toBeGreaterThan(0);
    expect(frame.some(r => r.key === "layer:late")).toBe(true);
  });

  it("resolves mounted folder and group identities when reordering", () => {
    const { ui } = folderFixture(["a"]);
    const panel = attachedPanel(ui);
    const folder = panel.querySelector<HTMLElement>(`[${CONST.DATA.FOLDER_KEY}]`);
    expect(folder).not.toBeNull();
    const before = Array.from(panel.children);
    commitRowFrame(ui, [...buildRowFrame(ui)].reverse(), {
      needsMove: () => false,
    });
    expect(Array.from(panel.children).length).toBe(before.length);
    expect(panel.contains(folder!)).toBe(true);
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

describe("published frame read seams", () => {
  it("publishRowFrame is a no-op with no container", () => {
    const { ui } = folderFixture(["a"]);
    const noContainer = { uiContainer: null } as unknown as FixtureUI;
    const saved = ui.listPanel.rowFrame;
    publishRowFrame(noContainer);
    expect(ui.listPanel.rowFrame).toBe(saved);
  });

  it("frameRows and rowAt resolve nothing before the first frame", () => {
    const { ui } = folderFixture(["a"]);
    const saved = ui.listPanel.rowFrame;
    ui.listPanel.rowFrame = null;
    try {
      expect(frameRows(ui)).toEqual([]);
      expect(rowAt(ui, attachedPanel(ui).firstElementChild)).toBeNull();
      expect(rowAt(ui, null)).toBeNull();
      expect(rowNode(ui, "layer:a1")).toBeNull();
    } finally {
      ui.listPanel.rowFrame = saved;
    }
  });

  it("publishRowFrame indexes the direct-painted rebuild by order key", () => {
    const { ui } = folderFixture(["a"]);
    publishRowFrame(ui);
    const rows = frameRows(ui);
    const first = rows.find(row => row.layer !== undefined)!;
    const node = rowNode(ui, first.key);
    expect(node).not.toBeNull();
    expect(rowAt(ui, node)).toEqual(first);
  });

  it("rowAt returns null for a keyed element the committed frame does not know", () => {
    const { ui } = folderFixture(["a"]);
    publishRowFrame(ui);
    const stray = document.createElement("div");
    stray.setAttribute(CONST.DATA.ORDER_KEY, "layer:stray");
    expect(rowAt(ui, stray)).toBeNull();
  });
});
