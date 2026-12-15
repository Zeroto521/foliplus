// test/js/control/LayerControl/ui/reveal — reveal UI intent reaches the panel row.
import { initFixture, polygonLayer, seedControlFold } from "./fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureInteraction } from "#core/interaction/index.js";
import { HINT_DURATION } from "#core/overlay/index.js";
import * as CONST from "#control/LayerControl/const.js";
import { revealLayer } from "#control/LayerControl/ui/reveal.js";

const maps: any[] = [];
const fixture = (folded: boolean) => {
  if (folded) seedControlFold({ overlay: true }, { "folder:overlay:roads": true });
  const result = initFixture({
    data: [
      {
        id: "rd1",
        name: "Roads",
        role: "overlay",
        folder: "Roads",
        layer: polygonLayer(),
      },
    ],
    seedOrderTree: folded
      ? {
          blocks: { roads: { kind: "folder", key: "roads", name: "Roads" } },
          roles: {
            overlay: [
              {
                kind: "folder",
                key: "roads",
                children: [{ kind: "layer", id: "rd1" }],
              },
            ],
            base: [],
          },
        }
      : { blocks: {}, roles: { overlay: [{ kind: "layer", id: "rd1" }], base: [] } },
  });
  maps.push(result.map);
  return result;
};
const rowOf = (ui: { uiContainer: HTMLElement | null }, id: string) =>
  ui.uiContainer?.querySelector<HTMLElement>(
    `[${CONST.DATA.LAYER_ID}="${CSS.escape(id)}"]`,
  ) ?? null;

describe("reveal UI intent consumer", () => {
  beforeEach(() => {
    window.localStorage.clear();
    Element.prototype.scrollIntoView = vi.fn();
  });
  afterEach(() => {
    for (const map of maps.splice(0)) ensureInteraction(map).destroy();
    vi.useRealTimers();
  });

  it("expands the role and every ancestor folder before scrolling and highlighting", () => {
    const { ui, manager } = fixture(true);
    // Folded rows are absent from the public view path; the reveal consumer
    // must still find the ancestor through the persisted order document.
    expect(manager.getLayer("rd1")).not.toBeNull();
    expect(manager.orderDoc.nodes["layer:rd1"].parent).toBe("folder:overlay:roads");
    expect(ui.listPanel.foldedRoles.overlay).toBe(true);
    expect(ui.listPanel.foldedFolders["folder:overlay:roads"]).toBe(true);

    vi.useFakeTimers();
    expect(revealLayer(ui, "rd1")).toBe(true);
    const row = rowOf(ui, "rd1");
    expect(row).not.toBeNull();
    expect(row!.scrollIntoView).toHaveBeenCalledWith({
      block: "nearest",
      inline: "nearest",
    });
    expect(row!.classList.contains(CONST.CLASSES.FOCUSING)).toBe(true);
    expect(ui.listPanel.foldedRoles.overlay).toBe(false);
    expect(ui.listPanel.foldedFolders["folder:overlay:roads"]).toBe(false);
    vi.advanceTimersByTime(HINT_DURATION.SHORT);
    expect(row!.classList.contains(CONST.CLASSES.FOCUSING)).toBe(false);
  });

  it("clears the fold opinion by doc key after the folder was renamed", () => {
    // The display name no longer spells the key; keying the fold record on the
    // name would miss the stored opinion and leave the folder folded.
    seedControlFold({ overlay: true }, { "folder:overlay:roads": true });
    const result = initFixture({
      data: [
        {
          id: "rd1",
          name: "Roads",
          role: "overlay",
          folder: "Roads",
          layer: polygonLayer(),
        },
      ],
      seedOrderTree: {
        blocks: { roads: { kind: "folder", key: "roads", name: "Retired Roads" } },
        roles: {
          overlay: [
            {
              kind: "folder",
              key: "roads",
              children: [{ kind: "layer", id: "rd1" }],
            },
          ],
          base: [],
        },
      },
    });
    maps.push(result.map);
    const { ui } = result;
    expect(ui.listPanel.foldedFolders["folder:overlay:roads"]).toBe(true);
    vi.useFakeTimers();
    expect(revealLayer(ui, "rd1")).toBe(true);
    expect(ui.listPanel.foldedFolders["folder:overlay:roads"]).toBe(false);
    expect(ui.listPanel.foldedFolders["folder:overlay:retired roads"]).toBeUndefined();
  });

  it("drops persisted fold opinions that address no folder node", () => {
    seedControlFold(
      {},
      { "folder:overlay:roads": true, "folder:overlay:ghost": true, legacy: true },
    );
    const result = initFixture({
      data: [
        {
          id: "rd1",
          name: "Roads",
          role: "overlay",
          folder: "Roads",
          layer: polygonLayer(),
        },
      ],
      seedOrderTree: {
        blocks: { roads: { kind: "folder", key: "roads", name: "Roads" } },
        roles: {
          overlay: [
            {
              kind: "folder",
              key: "roads",
              children: [{ kind: "layer", id: "rd1" }],
            },
          ],
          base: [],
        },
      },
    });
    maps.push(result.map);
    expect(result.ui.listPanel.foldedFolders).toEqual({
      "folder:overlay:roads": true,
    });
  });

  it("reuses the existing highlight class and duration token, not a second CSS vocabulary", () => {
    const { ui } = fixture(false);
    vi.useFakeTimers();
    const timeout = vi.spyOn(ui.timers, "timeout");
    expect(revealLayer(ui, "rd1")).toBe(true);
    expect(timeout).toHaveBeenCalledWith(
      "reveal-highlight",
      expect.any(Function),
      HINT_DURATION.SHORT,
    );
    const row = rowOf(ui, "rd1")!;
    expect(row.classList.contains(CONST.CLASSES.FOCUSING)).toBe(true);
    expect(row.className).not.toContain("foliplus-is-revealed");
  });

  it("dispatch routes uiIntent reveal through the same consumer and still applies visibility", () => {
    const { manager } = fixture(true);
    vi.useFakeTimers();
    const before = manager.intentVisible("rd1");
    expect(
      manager.dispatch({
        kind: "visibility",
        id: "rd1",
        visible: !before,
        uiIntent: "reveal",
      }),
    ).toEqual({ ok: true });
    expect(manager.intentVisible("rd1")).toBe(!before);
    expect(
      rowOf({ uiContainer: (manager as any).uiContainer }, "rd1")!.classList.contains(
        CONST.CLASSES.FOCUSING,
      ),
    ).toBe(true);
    expect(window.localStorage.getItem("foliplus-layercontrol") ?? "").not.toContain(
      "uiIntent",
    );
  });

  it("public LayerAPI.reveal reveals the row without changing visibility", () => {
    const { ui, manager } = fixture(true);
    vi.useFakeTimers();
    const before = manager.intentVisible("rd1");
    expect(manager.reveal("rd1")).toBe(true);
    expect(manager.intentVisible("rd1")).toBe(before);
    expect(ui.listPanel.foldedRoles.overlay).toBe(false);
    expect(ui.listPanel.foldedFolders["folder:overlay:roads"]).toBe(false);
    const row = rowOf(ui, "rd1")!;
    expect(row.scrollIntoView).toHaveBeenCalledWith({
      block: "nearest",
      inline: "nearest",
    });
    expect(row.classList.contains(CONST.CLASSES.FOCUSING)).toBe(true);
    expect(window.localStorage.getItem("foliplus-layercontrol") ?? "").not.toContain(
      "uiIntent",
    );
  });

  it("public LayerAPI.reveal writes no visibility intent or provenance", () => {
    const { ui, manager } = fixture(false);
    vi.useFakeTimers();
    const intents = ui.intentStore.dumpIntents();
    const provenance = ui.intentStore.dumpProvenance();
    expect(manager.reveal("rd1")).toBe(true);
    // A reveal is a UI intent: it must not turn the author's default into a
    // user override, and it must not schedule a visibility write.
    expect(ui.intentStore.dumpIntents()).toEqual(intents);
    expect(ui.intentStore.dumpProvenance()).toEqual(provenance);
    expect(ui.intentStore.isIntentSet("rd1", "visible")).toBe(false);
  });

  it("public LayerAPI.reveal reports the reveal outcome, not a skipped write", () => {
    const { ui, manager } = fixture(false);
    // The id is registered and the panel is attached, but no row can be
    // shown: the answer must be false, not the true of a no-op visibility
    // write the reveal path never needed.
    ui.uiContainer!.innerHTML = "";
    expect(manager.reveal("rd1")).toBe(false);
  });

  it("dispatch keeps toggle semantics when a REVEAL command omits visible", () => {
    const { manager } = fixture(false);
    vi.useFakeTimers();
    const before = manager.intentVisible("rd1");
    expect(
      manager.dispatch({ kind: "visibility", id: "rd1", uiIntent: "reveal" }),
    ).toEqual({ ok: true });
    expect(manager.intentVisible("rd1")).toBe(!before);
  });

  it("public LayerAPI.reveal returns false when no panel is attached", () => {
    const { manager } = fixture(false);
    manager.ui = undefined as any;
    expect(manager.reveal("rd1")).toBe(false);
  });

  it("also unfolds an ancestor folder whose role differs from the layer's", () => {
    const { ui, manager } = fixture(true);
    const key = "folder:overlay:roads";
    const node = manager.orderDoc.nodes[key];
    expect(node).toBeDefined();
    manager.orderDoc.nodes[key] = { ...(node as object), role: "base" } as typeof node;
    ui.listPanel.foldedRoles.base = true;
    vi.useFakeTimers();
    expect(revealLayer(ui, "rd1")).toBe(true);
    expect(ui.listPanel.foldedRoles.base).toBe(false);
  });

  it("falls back to the layer role and folder key when the doc node omits them", () => {
    const { ui, manager } = fixture(true);
    const key = "folder:overlay:roads";
    manager.orderDoc.nodes[key] = {
      kind: "folder",
      parent: null,
      rank: "a0",
    } as (typeof manager.orderDoc.nodes)[string];
    ui.listPanel.foldedRoles.overlay = true;
    // The opinion is stored under the folder's doc key; the old double-prefixed
    // key (`folder:overlay:folder:overlay:roads`) was the identity bug itself.
    const foldKey = key;
    ui.listPanel.foldedFolders[foldKey] = true;
    expect(revealLayer(ui, "rd1")).toBe(true);
    expect(ui.listPanel.foldedRoles.overlay).toBe(false);
    expect(ui.listPanel.foldedFolders[foldKey]).toBe(false);
  });

  it("returns false when the unfolded row is still absent", () => {
    const { ui } = fixture(false);
    ui.uiContainer!.innerHTML = "";
    const timeout = vi.spyOn(ui.timers, "timeout");
    expect(revealLayer(ui, "rd1")).toBe(false);
    expect(timeout).not.toHaveBeenCalled();
  });

  it("stops the ancestor walk at a dangling parent instead of throwing", () => {
    const { ui, manager } = fixture(false);
    const leaf = manager.orderDoc.nodes["layer:rd1"];
    const saved = leaf.parent;
    leaf.parent = "folder:overlay:missing";
    try {
      // A corrupt in-memory doc can name a parent that is not in the tree: the
      // walk must stop at the missing node, not dereference it.
      expect(revealLayer(ui, "rd1")).toBe(true);
    } finally {
      leaf.parent = saved;
    }
  });

  it("an unknown id is rejected before any UI work", () => {
    const { ui } = fixture(false);
    const timeout = vi.spyOn(ui.timers, "timeout");
    expect(revealLayer(ui, "missing")).toBe(false);
    expect(timeout).not.toHaveBeenCalled();
  });
});
