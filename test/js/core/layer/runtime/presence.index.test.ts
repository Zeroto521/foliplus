// test/js/core/layer/runtime/presence.index.test.ts
//
// The runtime row store is retired: the runtime presence module keeps only the
// derived index. This is the row-shape/lifecycle half of the old store suite,
// asserted at the index's public seam. The other axes live with their owners:
// dataRevision -> control/LayerControl/domain/filterCache.axes.test.ts,
// authorVisible -> control/LayerControl/ui/index.test.ts.
//
// One row per layer id is gone: each owner now holds exactly one axis, so the
// old "one row holds every axis" assertions have no subject left.
import { describe, expect, it } from "vitest";
import { derivePresenceIndex } from "#core/layer/index.js";
import type { LayerInfo } from "#core/layer/model/layer.js";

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
