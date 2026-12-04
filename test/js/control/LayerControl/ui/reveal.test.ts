// test/js/control/LayerControl/ui/reveal — reveal UI intent reaches the panel row.
import { initFixture, polygonLayer } from "./fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureInteraction } from "#core/interaction/index.js";
import { HINT_DURATION } from "#core/overlay/index.js";
import * as CONST from "#control/LayerControl/const.js";
import { revealLayer } from "#control/LayerControl/ui/reveal.js";

const maps: any[] = [];
const fixture = (folded: boolean) => {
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
    seed: folded
      ? {
          foldedRoles: { overlay: true },
          foldedFolders: { "overlay::roads": true },
        }
      : undefined,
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
    expect(ui.listPanel.foldedFolders["overlay::roads"]).toBe(true);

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
    expect(ui.listPanel.foldedFolders["overlay::roads"]).toBe(false);
    vi.advanceTimersByTime(HINT_DURATION.SHORT);
    expect(row!.classList.contains(CONST.CLASSES.FOCUSING)).toBe(false);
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
    ).toBe(true);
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
    expect(ui.listPanel.foldedFolders["overlay::roads"]).toBe(false);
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
    const foldKey = `overlay::${key}`;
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

  it("an unknown id is rejected before any UI work", () => {
    const { ui } = fixture(false);
    const timeout = vi.spyOn(ui.timers, "timeout");
    expect(revealLayer(ui, "missing")).toBe(false);
    expect(timeout).not.toHaveBeenCalled();
  });
});
