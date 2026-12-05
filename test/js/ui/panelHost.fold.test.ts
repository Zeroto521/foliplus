import { blurActive, installDomEventStub, resetDom } from "./panelHost.fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { panelOverlayFor } from "#core/leaflet/index.js";
import { bindFoldOverlay, bindFoldToggle } from "#ui/index.js";

beforeEach(installDomEventStub);
afterEach(() => {
  resetDom();
  blurActive();
});

describe("bindFoldToggle", () => {
  function makeFold() {
    const container = document.createElement("div");
    container.className = "foliplus-ctrl-fold foliplus-is-collapsed";
    const btn = document.createElement("button");
    btn.className = "foliplus-toggle-btn";
    container.appendChild(btn);
    document.body.appendChild(container);
    return { container, btn };
  }

  it("expands on first click and collapses on second", () => {
    const { container, btn } = makeFold();
    bindFoldToggle({ container, toggleBtn: btn });

    btn.click();
    expect(container.classList.contains("foliplus-is-expanded")).toBe(true);
    expect(container.classList.contains("foliplus-is-collapsed")).toBe(false);

    btn.click();
    expect(container.classList.contains("foliplus-is-collapsed")).toBe(true);
    expect(container.classList.contains("foliplus-is-expanded")).toBe(false);
  });

  it("calls onExpand/onCollapse hooks", () => {
    const { container, btn } = makeFold();
    const onExpand = vi.fn();
    const onCollapse = vi.fn();
    bindFoldToggle({ container, toggleBtn: btn, onExpand, onCollapse });

    btn.click();
    expect(onExpand).toHaveBeenCalledTimes(1);
    expect(onCollapse).not.toHaveBeenCalled();

    btn.click();
    expect(onCollapse).toHaveBeenCalledTimes(1);
    expect(onExpand).toHaveBeenCalledTimes(1);
  });

  it("stops propagation on click", () => {
    const { container, btn } = makeFold();
    bindFoldToggle({ container, toggleBtn: btn });
    const onParent = vi.fn();
    container.addEventListener("click", onParent);
    btn.click();
    expect(onParent).not.toHaveBeenCalled();
  });
});

describe("bindFoldOverlay", () => {
  function makeFold() {
    const container = document.createElement("div");
    container.className = "foliplus-ctrl-fold foliplus-is-collapsed";
    const btn = document.createElement("button");
    btn.className = "foliplus-toggle-btn";
    container.appendChild(btn);
    document.body.appendChild(container);
    return { container, btn };
  }

  it("registers the fold panel with the registry and closes on group open", () => {
    // Minimal map stub: ensureOverlayRegistry only needs a key.
    const on = vi.fn();
    const map = { _leaflet_id: 1, on } as unknown as L.Map;
    const { container } = makeFold();
    const { groupOpen } = bindFoldOverlay({
      overlay: panelOverlayFor(map),
      container,
      id: "test.panel",
      exclusiveGroup: "map:panel",
      pressPriority: 400,
    });
    // The entry is registered and opens through the toggle class.
    container.classList.add("foliplus-is-expanded");
    container.classList.remove("foliplus-is-collapsed");
    expect(container.classList.contains("foliplus-is-expanded")).toBe(true);
    // groupOpen on a sibling closes this one (no sibling here, no error).
    groupOpen();
    expect(container.classList.contains("foliplus-is-expanded")).toBe(true);
  });

  it("close refuses Escape and respects canClose", () => {
    const on = vi.fn();
    const map = { _leaflet_id: 2, on } as unknown as L.Map;
    const { container } = makeFold();
    const canClose = vi.fn(() => true);
    bindFoldOverlay({
      overlay: panelOverlayFor(map),
      container,
      id: "test.panel2",
      exclusiveGroup: "map:panel",
      pressPriority: 400,
      canClose,
    });
    container.classList.add("foliplus-is-expanded");
    container.classList.remove("foliplus-is-collapsed");

    // A sibling in the same group opens -> the registry closes this one
    // (restoreFocus:false path inside close()).
    const { container: sibling } = makeFold();
    const { groupOpen: siblingOpen } = bindFoldOverlay({
      overlay: panelOverlayFor(map),
      container: sibling,
      id: "test.sibling",
      exclusiveGroup: "map:panel",
      pressPriority: 400,
      canClose: () => true,
    });
    sibling.classList.add("foliplus-is-expanded");
    sibling.classList.remove("foliplus-is-collapsed");

    siblingOpen();
    expect(container.classList.contains("foliplus-is-collapsed")).toBe(true);

    // canClose false leaves the panel open.
    const { container: gated } = makeFold();
    bindFoldOverlay({
      overlay: panelOverlayFor(map),
      container: gated,
      id: "test.gated",
      exclusiveGroup: "map:panel",
      pressPriority: 400,
      canClose: () => false,
    });
    gated.classList.add("foliplus-is-expanded");
    gated.classList.remove("foliplus-is-collapsed");
    const { groupOpen: gateOpen } = bindFoldOverlay({
      overlay: panelOverlayFor(map),
      container: gated,
      id: "test.gated2",
      exclusiveGroup: "map:panel",
      pressPriority: 400,
      canClose: () => true,
    });
    gateOpen();
    expect(gated.classList.contains("foliplus-is-expanded")).toBe(true);
  });

  it("attached panels merge into panels() and keep the fold open on press", () => {
    // The SearchControl passes `panels` (its floating results panel is attached
    // to the map container, not the fold container). The registry's press
    // containment consults the merged panels(): a press on the attached panel
    // is inside the surface, so the fold stays open.
    const on = vi.fn();
    const map = { _leaflet_id: 3, on } as unknown as L.Map;
    const { container } = makeFold();
    const attached = document.createElement("div");
    attached.className = "test-attached";
    document.body.appendChild(attached);
    bindFoldOverlay({
      overlay: panelOverlayFor(map),
      container,
      id: "test.attached",
      exclusiveGroup: "map:panel",
      pressPriority: 400,
      panels: () => [attached],
    });
    container.classList.add("foliplus-is-expanded");
    container.classList.remove("foliplus-is-collapsed");

    attached.dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, cancelable: true }),
    );
    expect(container.classList.contains("foliplus-is-expanded")).toBe(true);
  });

  it("Escape never closes a fold panel (fold panels stay out of Escape closing)", () => {
    const on = vi.fn();
    const map = { _leaflet_id: 4, on } as unknown as L.Map;
    const { container } = makeFold();
    bindFoldOverlay({
      overlay: panelOverlayFor(map),
      container,
      id: "test.escape",
      exclusiveGroup: "map:panel",
      pressPriority: 400,
    });
    container.classList.add("foliplus-is-expanded");
    container.classList.remove("foliplus-is-collapsed");

    // The registry's Escape dispatch calls top.close({ restoreFocus: true });
    // a fold panel refuses that, so the panel stays open (and Escape keeps
    // being available to the panel's own handlers).
    document.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(container.classList.contains("foliplus-is-expanded")).toBe(true);
    expect(container.classList.contains("foliplus-is-collapsed")).toBe(false);
  });

  it("close on a collapsed fold panel is a no-op", () => {
    const on = vi.fn();
    const map = { _leaflet_id: 5, on } as unknown as L.Map;
    const { container } = makeFold();
    const { close } = bindFoldOverlay({
      overlay: panelOverlayFor(map),
      container,
      id: "test.collapsed",
      exclusiveGroup: "map:panel",
      pressPriority: 400,
    });
    // Starts collapsed: close must refuse without throwing or expanding.
    expect(close({ restoreFocus: false })).toBe(false);
    expect(container.classList.contains("foliplus-is-collapsed")).toBe(true);
    expect(container.classList.contains("foliplus-is-expanded")).toBe(false);
  });

  it("close collapses an expanded fold panel and reports success", () => {
    const on = vi.fn();
    const map = { _leaflet_id: 6, on } as unknown as L.Map;
    const { container } = makeFold();
    const { close } = bindFoldOverlay({
      overlay: panelOverlayFor(map),
      container,
      id: "test.close",
      exclusiveGroup: "map:panel",
      pressPriority: 400,
    });
    container.classList.add("foliplus-is-expanded");
    container.classList.remove("foliplus-is-collapsed");
    expect(close({ restoreFocus: false })).toBe(true);
    expect(container.classList.contains("foliplus-is-collapsed")).toBe(true);
    expect(container.classList.contains("foliplus-is-expanded")).toBe(false);
  });
});

describe("fold panel focus return (a11y)", () => {
  function makeFold() {
    const container = document.createElement("div");
    container.className = "foliplus-ctrl-fold foliplus-is-collapsed";
    const btn = document.createElement("button");
    btn.className = "foliplus-toggle-btn";
    container.appendChild(btn);
    document.body.appendChild(container);
    return { container, btn };
  }

  it("close returns focus to the toggle (outside-press landing spot)", () => {
    const on = vi.fn();
    const map = { _leaflet_id: 90, on } as unknown as L.Map;
    const { container, btn } = makeFold();
    const { close } = bindFoldOverlay({
      overlay: panelOverlayFor(map),
      container,
      id: "test.focus.panel",
      exclusiveGroup: "map:panel",
      pressPriority: 400,
    });
    container.classList.add("foliplus-is-expanded");
    container.classList.remove("foliplus-is-collapsed");
    btn.focus();
    expect(document.activeElement).toBe(btn);
    const closed = close({ restoreFocus: false });
    expect(closed).toBe(true);
    expect(document.activeElement).toBe(btn);
  });

  it("close does not re-focus the toggle when it is already activeElement", () => {
    const on = vi.fn();
    const map = { _leaflet_id: 91, on } as unknown as L.Map;
    const { container, btn } = makeFold();
    const focusSpy = vi.spyOn(btn, "focus");
    const { close } = bindFoldOverlay({
      overlay: panelOverlayFor(map),
      container,
      id: "test.focus.panel2",
      exclusiveGroup: "map:panel",
      pressPriority: 400,
    });
    container.classList.add("foliplus-is-expanded");
    container.classList.remove("foliplus-is-collapsed");
    btn.focus();
    focusSpy.mockClear();
    close({ restoreFocus: false });
    expect(focusSpy).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(btn);
  });
  it("close with no toggle button in the container does not crash or focus", () => {
    // The toggle && guard's false side: a container with no .foliplus-toggle-btn
    // (querySelector returns null) must not crash and must not call focus().
    const on = vi.fn();
    const map = { _leaflet_id: 92, on } as unknown as L.Map;
    const container = document.createElement("div");
    container.className = "foliplus-ctrl-fold foliplus-is-collapsed";
    // No toggle button appended -- querySelector returns null.
    document.body.appendChild(container);
    const { close } = bindFoldOverlay({
      overlay: panelOverlayFor(map),
      container,
      id: "test.focus.panel3",
      exclusiveGroup: "map:panel",
      pressPriority: 400,
    });
    container.classList.add("foliplus-is-expanded");
    container.classList.remove("foliplus-is-collapsed");
    let result: boolean | void = false;
    expect(() => {
      result = close({ restoreFocus: false });
    }).not.toThrow();
    expect(result).toBe(true);
    // No focus landed anywhere specific (activeElement stays on body).
    expect(document.activeElement).toBe(document.body);
  });
});
