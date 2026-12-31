// Verifies LocateControl.destroy() clears its own PERSIST "locating…" hint:
// the hint lives on the per-map hint manager (duration 0 = never expires),
// so a control removed while geolocation is pending would otherwise leave
// "Locating…" on screen until the next locate or page unload.
//
// The entry IIFE mounts at import time, so this follows the FullscreenControl
// and ScaleControl index tests: install a minimal L.Control plus a map whose
// addControl / removeControl run the real BaseControl onAdd / onRemove, then
// reach the instance through the map. buildDom is exercised for real here.
import { asDouble } from "#test/fixture.js";
import { makeConfig } from "../configFixture.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CLASSES } from "#control/LocateControl/const.js";

const container = document.createElement("div");

/** The control instance the entry IIFE mounts onto the map. */
type MountedControl = {
  _map: unknown;
  onAdd: () => HTMLElement;
  onRemove: () => void;
};

class ControlBase {
  _map!: unknown;
  options!: Record<string, unknown>;

  constructor(options: Record<string, unknown> = {}) {
    this.options = options;
  }

  addTo(map: MockMap): this {
    map.addControl(asDouble<MountedControl>(this));
    return this;
  }
}

class MockMap {
  _control!: MountedControl | null;
  _container!: HTMLElement;
  zoomControl!: { remove: () => void };

  constructor() {
    this._container = container;
    this.zoomControl = { remove: vi.fn() };
  }

  getContainer(): HTMLElement {
    return this._container;
  }

  invalidateSize: () => void = vi.fn();
  on: () => this = vi.fn(() => this);
  off: () => this = vi.fn(() => this);
  whenReady: () => this = vi.fn(() => this);
  foliplus!: Record<string, unknown>;

  addControl(ctrl: MountedControl): this {
    this._control = ctrl;
    ctrl._map = this;
    this._container.appendChild(ctrl.onAdd());
    return this;
  }

  removeControl(ctrl: MountedControl): this {
    if (this._control === ctrl) {
      ctrl.onRemove();
      this._control = null;
    }
    return this;
  }
}

let mockMap: MockMap;
let ctrl: MountedControl;
let getCurrentPosition: ReturnType<typeof vi.fn>;

beforeAll(async () => {
  getCurrentPosition = vi.fn();
  Object.defineProperty(navigator, "geolocation", {
    value: { getCurrentPosition },
    configurable: true,
  });
  window.CONFIG = makeConfig("LocateControl");
  window.L.Control = ControlBase;
  mockMap = new MockMap();
  window.map = mockMap;
  mockMap.foliplus = {
    hint: { set: vi.fn(), clear: vi.fn(), registerIcon: vi.fn() },
  };
  vi.resetModules();
  await import("#control/LocateControl/index.js");
  ctrl = mockMap._control!;
  expect(ctrl, "the IIFE should have mounted the control").not.toBeNull();
});

afterAll(() => {
  container.remove();
});

describe("LocateControl entry — destroy clears the locating hint", () => {
  // The real HintManager mounts its entries on the document body under a
  // `hint-<key>` class; the locating entry is observable there without
  // spying on its methods.
  const locatingHintEl = () =>
    document.body.querySelector(".foliplus-hint-LocateControl");

  it("a bounded geolocation request is in flight after a click", () => {
    const btn = container.querySelector(`.${CLASSES.LOCATE_BTN}`) as HTMLButtonElement;
    btn.click();
    expect(btn.classList.contains(CLASSES.LOCATING)).toBe(true);
    expect(locatingHintEl(), "the locating hint is on screen").not.toBeNull();
    expect(getCurrentPosition).toHaveBeenCalledTimes(1);
    expect(getCurrentPosition.mock.calls[0][2]).toEqual({ timeout: 10_000 });
  });

  it("removing the control mid-locate clears only its own hint and spinner", () => {
    // A foreign hint under another name must survive this control's teardown.
    const hint = mockMap.foliplus!.hint as {
      set: (key: string, slot: string, text: string, opts?: object) => void;
    };
    hint.set("MeasureControl", "", "measure-probe");

    mockMap.removeControl(ctrl);

    expect(locatingHintEl(), "the locating hint is gone").toBeNull();
    expect(document.body.textContent, "another control's hint survives").toContain(
      "measure-probe",
    );
    const btn = container.querySelector(`.${CLASSES.LOCATE_BTN}`) as HTMLButtonElement;
    expect(btn.classList.contains(CLASSES.LOCATING)).toBe(false);
  });
});
