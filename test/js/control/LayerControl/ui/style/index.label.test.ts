// test/js/control/LayerControl/ui/style/index.label — label body, picker and the label save.
import { asDouble } from "#test/fixture.js";
import { findItem, initFixture } from "../fixture.js";
import { keepBubble, restoreBubble } from "./index.fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureModes } from "#core/lifecycle/index.js";
import { NUMBER_FORMAT } from "#platform/format.js";
import * as CONST from "#control/LayerControl/const.js";
import type { LayerController } from "#control/LayerControl/controller.js";
import type { LayerUi } from "#control/LayerControl/ui/index.js";
import { invalidateFieldCache } from "#control/LayerControl/ui/style/index.js";

describe("LayerUi style panel", () => {
  let manager: LayerController;

  let ui: LayerUi;

  let map: any;

  beforeEach(() => {
    restoreBubble();
    ({ manager, ui, map } = initFixture());
    ui.listPanel.foldedRoles = {};
    ui.intentStore.seedValues("isVisible", {});
    window.localStorage.removeItem(CONST.STORAGE.KEY);
    // Seed the field cache for overlay1 so the panel builds: collectFields
    // walks the layer's leaves, and the fixture's data layer has none. `count`
    // is a number, which is what makes the number-format row reachable. Other
    // ids fall through to the real collector.
    const realCollect = ui.c.label.collectFields.bind(ui.c.label);
    vi.spyOn(ui.c.label, "collectFields").mockImplementation(layerId =>
      layerId === "overlay1"
        ? [{ name: "count", isNumeric: true }]
        : realCollect(layerId),
    );
    // The Label section's gate is the surface's label capability — a
    // probe over real feature data, which this fixture layer has none of.
    // The field cache supplies the picker's options; this bit supplies the
    // section's right to render — the two dials the old `hasLabel` gate
    // read from a single place.
    const li = manager.layerRegistry.get("overlay1")!;
    const surface = asDouble<{ capabilities: Record<string, unknown> }>(
      manager.surfaceFor(li),
    );
    surface.capabilities = { ...surface.capabilities, label: "pane" };
  });

  afterEach(() => {
    manager?.debouncedEnforce?.cancel?.();
    keepBubble();
    document.body.innerHTML = "";
    vi.clearAllMocks();
    vi.useRealTimers();
    if (map) {
      const modes = ensureModes(map);
      if (modes.getMode("LayerControl") === "focusing") {
        modes.setMode("LayerControl", null);
      }
    }
  });

  const panelOf = (item: HTMLElement): HTMLElement | undefined =>
    (item.querySelector(`.${CONST.CLASSES.STYLE_PANEL}`) as HTMLElement | null) ??
    undefined;

  const formatRowOf = (item: HTMLElement): HTMLElement =>
    panelOf(item)!.querySelector(".foliplus-style-format-row") as HTMLElement;

  const bodyOf = (item: HTMLElement): HTMLElement =>
    panelOf(item)!.querySelector(".foliplus-style-body") as HTMLElement;

  const toggleOf = (item: HTMLElement): HTMLInputElement =>
    panelOf(item)!.querySelector(".foliplus-style-toggle-input") as HTMLInputElement;

  const fieldSelectOf = (item: HTMLElement): HTMLSelectElement =>
    panelOf(item)!.querySelector(".foliplus-style-field-select") as HTMLSelectElement;
  // ─────────────────── labels toggle (default off) ───────────────────

  it("defaults the labels toggle off, with the body collapsed", () => {
    const item = findItem(ui, "overlay1");

    ui.openStylePanel("overlay1");

    expect(toggleOf(item).checked).toBe(false);
    expect(bodyOf(item).classList.contains("foliplus-hidden")).toBe(true);
  });

  it("reveals the body when switched on, showing the picker's default field", () => {
    // The default pick (first numeric, else first) is a concrete field: the
    // select always names one, while the config stays untouched until the user
    // actually picks a column. The rule itself is asserted in
    // core/labelField.test.ts and below for the format row.
    invalidateFieldCache(ui, "overlay1");

    vi.spyOn(ui.c.label, "collectFields").mockReturnValueOnce([
      { name: "name", isNumeric: false },
      { name: "count", isNumeric: true },
    ]);
    const item = findItem(ui, "overlay1");
    ui.openStylePanel("overlay1");

    const toggle = toggleOf(item);
    toggle.checked = true;
    toggle.dispatchEvent(new Event("change", { bubbles: true }));

    expect(bodyOf(item).classList.contains("foliplus-hidden")).toBe(false);
    expect(fieldSelectOf(item).value).toBe("count");
    // Switching the labels on is not a field choice: nothing is persisted.
    expect(manager.label.getConfig("overlay1").field).toBe("");
  });

  it("shows the number-format row for the field the picker defaults to", () => {
    invalidateFieldCache(ui, "overlay1");

    vi.spyOn(ui.c.label, "collectFields").mockReturnValueOnce([
      { name: "name", isNumeric: false },
      { name: "count", isNumeric: true },
    ]);
    const item = findItem(ui, "overlay1");
    ui.openStylePanel("overlay1");

    // The default resolves to the numeric `count`, so the row is live even
    // though no field was ever stored.
    expect(fieldSelectOf(item).value).toBe("count");
    expect(formatRowOf(item).classList.contains("foliplus-hidden")).toBe(false);
  });

  it("offers only the layer's real fields, with no placeholder entry", () => {
    invalidateFieldCache(ui, "overlay1");

    vi.spyOn(ui.c.label, "collectFields").mockReturnValueOnce([
      { name: "name", isNumeric: false },
      { name: "count", isNumeric: true },
    ]);
    const item = findItem(ui, "overlay1");

    ui.openStylePanel("overlay1");

    const options = Array.from(fieldSelectOf(item).options);
    expect(options.map(o => o.value)).toEqual(["name", "count"]);
    expect(options.map(o => o.textContent)).toEqual(["name", "count"]);
    // Nothing disabled: every entry is a real field the user can pick.
    expect(options.some(o => o.disabled)).toBe(false);
  });

  it("shows the default field when the stored one no longer exists", () => {
    // A re-registered layer can drop the column a config still names. The
    // picker must land on a field it actually offers, not on a stale value.
    manager.label.setConfig("overlay1", {
      isShown: true,
      field: "retired",
      format: NUMBER_FORMAT.AUTO,
      color: CONST.DEFAULT_LABEL.color,
      size: CONST.DEFAULT_LABEL.size,
      isCollisionAvoided: true,
    });
    invalidateFieldCache(ui, "overlay1");

    vi.spyOn(ui.c.label, "collectFields").mockReturnValueOnce([
      { name: "name", isNumeric: false },
      { name: "count", isNumeric: true },
    ]);
    const item = findItem(ui, "overlay1");

    ui.openStylePanel("overlay1");

    expect(fieldSelectOf(item).value).toBe("count");
  });

  it("collapses the body again when the toggle goes back off", () => {
    const item = findItem(ui, "overlay1");
    ui.openStylePanel("overlay1");
    const toggle = toggleOf(item);

    toggle.checked = true;
    toggle.dispatchEvent(new Event("change", { bubbles: true }));
    toggle.checked = false;
    toggle.dispatchEvent(new Event("change", { bubbles: true }));

    expect(bodyOf(item).classList.contains("foliplus-hidden")).toBe(true);
  });

  // ─────────────────── number-format row ───────────────────

  it("hides the number-format row for a non-numeric field on first render", () => {
    // Regression: the initial sync searched the row for a descendant row and
    // matched nothing, so the format dropdown shipped visible for string
    // fields — where comma / percent / int render exactly like auto.
    invalidateFieldCache(ui, "overlay1");

    vi.spyOn(ui.c.label, "collectFields").mockReturnValueOnce([
      { name: "count", isNumeric: true },
      { name: "name", isNumeric: false },
    ]);
    const item = findItem(ui, "overlay1");
    manager.label.setConfig("overlay1", {
      isShown: true,
      field: "name",
      format: NUMBER_FORMAT.AUTO,
      color: CONST.DEFAULT_LABEL.color,
      size: CONST.DEFAULT_LABEL.size,
      isCollisionAvoided: true,
    });

    ui.openStylePanel("overlay1");

    expect(formatRowOf(item).classList.contains("foliplus-hidden")).toBe(true);
  });

  it("shows the number-format row for a numeric field and flips it on switch", () => {
    invalidateFieldCache(ui, "overlay1");

    vi.spyOn(ui.c.label, "collectFields").mockReturnValueOnce([
      { name: "count", isNumeric: true },
      { name: "name", isNumeric: false },
    ]);
    const item = findItem(ui, "overlay1");
    manager.label.setConfig("overlay1", {
      isShown: true,
      field: "count",
      format: NUMBER_FORMAT.AUTO,
      color: CONST.DEFAULT_LABEL.color,
      size: CONST.DEFAULT_LABEL.size,
      isCollisionAvoided: true,
    });

    ui.openStylePanel("overlay1");
    expect(formatRowOf(item).classList.contains("foliplus-hidden")).toBe(false);

    const field = fieldSelectOf(item);
    field.value = "name";
    field.dispatchEvent(new Event("change", { bubbles: true }));
    expect(formatRowOf(item).classList.contains("foliplus-hidden")).toBe(true);

    field.value = "count";
    field.dispatchEvent(new Event("change", { bubbles: true }));
    expect(formatRowOf(item).classList.contains("foliplus-hidden")).toBe(false);
  });

  // ─────────────────── row drag vs panel controls ───────────────────

  it("a press inside the panel does not start a row reorder drag", () => {
    // The row is the drag source for any press in the row, the floating panel
    // included, and `dragstart` is dispatched on the row — a listener on the
    // panel can never see it (the panel is a descendant, never on the event's
    // path). So the verdict is recorded from the press and read here.
    const item = findItem(ui, "overlay1");
    ui.openStylePanel("overlay1");

    panelOf(item)!.dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, cancelable: true }),
    );
    const dragstart = new Event("dragstart", { bubbles: true, cancelable: true });
    item.dispatchEvent(dragstart);

    expect(dragstart.defaultPrevented).toBe(true);
    expect(item.classList.contains(CONST.CLASSES.DRAGGING)).toBe(false);
    expect(ui.listPanel.dragEntry).toBeNull();
  });

  it("a press outside the panel still starts the drag", () => {
    const item = findItem(ui, "overlay1");
    ui.openStylePanel("overlay1");

    document.body.dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, cancelable: true }),
    );
    const dragstart = new Event("dragstart", { bubbles: true, cancelable: true });
    item.dispatchEvent(dragstart);

    expect(dragstart.defaultPrevented).toBe(false);
    expect(item.classList.contains(CONST.CLASSES.DRAGGING)).toBe(true);
  });

  // ─────────────────── row cursor vs panel controls ───────────────────

  it("does not take the row cursor over for a press inside the panel", () => {
    // A press on a panel control belongs to the panel. The row-cursor takeover
    // calls row.focus(), and a native <select> popup is dismissed the moment it
    // loses focus — so the dropdown appeared to retract as it opened.
    const item = findItem(ui, "overlay1");
    ui.openStylePanel("overlay1");
    item.classList.remove(CONST.CLASSES.FOCUSED);
    const focusSpy = vi.spyOn(item, "focus");

    fieldSelectOf(item).dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(focusSpy).not.toHaveBeenCalled();
    expect(item.classList.contains(CONST.CLASSES.FOCUSED)).toBe(false);
  });

  it("choosing a format updates the config", () => {
    const item = findItem(ui, "overlay1");
    ui.openStylePanel("overlay1");
    const setConfig = vi.spyOn(manager.label, "setConfig");

    const format = panelOf(item)!.querySelector(
      ".foliplus-style-format-select",
    ) as HTMLSelectElement;
    format.value = NUMBER_FORMAT.COMMA;
    format.dispatchEvent(new Event("change", { bubbles: true }));

    expect(setConfig).toHaveBeenCalled();
    expect(manager.label.getConfig("overlay1").format).toBe(NUMBER_FORMAT.COMMA);
  });

  // ─────────────────── dismiss / drag edge cases ───────────────────

  it("a document-level mousedown (target = document) dismisses the panel", () => {
    const item = findItem(ui, "overlay1");
    ui.openStylePanel("overlay1");
    expect(panelOf(item)).not.toBeNull();

    // jsdom dispatching on `document` itself yields target === document,
    // which has no closest() — the handler must still dismiss the panel.
    document.dispatchEvent(new MouseEvent("mousedown"));

    expect(panelOf(item)).toBeUndefined();
    expect(ui.overlayPanel.stylePanelLayerId).toBeNull();
  });

  it("does not observe dragstart at all (the browser targets the row)", () => {
    // Replaces an earlier assertion that dispatched `dragstart` *on the panel*
    // and checked it was prevented. The browser never does that: the row is the
    // drag source, so `dragstart` is dispatched on the row and its path runs to
    // the row's ancestors — the panel, a descendant, is never on it. That test
    // passed while the real bug (a press on the panel dragged the row) shipped.
    // The guard now lives on the press; see the two drag tests above.
    const item = findItem(ui, "overlay1");
    ui.openStylePanel("overlay1");
    const panel = panelOf(item)!;
    let isSeen = false;
    panel.addEventListener("dragstart", () => {
      isSeen = true;
    });

    item.dispatchEvent(
      new MouseEvent("dragstart", { bubbles: true, cancelable: true }),
    );

    expect(isSeen).toBe(false);
  });

  it("a change from an unrelated target is ignored and not stopped", () => {
    const item = findItem(ui, "overlay1");
    ui.openStylePanel("overlay1");
    const panel = panelOf(item)!;
    const content = panel.querySelector(".foliplus-panel-content") as HTMLElement;

    const event = new Event("change", { bubbles: true });
    Object.defineProperty(event, "stopPropagation", { value: vi.fn() });
    content.dispatchEvent(event);

    // No control matched → config untouched, event left to bubble.
    expect(manager.label.getConfig("overlay1").isShown).toBe(false);
    expect(event.stopPropagation).not.toHaveBeenCalled();
  });

  it("opening the panel reflects an existing isShown:true config on the toggle", () => {
    manager.label.setConfig("overlay1", {
      isShown: true,
      field: "count",
      format: NUMBER_FORMAT.AUTO,
      color: CONST.DEFAULT_LABEL.color,
      size: CONST.DEFAULT_LABEL.size,
      isCollisionAvoided: true,
    });
    const item = findItem(ui, "overlay1");

    ui.openStylePanel("overlay1");

    const toggle = panelOf(item)!.querySelector(
      ".foliplus-style-toggle-input",
    ) as HTMLInputElement;
    expect(toggle.checked).toBe(true);
  });

  it("the debounced label save invokes the config getter", () => {
    vi.useFakeTimers();
    try {
      const saveAnnotations = vi.spyOn(manager.persistence, "schedule");
      const item = findItem(ui, "overlay1");
      ui.openStylePanel("overlay1");
      const panel = panelOf(item)!;
      const toggle = panel.querySelector(
        ".foliplus-style-toggle-input",
      ) as HTMLInputElement;
      toggle.checked = true;
      toggle.dispatchEvent(new Event("change", { bubbles: true }));
      // Show alone leaves field empty; a label needs a field too — pick one
      // the way a user would, through the field select's own change branch.
      const field = panel.querySelector(
        ".foliplus-style-field-select",
      ) as HTMLSelectElement;
      field.value = "count";
      field.dispatchEvent(new Event("change", { bubbles: true }));

      // The persistence write is debounced (~100ms); only on flush does the
      // config getter (Object.fromEntries over configEntries) execute.
      vi.advanceTimersByTime(200);

      expect(saveAnnotations).toHaveBeenCalled();
      // Label config rides `layers[id].label`; the layers source
      // re-reads every live dimension at flush, and this test touched only
      // the label one.
      const fields = saveAnnotations.mock.calls.at(-1)![0] as {
        layers: () => Record<string, { label?: Record<string, unknown> }>;
      };
      expect(fields.layers()).toEqual({
        overlay1: {
          overrides: [],
          label: {
            isShown: true,
            field: "count",
            color: CONST.DEFAULT_LABEL.color,
            size: CONST.DEFAULT_LABEL.size,
            format: NUMBER_FORMAT.AUTO,
            isCollisionAvoided: true,
          },
        },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("label format labels fall back to the raw key when the translator returns empty", () => {
    const item = findItem(ui, "overlay1");
    const realUnderscore = ui._;
    ui._ = (key: string) =>
      key.startsWith("foliplus.label_format_") ? "" : realUnderscore(key);

    ui.openStylePanel("overlay1");

    const opts = panelOf(item)!.querySelectorAll(
      ".foliplus-style-format-select option",
    );
    expect([...opts].map(o => o.textContent)).toEqual([
      "auto",
      "int",
      "comma",
      "percent",
    ]);

    ui._ = realUnderscore;
  });
});
