// test/js/core/layer/runtime/presence.test.ts — registry-derived presence index.
import { describe, expect, it } from "vitest";
import { LAYER_KIND, derivePresenceIndex } from "#core/layer/index.js";
import type { LayerInfo } from "#core/layer/model/layer.js";

const info = (id: string, role: "base" | "overlay"): LayerInfo =>
  ({
    id,
    name: id,
    authorName: id,
    layer: null,
    kind: LAYER_KIND.TILE,
    carrier: { layer: null },
    role,
    show: true,
    paneName: null,
    paneSpecs: [],
    iconSvg: null,
    type: null,
  }) as LayerInfo;

describe("runtime/presence — derived index", () => {
  it("derives the id map, id set and present predicate from one registry", () => {
    const registry = [info("a", "overlay"), info("b", "base")];
    const index = derivePresenceIndex(registry);
    expect([...index.ids].sort()).toEqual(["a", "b"]);
    expect(index.byId.get("b")?.role).toBe("base");
    expect(index.present("layer:a")).toBe(true);
    expect(index.present("layer:b")).toBe(true);
    expect(index.present("layer:ghost")).toBe(false);
    expect(index.present("folder:overlay:r")).toBe(false);
  });

  it("keeps the standalone predicate parity with the old two-walk derivation", () => {
    const registry = [info("a", "overlay"), info("b", "base")];
    const ids = new Set(registry.map(i => i.id));
    const oldPresent = (key: string) =>
      key.startsWith("layer:") && ids.has(key.slice("layer:".length));
    const moved = derivePresenceIndex(registry).present;
    for (const key of ["layer:a", "layer:b", "layer:ghost", "folder:x"]) {
      expect(moved(key)).toBe(oldPresent(key));
    }
  });

  it("produces a fresh predicate per snapshot, never a caller-injected set", () => {
    const first = derivePresenceIndex([info("a", "overlay")]);
    const second = derivePresenceIndex([info("b", "base")]);
    expect(first.present).not.toBe(second.present);
    expect(first.present("layer:a")).toBe(true);
    expect(second.present("layer:a")).toBe(false);
  });
});
