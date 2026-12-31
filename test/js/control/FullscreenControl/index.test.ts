// Verifies the control-level teardown F-1 calls out: while a pseudo-fullscreen
// session is active, map.removeControl() must strip the pseudo class from the
// map container. Without it only a toggle click exits pseudo mode
// (logic.ts exitPseudo), so removing the control mid-session leaves
// leaflet-pseudo-fullscreen on the container for the page's whole life — and
// platform/fullscreen.ts's no-scope branch then resolves every body-level
// overlay's host to that dead container instead of <body>.
//
// The entry IIFE mounts at import time, so this follows the ScaleControl and
// HeatmapControl index tests: install a minimal L.Control plus a map whose
// addControl / removeControl run the real BaseControl onAdd / onRemove, then
// reach the instance through the map. buildDom is exercised for real here,
// which is why the test lives at the entry rather than in logic.test.ts.
import { asDouble } from "#test/fixture.js";
import { makeConfig } from "../configFixture.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { fullscreenSurface } from "#platform/fullscreen.js";
import { PANEL_CLASS } from "#ui/index.js";
import { CLASSES } from "#control/FullscreenControl/const.js";

const container = document.createElement("div");

/** A sibling control in the map container, so `isOthersHidden` (on by default for
 *  this control) has something to hide. */
const sibling = document.createElement("div");
sibling.className = "leaflet-control sibling-probe";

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
    // Replicates Leaflet's `Control.addTo`: the control's own `_map` is set to
    // the map it mounts on. There is no public accessor on L.Control, and the
    // mock map has to honour the contract the production control relies on.
    ctrl._map = this;
    // Leaflet appends the built control element into the map container — the
    // toggle the test clicks for lives there.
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

beforeAll(async () => {
  // jsdom ships a working Fullscreen API, which would take the native branch
  // instead of the pseudo path this test is about. Pseudo mode is the
  // permissionless fallback the defect lives in.
  Object.defineProperty(document, "fullscreenEnabled", {
    value: false,
    configurable: true,
  });
  container.appendChild(sibling);
  // The IIFE free variables the entry reads at import time.
  window.CONFIG = makeConfig("FullscreenControl");
  window.L.Control = ControlBase;
  mockMap = new MockMap();
  window.map = mockMap;
  vi.resetModules();
  await import("#control/FullscreenControl/index.js");
  ctrl = mockMap._control!;
  expect(ctrl, "the IIFE should have mounted the control").not.toBeNull();
});

afterAll(() => {
  container.remove();
});

describe("FullscreenControl entry — pseudo session lifecycle", () => {
  it("ends an active pseudo session on a real Escape keydown", () => {
    // isSelfHidden hides the toggle in pseudo mode, so the keyboard is the only
    // exit a real user has. Dispatch the event the browser would.
    const fsBtn = container.querySelector(`.${CLASSES.TOGGLE}`) as HTMLButtonElement;
    fsBtn.click();
    expect(container.classList.contains(CLASSES.PSEUDO_FULLSCREEN)).toBe(true);

    const escape = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    document.dispatchEvent(escape);

    expect(container.classList.contains(CLASSES.PSEUDO_FULLSCREEN)).toBe(false);
    // Leaving normally restores the siblings `isOthersHidden` hid on entry.
    expect(
      sibling.classList.contains(PANEL_CLASS.HIDDEN),
      "a normal exit restores the siblings it hid",
    ).toBe(false);
    // The fallback must not cancel a key the browser may still need for a
    // native fullscreen exit: it ends pseudo mode, it does not own Esc.
    expect(escape.defaultPrevented).toBe(false);
  });

  it("keeps the toggle's aria-label in step with its title", () => {
    const fsBtn = container.querySelector(`.${CLASSES.TOGGLE}`) as HTMLButtonElement;
    const idle = fsBtn.getAttribute("aria-label");
    expect(idle, "the button starts labelled by its idle title").toBe(fsBtn.title);

    fsBtn.click();
    expect(
      container.classList.contains(CLASSES.PSEUDO_FULLSCREEN),
      "the toggle must enter pseudo mode",
    ).toBe(true);

    // A screen reader announces the action the button now performs: leaving
    // `aria-label` at the idle wording would describe the opposite of it.
    expect(fsBtn.getAttribute("aria-label")).toBe(fsBtn.title);
    expect(fsBtn.getAttribute("aria-label")).not.toBe(idle);

    // Leave pseudo mode so the removal test below starts from the idle state.
    document.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(container.classList.contains(CLASSES.PSEUDO_FULLSCREEN)).toBe(false);
    expect(fsBtn.getAttribute("aria-label"), "the idle label comes back").toBe(idle);
  });

  it("releases the pseudo session when the control is removed mid-session", () => {
    // Native fullscreen is unavailable (the setup stub exposes no
    // fullscreenEnabled), so the first toggle click takes the pseudo branch.
    const fsBtn = container.querySelector(`.${CLASSES.TOGGLE}`) as HTMLButtonElement;
    fsBtn.click();
    expect(
      container.classList.contains(CLASSES.PSEUDO_FULLSCREEN),
      "the toggle must enter pseudo mode",
    ).toBe(true);
    expect(
      sibling.classList.contains(PANEL_CLASS.HIDDEN),
      "isOthersHidden hides the sibling while the session runs",
    ).toBe(true);

    // The fourth pseudo exit: the control goes away. The native and
    // fullscreenchange paths both key on a user gesture, so nothing else
    // releases the class.
    mockMap.removeControl(ctrl);

    expect(
      container.classList.contains(CLASSES.PSEUDO_FULLSCREEN),
      "removing the control must release the pseudo session",
    ).toBe(false);
    // Once the control is gone nothing can clear the class it added, so the
    // sibling would stay invisible for the page's life without this restore.
    expect(
      sibling.classList.contains(PANEL_CLASS.HIDDEN),
      "removing the control must restore the siblings it hid",
    ).toBe(false);
    expect(fullscreenSurface(), "overlays must resolve to <body> again").toBe(
      document.body,
    );
  });
});
