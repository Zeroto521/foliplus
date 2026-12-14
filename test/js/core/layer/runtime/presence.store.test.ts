// test/js/core/layer/runtime/presence.store.test.ts
//
// The runtime row store is retired: its axes moved to their single owners, and
// the runtime presence module keeps only the derived index. This file keeps
// each old assertion at the owner's public seam, or records where the owner's
// own suite already pins the behaviour:
//
// - row shape / lifecycle -> derivePresenceIndex (this module)
// - dataRevision axis    -> FilterCache (control/LayerControl/domain/filterCache)
// - authorVisible axis   -> LayerUI.get/has/setAuthorVisible (control/LayerControl/ui)
// - applied axis         -> appliedRows in ui/apply.ts; only dropApplied is
//                           exported, so the read is covered by ui/apply.test.ts
// - fields axis          -> the label field cache in ui/style/label.ts; covered
//                           by ui/style/label.test.ts
//
// One row per layer id is gone: each owner now holds exactly one axis, so the
// old "one row holds every axis" assertions have no subject left.
import { describe, expect, it, vi } from "vitest";
import { type LayerInfo, derivePresenceIndex } from "#core/layer/index.js";
import { FilterCache } from "#control/LayerControl/domain/filterCache.js";
import { LayerUI } from "#control/LayerControl/ui/index.js";

/** derivePresenceIndex reads only the id, so the registry row is an id. */
const info = (id: string): LayerInfo => ({ id }) as LayerInfo;

describe("presence index — the row shape the store used to own", () => {
  it("has no entry for an id the registry never held", () => {
    expect(derivePresenceIndex([]).byId.get("l1")).toBeUndefined();
  });

  it("lists only the ids the registry holds", () => {
    expect([...derivePresenceIndex([info("a"), info("b")]).ids].sort()).toEqual([
      "a",
      "b",
    ]);
  });

  it("one registry read feeds ids, byId and present together", () => {
    const a = info("a");
    const index = derivePresenceIndex([a]);
    expect(index.byId.get("a")).toBe(a);
    expect(index.ids.has("a")).toBe(true);
    expect(index.present("layer:a")).toBe(true);
    expect(index.present("folder:overlay:a")).toBe(false);
  });

  it("a repeated id keeps one id entry and the last info", () => {
    const first = info("a");
    const second = info("a");
    const index = derivePresenceIndex([first, second]);
    expect([...index.ids]).toEqual(["a"]);
    expect(index.byId.get("a")).toBe(second);
  });

  it("drop is a re-derivation: the smaller registry answers nothing for the id", () => {
    const before = derivePresenceIndex([info("l1")]);
    const after = derivePresenceIndex([]);
    expect(before.present("layer:l1")).toBe(true);
    expect(after.present("layer:l1")).toBe(false);
    expect(after.byId.get("l1")).toBeUndefined();
  });
});

describe("FilterCache — the dataRevision axis", () => {
  it("reads 0 for an id that was never bumped (initial state)", () => {
    expect(new FilterCache().getRevision("l1")).toBe(0);
  });

  it("invalidate creates the row even when none existed (ensure semantics)", () => {
    const cache = new FilterCache();
    expect(cache.getFeatures("l1")).toBeUndefined();
    cache.invalidate("l1");
    expect(cache.getRevision("l1")).toBe(1);
  });

  it("bump increments by one per call (monotonic revision)", () => {
    const cache = new FilterCache();
    cache.invalidate("l1");
    cache.invalidate("l1");
    expect(cache.getRevision("l1")).toBe(2);
  });

  it("bump is per-id: two layers move independently", () => {
    const cache = new FilterCache();
    cache.invalidate("a");
    cache.invalidate("b");
    cache.invalidate("b");
    expect(cache.getRevision("a")).toBe(1);
    expect(cache.getRevision("b")).toBe(2);
  });

  it("drop clears the revision with the row (cache cannot answer a deleted id)", () => {
    const cache = new FilterCache();
    cache.invalidate("l1");
    cache.drop("l1");
    expect(cache.getRevision("l1")).toBe(0);
  });

  it("clear wipes every row (coordinator destroy)", () => {
    const cache = new FilterCache();
    cache.invalidate("a");
    cache.invalidate("b");
    cache.clear();
    expect(cache.getRevision("a")).toBe(0);
    expect(cache.getRevision("b")).toBe(0);
  });
});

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
