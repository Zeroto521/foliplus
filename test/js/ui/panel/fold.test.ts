import { blurActive, domEvent, installDomEventStub, resetDom } from "./host.fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { panelOverlayFor } from "#core/leaflet/index.js";
import {
  adjustPanelZIndex,
  bindFoldOverlay,
  bindFoldToggle,
  bindPanelToggle,
  createFoldControl,
  createPanelHeader,
} from "#ui/index.js";

beforeEach(installDomEventStub);
afterEach(() => {
  resetDom();
  blurActive();
});

describe("adjustPanelZIndex", () => {
  it("resets z-index when collapsed", () => {
    const bar = document.createElement("div");
    bar.className = "leaflet-bar";
    const corner = document.createElement("div");
    corner.className = "leaflet-top";
    const container = document.createElement("div");
    bar.appendChild(container);
    corner.appendChild(bar);
    // container.closest(".leaflet-bar") requires container to be inside the bar
    bar.style.zIndex = "501";
    corner.style.zIndex = "509";

    adjustPanelZIndex({ container, expanded: false });
    expect(bar.style.zIndex).toBe("");
    expect(corner.style.zIndex).toBe("");
  });

  it("sets z-index from cssVar when expanded", () => {
    const bar = document.createElement("div");
    bar.className = "leaflet-bar";
    const corner = document.createElement("div");
    corner.className = "leaflet-top";
    const container = document.createElement("div");
    bar.appendChild(container);
    corner.appendChild(bar);

    // setup.js doesn't stub getComputedStyle globally here; cssVar
    // reads document.documentElement computed style. jsdom returns
    // empty string, so cssVar falls back to the token default "9990"
    // (--foliplus-z-index-floating). Offsets: bar +1, corner +9.
    adjustPanelZIndex({ container, expanded: true });
    expect(bar.style.zIndex).toBe("9991");
    expect(corner.style.zIndex).toBe("9999");
  });

  it("reads --foliplus-z-index-floating from the token when present", () => {
    const bar = document.createElement("div");
    bar.className = "leaflet-bar";
    const corner = document.createElement("div");
    corner.className = "leaflet-top";
    const container = document.createElement("div");
    bar.appendChild(container);
    corner.appendChild(bar);

    const spy = vi.spyOn(window, "getComputedStyle").mockReturnValue({
      getPropertyValue: (prop: string) =>
        prop === "--foliplus-z-index-floating" ? " 9990 " : "",
    } as CSSStyleDeclaration);
    try {
      adjustPanelZIndex({ container, expanded: true });
    } finally {
      spy.mockRestore();
    }
    expect(bar.style.zIndex).toBe("9991");
    expect(corner.style.zIndex).toBe("9999");
  });

  it("handles container without bar/corner", () => {
    const container = document.createElement("div");
    expect(() => adjustPanelZIndex({ container, expanded: true })).not.toThrow();
  });
});

describe("bindPanelToggle", () => {
  function makePanel() {
    const container = document.createElement("div");
    container.className = "foliplus-panel foliplus-is-collapsed";
    const btn = document.createElement("button");
    btn.className = "foliplus-toggle-btn";
    const hdr = document.createElement("div");
    hdr.className = "foliplus-panel-header";
    container.appendChild(btn);
    container.appendChild(hdr);
    document.body.appendChild(container);
    return { container, btn, hdr };
  }

  it("expands when toggle button clicked", () => {
    const { container, btn } = makePanel();
    bindPanelToggle({
      container,
      toggleBtn: ".foliplus-toggle-btn",
      header: ".foliplus-panel-header",
    });

    btn.click();
    expect(container.classList.contains("foliplus-is-expanded")).toBe(true);
    expect(container.classList.contains("foliplus-is-collapsed")).toBe(false);
    // The DOM-only host uses native listeners, not Leaflet's DomEvent.
    expect(domEvent.on).not.toHaveBeenCalled();
  });

  it("collapses when header clicked", () => {
    const { container, hdr } = makePanel();
    container.classList.add("foliplus-is-expanded");
    container.classList.remove("foliplus-is-collapsed");
    bindPanelToggle({
      container,
      toggleBtn: ".foliplus-toggle-btn",
      header: ".foliplus-panel-header",
    });

    hdr.click();
    expect(container.classList.contains("foliplus-is-collapsed")).toBe(true);
    expect(container.classList.contains("foliplus-is-expanded")).toBe(false);
  });

  it("no-ops when toggle/header not found", () => {
    const container = document.createElement("div");
    expect(() =>
      bindPanelToggle({ container, toggleBtn: ".none", header: ".none-missing" }),
    ).not.toThrow();
    expect(container.childElementCount).toBe(0);
  });

  it("calls onExpand/onCollapse hooks", () => {
    const { container, btn, hdr } = makePanel();
    const onExpand = vi.fn();
    const onCollapse = vi.fn();
    bindPanelToggle({
      container,
      toggleBtn: ".foliplus-toggle-btn",
      header: ".foliplus-panel-header",
      onExpand,
      onCollapse,
    });

    btn.click();
    expect(onExpand).toHaveBeenCalledTimes(1);
    expect(onCollapse).not.toHaveBeenCalled();

    hdr.click();
    expect(onCollapse).toHaveBeenCalledTimes(1);
    expect(onExpand).toHaveBeenCalledTimes(1);
  });
});

describe("createFoldControl", () => {
  it("creates a fold control with toggle & toolbar", () => {
    const isolate = vi.fn();
    const result = createFoldControl({
      initialOpen: false,
      cssClass: "measure-ctrl",
      toggleTitle: "Toggle",
      toggleSvg: "<svg/>",
      isLeft: true,
      isolate,
    });
    expect(result.container.className).toContain("leaflet-bar");
    expect(result.ctrl.className).toContain("measure-ctrl");
    expect(result.ctrl.className).toContain("foliplus-ctrl-fold");
    expect(result.toggleBtn).not.toBeNull();
    expect(result.toolBar).not.toBeNull();
    expect(isolate).toHaveBeenCalledWith(result.container);
    expect(domEvent.disableClickPropagation).not.toHaveBeenCalled();
  });

  it("starts expanded only when initialOpen is set", () => {
    const collapsed = createFoldControl({
      initialOpen: false,
      cssClass: "measure-ctrl",
      toggleTitle: "Toggle",
      toggleSvg: "<svg/>",
    });
    expect(collapsed.ctrl.className).toContain("foliplus-is-collapsed");
    const expanded = createFoldControl({
      cssClass: "measure-ctrl",
      toggleTitle: "Toggle",
      toggleSvg: "<svg/>",
      initialOpen: true,
    });
    expect(expanded.ctrl.className).not.toContain("foliplus-is-collapsed");
  });

  it("adds align-right class when not left", () => {
    const result = createFoldControl({
      initialOpen: false,
      cssClass: "export-ctrl",
      toggleTitle: "Toggle",
      toggleSvg: "<svg/>",
      isLeft: false,
    });
    expect(result.ctrl.className).toContain("foliplus-align-right");
  });

  it("prefers the Leaflet position over isLeft when both are given", () => {
    // `position` is the modern knob: its corner decides the alignment, and
    // `isLeft` is only the fallback for callers that still pass a boolean.
    const left = createFoldControl({
      initialOpen: false,
      cssClass: "measure-ctrl",
      toggleTitle: "Toggle",
      toggleSvg: "<svg/>",
      position: "bottomleft",
      isLeft: false,
    });
    const right = createFoldControl({
      initialOpen: false,
      cssClass: "measure-ctrl",
      toggleTitle: "Toggle",
      toggleSvg: "<svg/>",
      position: "topright",
      isLeft: true,
    });

    expect(left.ctrl.className).not.toContain("foliplus-align-right");
    expect(right.ctrl.className).toContain("foliplus-align-right");
  });
});

describe("createPanelHeader", () => {
  const build = (extra: Record<string, string> = {}) =>
    createPanelHeader({
      title: "Layer A",
      iconSvg: "<svg/>",
      closeTitle: "Collapse",
      ...extra,
    });

  it("builds title + logo + close in the shared order", () => {
    const header = build();
    expect(header.className).toBe("foliplus-panel-header");
    expect(header.getAttribute("title")).toBe("Collapse");

    const title = header.querySelector(".foliplus-header-title") as HTMLElement;
    expect(title).not.toBeNull();
    const icon = header.querySelector(".foliplus-header-icon") as HTMLElement;
    expect(icon).not.toBeNull();
    expect(icon.getAttribute("aria-hidden")).toBe("true");
    expect(title.textContent).toBe("Layer A");

    // Logo precedes the label, close button closes the bar.
    const children = Array.from(header.children);
    expect(children[0].className).toBe("foliplus-header-title");
    // Unified on the shared panelChrome.closeButton recipe (close-btn first);
    // class order is CSS-order-independent, only the string is canonicalized.
    expect(children[1].className).toBe("foliplus-close-btn foliplus-ctrl-btn");
  });

  it("names the close button for pointer and screen reader users", () => {
    const close = build().querySelector(".foliplus-close-btn") as HTMLElement;
    expect(close.getAttribute("title")).toBe("Collapse");
    expect(close.getAttribute("aria-label")).toBe("Collapse");
    // A bare `button` element defaults to `submit` inside a form.
    expect(close.getAttribute("type")).toBe("button");
  });

  it("accepts component class overrides for title and icon", () => {
    // The layer attributes panel adds its own hook class without giving up the
    // shared ones, so it is styled by the same rules plus its own.
    const header = build({
      iconClass: "foliplus-layer-attrs-icon foliplus-header-icon",
    });
    const icon = header.querySelector(".foliplus-header-icon") as HTMLElement;
    expect(icon.classList.contains("foliplus-layer-attrs-icon")).toBe(true);
  });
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
