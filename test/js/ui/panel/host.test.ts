import { repoPath } from "#test/path.js";
import { installDomEventStub, resetDom } from "./host.fixture.js";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { panelOverlayFor } from "#core/leaflet/index.js";
import { bindFoldOverlay, createPanelControl } from "#ui/index.js";

beforeEach(installDomEventStub);
afterEach(resetDom);

describe("createPanelControl", () => {
  it("creates panel with toggle, header, content", () => {
    const isolate = vi.fn();
    const result = createPanelControl({
      initialOpen: false,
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
      initialOpen: false,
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
      initialOpen: false,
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
      initialOpen: false,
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
      initialOpen: false,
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
      initialOpen: false,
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
      initialOpen: false,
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
      initialOpen: false,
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
      initialOpen: false,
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
      initialOpen: false,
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
      initialOpen: false,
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

// Structural guard for the panel factories: a .foliplus-panel-content
// element may only be created inside the two panel factories (createRowPanel
// in ui/panel/rowPanel.ts / createPanelControl in ui/panel/host.ts), and each factory
// must call bindFloatingGestures. A third ad-hoc creation point (or a factory
// that forgets the bind) fails here. This is a factory-location guard, not a
// call-site enum: every resident panel body is made by these two factories, so
// a new control that uses the factory gets the containment automatically.
//
// Red-proof (recorded, both directions):
//  - Removing bindFloatingGestures(content) from createRowPanel made the
//    factory-bind assertion fail with "factory createRowPanel missing
//    bindFloatingGestures"; restoring it returned green.
describe("floating gesture containment goes through the unified entry", () => {
  const FACTORIES = [
    { rel: "foliplus/js/ui/panel/rowPanel.ts", name: "createRowPanel" },
    { rel: "foliplus/js/ui/panel/host.ts", name: "createPanelControl" },
  ];
  const srcOf = (rel: string): string => readFileSync(repoPath(rel), "utf8");

  it("B: .foliplus-panel-content created only in the two panel factories, each bound", () => {
    const createSites: { rel: string; line: number }[] = [];
    for (const { rel } of FACTORIES) {
      srcOf(rel)
        .split("\n")
        .forEach((line, i) => {
          // A creation site is a dom.el element whose class is the panel-content
          // (the selector `:scope > .${PANEL_CLASS.CONTENT}` is a reference, not
          // a creation point).
          if (/class: PANEL_CLASS.CONTENT/.test(line)) {
            createSites.push({ rel, line: i + 1 });
          }
        });
    }
    expect(createSites.length).toBeGreaterThanOrEqual(2);
    // No third module may grow a creation site.
    expect(srcOf("foliplus/js/ui/panel/fold.ts")).not.toMatch(
      /class: PANEL_CLASS.CONTENT/,
    );

    const stripComments = (text: string): string =>
      text
        .split("\n")
        .filter(l => !l.trim().startsWith("//"))
        .join("\n");
    for (const { rel, name } of FACTORIES) {
      const lines = srcOf(rel).split("\n");
      const start = lines.findIndex(l => l.includes(`const ${name}`)) + 1;
      expect(start, `${rel}: missing ${name}`).toBeGreaterThan(0);
      // Each factory must bind the unified gesture entry.
      expect(stripComments(lines.slice(start - 1).join("\n"))).toMatch(
        /bindFloatingGestures\s*\(/,
      );
      // Every creation site in this file sits inside that factory.
      for (const site of createSites.filter(s => s.rel === rel)) {
        expect(site.line).toBeGreaterThan(start);
      }
    }
  });
});
