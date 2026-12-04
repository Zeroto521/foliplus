import { repoPath } from "#test/path.js";
import { domEvent, installDomEventStub, resetDom } from "./panelHost.fixture.js";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { panelOverlayFor } from "#core/leaflet/index.js";
import {
  adjustPanelZIndex,
  bindFoldOverlay,
  bindPanelToggle,
  createFoldControl,
  createPanelControl,
  createPanelHeader,
  createRowPanel,
} from "#ui/index.js";

beforeEach(installDomEventStub);
afterEach(resetDom);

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

  it("adds align-right class when not left", () => {
    const result = createFoldControl({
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
      cssClass: "measure-ctrl",
      toggleTitle: "Toggle",
      toggleSvg: "<svg/>",
      position: "bottomleft",
      isLeft: false,
    });
    const right = createFoldControl({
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

describe("createPanelControl", () => {
  it("creates panel with toggle, header, content", () => {
    const isolate = vi.fn();
    const result = createPanelControl({
      cssClass: "heatmap-ctrl",
      toggleTitle: "Toggle",
      toggleSvg: "<svg/>",
      panelTitle: "Panel",
      closeTitle: "Close",
      isolate,
    });
    expect(isolate).toHaveBeenCalledWith(result.container);
    expect(result.ctrl.className).toContain("foliplus-panel");
    expect(result.ctrl.className).toContain("heatmap-ctrl");
    expect(result.toggleBtn).not.toBeNull();
    expect(result.panelContent).not.toBeNull();
  });

  it("marks the header as a labeled dialog for screen readers", () => {
    const result = createPanelControl({
      cssClass: "heatmap-ctrl",
      toggleTitle: "Toggle",
      toggleSvg: "<svg/>",
      panelTitle: "Panel",
      closeTitle: "Close",
    });
    const header = result.ctrl.querySelector(".foliplus-panel-header") as HTMLElement;
    expect(header).not.toBeNull();
    expect(header.getAttribute("role")).toBe("dialog");
    expect(header.getAttribute("aria-label")).toBe("Panel");
    // The toggle button is the only reachable control in the collapsed state,
    // so its accessible name must not depend on inner SVG text.
    expect(result.toggleBtn!.getAttribute("aria-label")).toBe("Toggle");
  });

  it("applies ctrlId when given, otherwise derives one from cssClass", () => {
    const withId = createPanelControl({
      cssClass: "heatmap-ctrl",
      toggleTitle: "Toggle",
      toggleSvg: "<svg/>",
      panelTitle: "Panel",
      closeTitle: "Close",
      ctrlId: "LayerControl_ctrl",
    });
    expect(withId.ctrl.id).toBe("LayerControl_ctrl");

    // Every panel carries a stable id so tests and the fold-state store can
    // key on it without the caller having to spell one out.
    const without = createPanelControl({
      cssClass: "heatmap-ctrl",
      toggleTitle: "Toggle",
      toggleSvg: "<svg/>",
      panelTitle: "Panel",
      closeTitle: "Close",
    });
    expect(without.ctrl.id).toBe("heatmap-ctrl_ctrl");
  });

  it("labels the close button for both tooltip and screen readers", () => {
    const result = createPanelControl({
      cssClass: "heatmap-ctrl",
      toggleTitle: "Toggle",
      toggleSvg: "<svg/>",
      panelTitle: "Panel",
      closeTitle: "Close",
    });
    const close = result.ctrl.querySelector(".foliplus-close-btn") as HTMLElement;
    expect(close).not.toBeNull();
    expect(close.getAttribute("title")).toBe("Close");
    // The glyph is the button's only content, so it needs its own name.
    expect(close.getAttribute("aria-label")).toBe("Close");
  });

  it("destroy unbinds the outside-collapse listeners", () => {
    const result = createPanelControl({
      cssClass: "heatmap-ctrl",
      toggleTitle: "Toggle",
      toggleSvg: "<svg/>",
      panelTitle: "Panel",
      closeTitle: "Close",
    });
    document.body.appendChild(result.container);
    result.toggleBtn!.click();
    expect(result.ctrl.classList.contains("foliplus-is-expanded")).toBe(true);

    result.destroy();

    const outside = document.createElement("div");
    document.body.appendChild(outside);
    outside.click();
    expect(result.ctrl.classList.contains("foliplus-is-expanded")).toBe(true);
  });

  it("collapses on an outside press by default", () => {
    const result = createPanelControl({
      cssClass: "heatmap-ctrl",
      toggleTitle: "Toggle",
      toggleSvg: "<svg/>",
      panelTitle: "Panel",
      closeTitle: "Close",
    });
    document.body.appendChild(result.container);
    result.toggleBtn!.click();
    expect(result.ctrl.classList.contains("foliplus-is-expanded")).toBe(true);

    const outside = document.createElement("div");
    document.body.appendChild(outside);
    outside.click();
    expect(result.ctrl.classList.contains("foliplus-is-collapsed")).toBe(true);
  });

  it("skipOutsideCollapse replaces the outside listener with a no-op", () => {
    // HeatmapControl registers its panel on the overlay registry itself, so
    // createPanelControl must not also install a document outside listener
    // (the returned destroy becomes the no-op arm).
    const result = createPanelControl({
      cssClass: "heatmap-ctrl",
      toggleTitle: "Toggle",
      toggleSvg: "<svg/>",
      panelTitle: "Panel",
      closeTitle: "Close",
      skipOutsideCollapse: true,
    });
    document.body.appendChild(result.container);
    result.toggleBtn!.click();
    expect(result.ctrl.classList.contains("foliplus-is-expanded")).toBe(true);

    const outside = document.createElement("div");
    document.body.appendChild(outside);
    outside.click();
    expect(result.ctrl.classList.contains("foliplus-is-expanded")).toBe(true);

    // Invoking the returned destroy is the no-op arm: it must not throw and
    // must not install/unbind any outside listener (the caller owns the
    // registry entry instead).
    expect(() => result.destroy()).not.toThrow();
  });

  it("stays open on an outside press when collapseOnOutside is false", () => {
    const result = createPanelControl({
      cssClass: "layer-ctrl",
      toggleTitle: "Toggle",
      toggleSvg: "<svg/>",
      panelTitle: "Panel",
      closeTitle: "Close",
      collapseOnOutside: false,
    });
    document.body.appendChild(result.container);
    result.toggleBtn!.click();
    expect(result.ctrl.classList.contains("foliplus-is-expanded")).toBe(true);

    const outside = document.createElement("div");
    document.body.appendChild(outside);
    outside.click();
    expect(result.ctrl.classList.contains("foliplus-is-expanded")).toBe(true);
  });

  it("toggle button expands the panel", () => {
    const result = createPanelControl({
      cssClass: "heatmap-ctrl",
      toggleTitle: "Toggle",
      toggleSvg: "<svg/>",
      panelTitle: "Panel",
      closeTitle: "Close",
    });
    result.toggleBtn!.click();
    expect(result.ctrl.classList.contains("foliplus-is-expanded")).toBe(true);
  });

  it("restores an expanded initialOpen without firing onExpand", () => {
    // A restored open intent is not a new intent: a caller that persists the
    // callbacks must not schedule a write just because the panel mounted open.
    const onExpand = vi.fn();
    const result = createPanelControl({
      cssClass: "layer-ctrl",
      toggleTitle: "Toggle",
      toggleSvg: "<svg/>",
      panelTitle: "Panel",
      closeTitle: "Close",
      collapseOnOutside: false,
      initialOpen: true,
      onExpand,
    });
    expect(result.ctrl.classList.contains("foliplus-is-expanded")).toBe(true);
    expect(result.ctrl.classList.contains("foliplus-is-collapsed")).toBe(false);
    expect(onExpand).not.toHaveBeenCalled();
  });

  it("fires the open/close callbacks only on an actual state change", () => {
    // The callbacks feed intent persistence: a click that leaves the panel in
    // the state it already had is not an intent change and must not schedule
    // a record write.
    const onExpand = vi.fn();
    const onCollapse = vi.fn();
    const result = createPanelControl({
      cssClass: "layer-ctrl",
      toggleTitle: "Toggle",
      toggleSvg: "<svg/>",
      panelTitle: "Panel",
      closeTitle: "Close",
      collapseOnOutside: false,
      onExpand,
      onCollapse,
    });
    document.body.appendChild(result.container);
    const header = result.ctrl.querySelector(".foliplus-panel-header") as HTMLElement;

    result.toggleBtn!.click();
    expect(onExpand).toHaveBeenCalledTimes(1);
    result.toggleBtn!.click();
    expect(onExpand).toHaveBeenCalledTimes(1);

    header.click();
    expect(onCollapse).toHaveBeenCalledTimes(1);
    header.click();
    expect(onCollapse).toHaveBeenCalledTimes(1);
  });

  it("notifies onCollapse when an outside press collapses the panel", () => {
    // The close paths that do not come from the toggle must notify too: a
    // persistence caller would otherwise keep the stale open intent.
    const onExpand = vi.fn();
    const onCollapse = vi.fn();
    const result = createPanelControl({
      cssClass: "layer-ctrl",
      toggleTitle: "Toggle",
      toggleSvg: "<svg/>",
      panelTitle: "Panel",
      closeTitle: "Close",
      initialOpen: true,
      onExpand,
      onCollapse,
    });
    document.body.appendChild(result.container);
    expect(onCollapse).not.toHaveBeenCalled();

    const outside = document.createElement("div");
    document.body.appendChild(outside);
    outside.click();

    expect(result.ctrl.classList.contains("foliplus-is-collapsed")).toBe(true);
    expect(onCollapse).toHaveBeenCalledTimes(1);
    expect(onExpand).not.toHaveBeenCalled();
  });

  it("notifies onCollapse when the overlay registry closes the panel", () => {
    const onCollapse = vi.fn();
    const result = createPanelControl({
      cssClass: "layer-ctrl",
      toggleTitle: "Toggle",
      toggleSvg: "<svg/>",
      panelTitle: "Panel",
      closeTitle: "Close",
      collapseOnOutside: false,
      initialOpen: true,
      onCollapse,
    });
    document.body.appendChild(result.container);
    const on = vi.fn();
    const map = { _leaflet_id: 91, on } as unknown as L.Map;
    const { close } = bindFoldOverlay({
      overlay: panelOverlayFor(map),
      container: result.ctrl,
      id: "host.test.panel",
      exclusiveGroup: "map:panel",
      pressPriority: 400,
    });

    expect(close({ restoreFocus: false })).toBe(true);
    expect(result.ctrl.classList.contains("foliplus-is-collapsed")).toBe(true);
    expect(onCollapse).toHaveBeenCalledTimes(1);
  });

  it("re-prices a restored panel's corner z once the control is attached", async () => {
    // The restore runs while the container is still detached (Leaflet appends
    // it after onAdd), so the corner is only reachable once the task settles.
    const result = createPanelControl({
      cssClass: "layer-ctrl",
      toggleTitle: "Toggle",
      toggleSvg: "<svg/>",
      panelTitle: "Panel",
      closeTitle: "Close",
      collapseOnOutside: false,
      initialOpen: true,
    });
    const corner = document.createElement("div");
    corner.className = "leaflet-top";
    document.body.appendChild(corner);
    corner.appendChild(result.container);

    await Promise.resolve();

    // Same offsets adjustPanelZIndex owns: bar +1, corner +9 over the token
    // default (9990) jsdom cannot resolve.
    expect(result.container.style.zIndex).toBe("9991");
    expect(corner.style.zIndex).toBe("9999");
  });
});

describe("createRowPanel", () => {
  const opts = {
    cssClass: "foliplus-layer-style-panel",
    title: "Style",
    iconSvg: "<svg></svg>",
    closeTitle: "Collapse",
    iconClass: "foliplus-layer-style-icon foliplus-header-icon",
  };

  it("builds the shared row-panel shell with a dialog role", () => {
    const { panel, header, content } = createRowPanel(opts);

    expect(panel.classList.contains("foliplus-panel")).toBe(true);
    expect(panel.classList.contains("foliplus-row-panel")).toBe(true);
    expect(panel.classList.contains(opts.cssClass)).toBe(true);
    expect(panel.getAttribute("role")).toBe("dialog");
    expect(panel.contains(header)).toBe(true);
    expect(panel.contains(content)).toBe(true);
    expect(content.classList.contains("foliplus-panel-content")).toBe(true);
  });

  it("names the dialog after the header title by default", () => {
    // Most row panels are named by the same string they show; the attributes
    // panel overrides it because its header shows the layer, not the surface.
    expect(createRowPanel(opts).panel.getAttribute("aria-label")).toBe("Style");
  });

  it("takes an explicit accessible name when the two differ", () => {
    const { panel } = createRowPanel({ ...opts, ariaLabel: "Layer attributes" });

    expect(panel.getAttribute("aria-label")).toBe("Layer attributes");
    expect(panel.querySelector(".foliplus-header-title")?.textContent).toContain(
      "Style",
    );
  });

  it("sizes the icon through the caller's class", () => {
    const { header } = createRowPanel(opts);

    const icon = header.querySelector(".foliplus-header-icon");
    expect(icon?.className).toContain("foliplus-layer-style-icon");
    expect(header.querySelector(".foliplus-close-btn")).not.toBeNull();
  });
});

// Structural guard for ui/panelHost: a .foliplus-panel-content element
// may only be created inside the two panel factories (createRowPanel /
// createPanelControl in ui/panelHost.ts), and each factory must call
// bindFloatingGestures. A third ad-hoc creation point (or a factory that
// forgets the bind) fails here. This is a factory-location guard, not a
// call-site enum: every resident panel body is made by these two factories,
// so a new control that uses the factory gets the containment automatically.
//
// Red-proof (recorded, both directions):
//  - Removing bindFloatingGestures(content) from createRowPanel made the
//    factory-bind assertion fail with "factory createRowPanel missing
//    bindFloatingGestures"; restoring it returned green.
describe("floating gesture containment goes through the unified entry", () => {
  const panelSrc = readFileSync(repoPath("foliplus/js/ui/panelHost.ts"), "utf8");

  it("B: .foliplus-panel-content created only in the two panel factories, each bound", () => {
    const createSites: string[] = [];
    panelSrc.split("\n").forEach((line, i) => {
      // A creation site is a dom.el element whose class is the panel-content
      // (the selector `:scope > .${PANEL_CLASS.CONTENT}` is a reference, not
      // a creation point).
      if (/class: PANEL_CLASS.CONTENT/.test(line)) {
        createSites.push(`L${i + 1}: ${line.trim()}`);
      }
    });
    expect(createSites.length).toBeGreaterThanOrEqual(2);
    const rowLine =
      panelSrc.split("\n").findIndex(l => l.includes("const createRowPanel")) + 1;
    const ctrlLine =
      panelSrc.split("\n").findIndex(l => l.includes("const createPanelControl")) + 1;
    expect(rowLine).toBeGreaterThan(0);
    expect(ctrlLine).toBeGreaterThan(0);
    for (const site of createSites) {
      const lineNo = Number(/L(\d+)/.exec(site)?.[1] ?? 0);
      const inRow = lineNo > rowLine && lineNo < ctrlLine;
      const inCtrl = lineNo > ctrlLine;
      expect(inRow || inCtrl).toBe(true);
    }
    // Each factory must bind the unified gesture entry.
    const rowLines = panelSrc.split("\n");
    const rowBody = rowLines.slice(rowLine - 1, ctrlLine - 1).join("\n");
    const ctrlBody = rowLines.slice(ctrlLine - 1).join("\n");
    const stripComments = (s: string): string =>
      s
        .split("\n")
        .filter(l => !l.trim().startsWith("//"))
        .join("\n");
    expect(stripComments(rowBody)).toMatch(/bindFloatingGestures\s*\(/);
    expect(stripComments(ctrlBody)).toMatch(/bindFloatingGestures\s*\(/);
  });
});
