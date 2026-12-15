// test/js/control/LayerControl/ui/authorVisible.test.ts
//
// authorVisible axis of the retired runtime row store, asserted at the owner's
// public seam: LayerUI.get/has/setAuthorVisible. The presence index and
// FilterCache halves live in their own mirrored suites.
import { describe, expect, it, vi } from "vitest";
import { LayerUI } from "#control/LayerControl/ui/index.js";

/** The author-default methods read and write only `authorDefaults`, and the
 *  version bump is stubbed: a unit of the two writes, not the whole UI. */
const makeAuthorUi = (): LayerUI => {
  const ui = Object.create(LayerUI.prototype) as LayerUI;
  (ui as unknown as { authorDefaults: Map<string, boolean> }).authorDefaults =
    new Map();
  (ui as unknown as { bumpPanelVersion: () => void }).bumpPanelVersion = vi.fn();
  return ui;
};

describe("LayerUI authorVisible axis (author-declared default)", () => {
  it("set/get round-trip the snapshot", () => {
    const ui = makeAuthorUi();
    ui.setAuthorVisible("l1", false);
    expect(ui.getAuthorVisible("l1")).toBe(false);
  });

  it("hasAuthorVisible distinguishes absent from a stored false", () => {
    const ui = makeAuthorUi();
    expect(ui.hasAuthorVisible("l1")).toBe(false);
    ui.setAuthorVisible("l1", false);
    expect(ui.hasAuthorVisible("l1")).toBe(true);
    expect(ui.getAuthorVisible("l1")).toBe(false);
  });

  it("an unchanged write does not bump the panel version", () => {
    const ui = makeAuthorUi();
    ui.setAuthorVisible("l1", true);
    ui.setAuthorVisible("l1", true);
    expect(ui.bumpPanelVersion).toHaveBeenCalledTimes(1);
  });
});
