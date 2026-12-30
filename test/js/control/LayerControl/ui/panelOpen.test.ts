// test/js/control/LayerControl/ui/panelOpen — the panel's open intent round-tripped through the control record.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bindFoldOverlay, createPanelControl } from "#ui/index.js";
import { ControlStatePersistence } from "#control/LayerControl/persistence/controlState.js";
import { panelOpenOptions } from "#control/LayerControl/ui/panelOpen.js";

const STORAGE_KEY = ControlStatePersistence.storageKey;

const seedRecord = (data: Record<string, unknown>) => {
  window.localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      version: 2,
      ui: {
        foldedRoles: (data.foldedRoles as Record<string, boolean>) ?? {},
        foldedFolders: (data.foldedFolders as Record<string, boolean>) ?? {},
        // Only a real stored opinion; an absent field is not "closed".
        ...("isPanelOpen" in data ? { isPanelOpen: data.isPanelOpen } : {}),
      },
    }),
  );
  // A fresh map identity is a fresh mount, so the seeded record is read.
  window.map = { ...window.map };
};

const storedData = (): Record<string, unknown> =>
  ((
    JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}") as {
      ui?: Record<string, unknown>;
    }
  ).ui ?? {}) as Record<string, unknown>;

/** Mount the LayerControl panel exactly as the entry does: the persistence
 *  binding spread into the shared panel factory. `collapseOnOutside` mirrors
 *  the control config; the two close paths below are config-dependent. */
const mountPanel = (
  persistence: ControlStatePersistence,
  opts: { collapseOnOutside?: boolean; authorDefault?: boolean } = {},
) => {
  const panel = createPanelControl({
    cssClass: "layer-ctrl",
    toggleTitle: "Toggle",
    toggleSvg: "<svg/>",
    panelTitle: "Panel",
    closeTitle: "Close",
    collapseOnOutside: opts.collapseOnOutside ?? false,
    ...panelOpenOptions(persistence, opts.authorDefault ?? false),
  });
  document.body.appendChild(panel.container);
  return panel;
};

/** Register the panel on the overlay registry exactly as a fold control does,
 *  and expose the entry's close (the press-dispatch path the user triggers by
 *  clicking another map surface). */
const overlayCloseFor = (container: HTMLElement): (() => boolean | void) => {
  let entry: { close: (opts: { restoreFocus: boolean }) => boolean | void } | null =
    null;
  bindFoldOverlay({
    overlay: {
      register: registered => {
        entry = registered as unknown as {
          close: (opts: { restoreFocus: boolean }) => boolean | void;
        };
        return () => {
          entry = null;
        };
      },
      open: () => undefined,
    },
    container,
    id: "layer.panel",
    exclusiveGroup: "map:panel",
  });
  return () => entry?.close({ restoreFocus: false });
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
    seedRecord({ isPanelOpen: true });
    const persistence = new ControlStatePersistence();
    const schedule = vi.spyOn(persistence, "schedule");

    const panel = mountPanel(persistence);

    expect(isExpanded(panel)).toBe(true);
    // Restoring is not a new intent: mounting must not schedule a record write.
    expect(schedule).not.toHaveBeenCalled();
  });

  it("mounts closed when the record is absent and no author default is declared", () => {
    const panel = mountPanel(new ControlStatePersistence());
    expect(isExpanded(panel)).toBe(false);
  });

  it.each([
    ["no user intent", undefined, true, true],
    ["stored open wins over a closed author default", true, false, true],
    ["stored closed wins over an open author default", false, true, false],
    ["author default fills a missing intent", undefined, false, false],
  ])("%s", (_case, stored, authorDefault, expected) => {
    if (stored !== undefined) seedRecord({ isPanelOpen: stored });
    const persistence = new ControlStatePersistence();
    expect(panelOpenOptions(persistence, authorDefault).initialOpen).toBe(expected);
    expect(isExpanded(mountPanel(persistence, { authorDefault }))).toBe(expected);
  });

  it("persists a user expand and restores it in the next session", () => {
    const persistence = new ControlStatePersistence();
    const panel = mountPanel(persistence);
    expect(isExpanded(panel)).toBe(false);

    panel.toggleBtn!.click();
    expect(isExpanded(panel)).toBe(true);
    persistence.flushAll();
    expect(storedData().isPanelOpen).toBe(true);

    // A fresh process reads the record: the next mount comes back expanded.
    expect(panelOpenOptions(new ControlStatePersistence(), false).initialOpen).toBe(
      true,
    );
    expect(isExpanded(mountPanel(new ControlStatePersistence()))).toBe(true);
  });

  it("persists a user collapse and restores it in the next session", () => {
    seedRecord({ isPanelOpen: true });
    const persistence = new ControlStatePersistence();
    const panel = mountPanel(persistence);
    expect(isExpanded(panel)).toBe(true);

    headerOf(panel).click();
    expect(isExpanded(panel)).toBe(false);
    persistence.flushAll();
    expect(storedData().isPanelOpen).toBe(false);
    expect(isExpanded(mountPanel(new ControlStatePersistence()))).toBe(false);
  });

  it("writes only when the click changes the intent", () => {
    seedRecord({ isPanelOpen: true });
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
      foldedFolders: { "folder:overlay:roads": true },
    });
    const persistence = new ControlStatePersistence();
    const panel = mountPanel(persistence);

    panel.toggleBtn!.click();
    persistence.flushAll();

    expect(storedData()).toMatchObject({
      foldedRoles: { overlay: true },
      foldedFolders: { "folder:overlay:roads": true },
      isPanelOpen: true,
    });
  });

  it("persists an outside-press collapse and restores the panel closed", () => {
    seedRecord({ isPanelOpen: true });
    const persistence = new ControlStatePersistence();
    const panel = mountPanel(persistence, { collapseOnOutside: true });
    expect(isExpanded(panel)).toBe(true);

    // A press outside the panel is the shared shell's own close path — it must
    // reach the intent record, not only the DOM class.
    document.body.click();
    expect(isExpanded(panel)).toBe(false);
    persistence.flushAll();
    expect(storedData().isPanelOpen).toBe(false);

    // Next session: the stored intent says closed, so the panel must not
    // resurrect as open.
    expect(panelOpenOptions(new ControlStatePersistence(), true).initialOpen).toBe(
      false,
    );
    expect(isExpanded(mountPanel(new ControlStatePersistence()))).toBe(false);
  });

  it("persists an overlay-registry close and restores the panel closed", () => {
    seedRecord({ isPanelOpen: true });
    const persistence = new ControlStatePersistence();
    const panel = mountPanel(persistence);
    expect(isExpanded(panel)).toBe(true);
    const close = overlayCloseFor(panel.ctrl);

    // The overlay registry closes the panel when another exclusive surface
    // opens — same requirement: the close is an intent, not a bare class flip.
    expect(close()).toBe(true);
    expect(isExpanded(panel)).toBe(false);
    persistence.flushAll();
    expect(storedData().isPanelOpen).toBe(false);
    expect(isExpanded(mountPanel(new ControlStatePersistence()))).toBe(false);
  });

  it.each([
    ["object", { nested: true }],
    ["number", 42],
    ["string", "yes"],
  ])(
    "treats a corrupt stored intent (%s) as no intent, so the author default answers",
    (_kind, raw) => {
      seedRecord({ isPanelOpen: raw });
      const persistence = new ControlStatePersistence();
      expect(panelOpenOptions(persistence, true).initialOpen).toBe(true);
      expect(isExpanded(mountPanel(persistence, { authorDefault: true }))).toBe(true);
    },
  );
});
