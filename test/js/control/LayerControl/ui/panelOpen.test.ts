// test/js/control/LayerControl/ui/panelOpen — the panel's open intent round-tripped through the control record.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPanelControl } from "#ui/panelHost.js";
import { ControlStatePersistence } from "#control/LayerControl/controlState.js";
import { panelOpenOptions } from "#control/LayerControl/ui/panelOpen.js";

const STORAGE_KEY = ControlStatePersistence.storageKey;

const seedRecord = (data: Record<string, unknown>) => {
  window.localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({ version: ControlStatePersistence.recordVersion, data }),
  );
};

const storedData = (): Record<string, unknown> =>
  (
    JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}") as {
      data: Record<string, unknown>;
    }
  ).data;

/** Mount the LayerControl panel exactly as the entry does: the persistence
 *  binding spread into the shared panel factory. */
const mountPanel = (persistence: ControlStatePersistence) => {
  const panel = createPanelControl({
    cssClass: "layer-ctrl",
    toggleTitle: "Toggle",
    toggleSvg: "<svg/>",
    panelTitle: "Panel",
    closeTitle: "Close",
    collapseOnOutside: false,
    ...panelOpenOptions(persistence),
  });
  document.body.appendChild(panel.container);
  return panel;
};

const headerOf = (panel: ReturnType<typeof mountPanel>): HTMLElement =>
  panel.ctrl.querySelector(".foliplus-panel-header") as HTMLElement;

const isExpanded = (panel: ReturnType<typeof mountPanel>): boolean =>
  panel.ctrl.classList.contains("foliplus-is-expanded");

describe("LayerControl panel open intent", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.useFakeTimers();
    window.CONFIG = { ...window.CONFIG, name: "LayerControl" };
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
    document.body.innerHTML = "";
    window.localStorage.clear();
  });

  it("restores the stored open intent on mount without writing it back", () => {
    seedRecord({ panelOpen: true });
    const persistence = new ControlStatePersistence();
    const schedule = vi.spyOn(persistence, "schedule");

    const panel = mountPanel(persistence);

    expect(isExpanded(panel)).toBe(true);
    // Restoring is not a new intent: mounting must not schedule a record write.
    expect(schedule).not.toHaveBeenCalled();
  });

  it("mounts closed when the record is absent", () => {
    const panel = mountPanel(new ControlStatePersistence());
    expect(isExpanded(panel)).toBe(false);
  });

  it("persists a user expand and restores it in the next session", () => {
    const persistence = new ControlStatePersistence();
    const panel = mountPanel(persistence);
    expect(isExpanded(panel)).toBe(false);

    panel.toggleBtn!.click();
    expect(isExpanded(panel)).toBe(true);
    persistence.flushAll();
    expect(storedData().panelOpen).toBe(true);

    // A fresh process reads the record: the next mount comes back expanded.
    expect(panelOpenOptions(new ControlStatePersistence()).initialOpen).toBe(true);
    expect(isExpanded(mountPanel(new ControlStatePersistence()))).toBe(true);
  });

  it("persists a user collapse and restores it in the next session", () => {
    seedRecord({ panelOpen: true });
    const persistence = new ControlStatePersistence();
    const panel = mountPanel(persistence);
    expect(isExpanded(panel)).toBe(true);

    headerOf(panel).click();
    expect(isExpanded(panel)).toBe(false);
    persistence.flushAll();
    expect(storedData().panelOpen).toBe(false);
    expect(isExpanded(mountPanel(new ControlStatePersistence()))).toBe(false);
  });

  it("writes only when the click changes the intent", () => {
    seedRecord({ panelOpen: true });
    const persistence = new ControlStatePersistence();
    const schedule = vi.spyOn(persistence, "schedule");
    const panel = mountPanel(persistence);

    // Already expanded: the expand affordance is not an intent change.
    panel.toggleBtn!.click();
    expect(isExpanded(panel)).toBe(true);
    expect(schedule).not.toHaveBeenCalled();

    headerOf(panel).click();
    expect(schedule).toHaveBeenCalledTimes(1);
    // Already collapsed: a second collapse click is not an intent change.
    headerOf(panel).click();
    expect(schedule).toHaveBeenCalledTimes(1);
  });

  it("keeps the fold opinions in the same record when it writes the intent", () => {
    seedRecord({
      foldedRoles: { overlay: true },
      foldedFolders: { "overlay::roads": true },
    });
    const persistence = new ControlStatePersistence();
    const panel = mountPanel(persistence);

    panel.toggleBtn!.click();
    persistence.flushAll();

    expect(storedData()).toMatchObject({
      foldedRoles: { overlay: true },
      foldedFolders: { "overlay::roads": true },
      panelOpen: true,
    });
  });

  it("treats a corrupt stored intent as the closed default", () => {
    seedRecord({ panelOpen: "yes" });
    const persistence = new ControlStatePersistence();
    expect(panelOpenOptions(persistence).initialOpen).toBe(false);
    expect(isExpanded(mountPanel(persistence))).toBe(false);
  });
});
