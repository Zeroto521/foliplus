import { asLayer } from "#test/core/fixture.js";
import { asDouble, asInvalidInput } from "#test/fixture.js";
import {
  type DerivedIndexSnapshot,
  assertDerivedAgree,
} from "./derivedInvariants.fixture.js";
import * as RealLeaflet from "leaflet";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  FOLDER_NAME_MAX,
  type LayerRecord,
  LayerRegistry,
  ROLE,
  normalizeFolderName,
} from "#core/layer/index.js";

/** Test-only handle on the private index: `commitItems` owns it, and both the
 *  repair backstop and the derived-invariant matrix check the map itself rather
 *  than only its public getters. A production seam for this would be a second
 *  writer outside `commitItems` (which the multi-write guard rejects). */
const byIdOf = (reg: LayerRegistry): Map<string, LayerRecord> =>
  asDouble<{ byId: Map<string, LayerRecord> }>(reg).byId;

describe("LayerRegistry", () => {
  let registry: LayerRegistry;

  beforeEach(() => {
    registry = new LayerRegistry([
      { id: "overlay1", name: "Points", role: "overlay" },
      { id: "overlay2", name: "Lines", role: "overlay" },
      { id: "base1", name: "OpenStreetMap", role: "base" },
    ] as LayerRecord[]);
  });

  describe("constructor", () => {
    it("builds items and byId index", () => {
      expect(registry.size).toBe(3);
      expect(registry.get("overlay1")!.name).toBe("Points");
      expect(registry.get("base1")!.role === "base").toBe(true);
    });

    it("resolves firstBaseIdx", () => {
      expect(registry.firstBaseIdx).toBe(2);
    });

    it("returns -1 firstBaseIdx when no bases", () => {
      const r = new LayerRegistry([
        { id: "a", role: "overlay" },
        { id: "b", role: "overlay" },
      ] as LayerRecord[]);
      expect(r.firstBaseIdx).toBe(-1);
    });
  });

  describe("createLayerInfo", () => {
    it("fills missing fields with defaults", () => {
      const info = registry.createLayerInfo({ id: "test" });
      expect(info.id).toBe("test");
      expect(info.name).toBe("test");
      expect(info.opacity).toBe(1);
      expect(info.opacityBake).toBe("redraw");
      expect(info.onOpacity).toBeNull();
      expect(info.role === "base").toBe(false);
      expect(info.paneName).toBeNull();
      expect(info.iconSvg).toBeNull();
      expect(info.canvas).toBeNull();
    });

    it("preserves existing values from existingLi", () => {
      const info = registry.createLayerInfo({ id: "test" }, {
        name: "Existing",
        opacity: 0.5,
      } as LayerRecord);
      expect(info.name).toBe("Existing");
      expect(info.opacity).toBe(0.5);
    });

    it("preserves metaProvider from existingLi on re-registration", () => {
      const metaProvider = () => ({ count: 1 });
      const info = registry.createLayerInfo(
        { id: "test" },
        asDouble<LayerRecord>({
          metaProvider,
        }),
      );
      expect(info.metaProvider).toBe(metaProvider);
    });

    it("defaults metaProvider to null when absent", () => {
      const info = registry.createLayerInfo({ id: "test" });
      expect(info.metaProvider).toBeNull();
    });

    it("carries the author's declared isShown, false included", () => {
      expect(registry.createLayerInfo({ id: "test", isShown: false }).isShown).toBe(
        false,
      );
      expect(registry.createLayerInfo({ id: "test", isShown: true }).isShown).toBe(
        true,
      );
    });

    it("leaves show absent when the author declared nothing", () => {
      // Not normalized to `true` here: the registry must not invent a value
      // the caller never gave. The seed sites apply folium's default, so a
      // reader that forgets to would be the bug, not a silent `true`.
      expect(registry.createLayerInfo({ id: "test" }).isShown).toBeUndefined();
    });

    it("keeps the stored show when a re-registration omits it", () => {
      // A provider re-adding its layer re-advertises only its own metadata;
      // dropping the author's `show` there would resurrect a hidden layer.
      const info = registry.createLayerInfo(
        { id: "overlay1" },
        registry.createLayerInfo({ id: "overlay1", isShown: false }),
      );
      expect(info.isShown).toBe(false);
    });

    it("lets an explicit show win on re-registration", () => {
      const info = registry.createLayerInfo(
        { id: "overlay1", isShown: true },
        registry.createLayerInfo({ id: "overlay1", isShown: false }),
      );
      expect(info.isShown).toBe(true);
    });

    it("keeps the current name when a layer is re-registered", () => {
      // A third-party provider re-adding its layer re-advertises its own name.
      // Taking the caller's value would reset the display name on every
      // re-registration, so an existing id keeps the name the user last saw.
      const info = registry.createLayerInfo(
        { id: "overlay1", name: "Provider Name" },
        registry.get("overlay1"),
      );
      expect(info.name).toBe("Points");
    });

    it("accepts opts.name for a fresh id", () => {
      const info = registry.createLayerInfo({ id: "new1", name: "Fresh" });
      expect(info.name).toBe("Fresh");
    });

    it("populates kind and carrier on every createLayerInfo", () => {
      // No explicit carrier: pending Leaflet-layer registration (not custom).
      const info = registry.createLayerInfo({ id: "shape" });
      expect(info.kind).toBe("vector");
      expect(info.carrier.layer).toBeNull();
      expect(info.carrier.canvas).toBeNull();
    });

    it("derives solid kind and element carrier for a color face", () => {
      const face = {} as HTMLCanvasElement;
      const info = registry.createLayerInfo({
        id: "color1",
        color: "#112233",
        canvas: face,
      });
      expect(info.kind).toBe("solid");
      expect(info.carrier.element).toBe(face);
      expect(info.carrier.layer).toBeNull();
    });

    it("derives canvas kind for a canvas-only face", () => {
      const canvas = {} as HTMLCanvasElement;
      const info = registry.createLayerInfo({ id: "heat", canvas });
      expect(info.kind).toBe("canvas");
      expect(info.carrier.canvas).toBe(canvas);
    });

    it("honors declared kind and custom payload", () => {
      const custom = { plugin: "x" };
      const info = registry.createLayerInfo({
        id: "third",
        kind: "custom",
        custom,
      });
      expect(info.kind).toBe("custom");
      expect(info.carrier.custom).toBe(custom);
    });

    it("resolves layer once at registration into carrier.layer", () => {
      const layer = asLayer({ id: "live" });
      const info = registry.createLayerInfo({ id: "mapped", layer });
      expect(info.layer).toBe(layer);
      expect(info.carrier.layer).toBe(layer);
    });

    it("snapshots the layer's declared options.opacity when no caller value", () => {
      // folium's TileLayer(opacity=0.7) sets `options.opacity` on the Leaflet
      // layer but never surfaces it through RegisterLayerOpts — a bare `?? 1`
      // snapshot would print 100% in the panel while the map rendered 70%.
      const layer = asLayer({ options: { opacity: 0.7 } });
      const info = registry.createLayerInfo({ id: "tiles", layer });
      expect(info.opacity).toBe(0.7);
    });

    it("prefers opts.opacity over layer.options.opacity on re-registration", () => {
      // The caller's explicit value always wins — a user drag must not be
      // re-clobbered by the author's declaration on a silent refresh.
      const layer = asLayer({ options: { opacity: 0.7 } });
      const info = registry.createLayerInfo({ id: "tiles", opacity: 0.5, layer });
      expect(info.opacity).toBe(0.5);
    });

    it("falls back to 1 when the layer has no numeric options.opacity", () => {
      const layer = asLayer({ options: {} });
      const info = registry.createLayerInfo({ id: "bare", layer });
      expect(info.opacity).toBe(1);
    });

    it("falls back to 1 when layer is null (canvas/color/custom shapes)", () => {
      const canvas = {} as HTMLCanvasElement;
      const info = registry.createLayerInfo({ id: "heat", canvas });
      expect(info.opacity).toBe(1);
    });

    it("carries the author's declared folder", () => {
      const info = registry.createLayerInfo({ id: "grouped", folder: "Basemap" });
      expect(info.folder).toBe("Basemap");
    });

    it("defaults folder to null when the author declared nothing", () => {
      expect(registry.createLayerInfo({ id: "bare" }).folder).toBeNull();
    });

    it("keeps the stored folder when a re-registration omits it", () => {
      const info = registry.createLayerInfo(
        { id: "overlay1" },
        registry.createLayerInfo({ id: "overlay1", folder: "Basemap" }),
      );
      expect(info.folder).toBe("Basemap");
    });

    it("lets an explicit folder win on re-registration", () => {
      const info = registry.createLayerInfo(
        { id: "overlay1", folder: "Overlays" },
        registry.createLayerInfo({ id: "overlay1", folder: "Basemap" }),
      );
      expect(info.folder).toBe("Overlays");
    });

    it("warns once and ignores a non-string folder", () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const info = registry.createLayerInfo({
        id: "bad",
        folder: asInvalidInput<string>(7),
      });
      expect(info.folder).toBeNull();
      expect(warnSpy).toHaveBeenCalledOnce();
      expect(warnSpy.mock.calls[0][0]).toContain("[LayerRegistry]");
      expect(String(warnSpy.mock.calls[0][0])).toContain(
        'layer "bad" declares folder as number',
      );
      warnSpy.mockRestore();
    });

    it("warns once and ignores a blank folder", () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const info = registry.createLayerInfo({ id: "blank", folder: "   " });
      expect(info.folder).toBeNull();
      expect(warnSpy).toHaveBeenCalledOnce();
      warnSpy.mockRestore();
    });

    it("warns once and ignores a folder over the cap, mirroring Python", () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const info = registry.createLayerInfo({
        id: "long",
        folder: "f".repeat(FOLDER_NAME_MAX + 1),
      });
      expect(info.folder).toBeNull();
      expect(warnSpy).toHaveBeenCalledOnce();
      expect(String(warnSpy.mock.calls[0][0])).toContain(
        `declares folder at ${FOLDER_NAME_MAX + 1} code points; expected at most ${FOLDER_NAME_MAX}`,
      );
      warnSpy.mockRestore();
    });

    it("accepts a folder name exactly at the cap", () => {
      const name = "f".repeat(FOLDER_NAME_MAX);
      const info = registry.createLayerInfo({ id: "atCap", folder: name });
      expect(info.folder).toBe(name);
    });

    it("counts code points, not bytes, for a name heavy in non-BMP characters", () => {
      // Each astral character is four UTF-8 bytes, so this name is far longer
      // on the wire than the cap; the cap is on what the author reads.
      const name = "\u{1F30D}".repeat(FOLDER_NAME_MAX);
      const info = registry.createLayerInfo({ id: "emoji", folder: name });
      expect(info.folder).toBe(name);
    });

    it("measures the cap after normalizing, so padding is not counted", () => {
      const name = " ".repeat(20) + "x".repeat(FOLDER_NAME_MAX) + " ".repeat(20);
      const info = registry.createLayerInfo({ id: "padded", folder: name });
      expect(info.folder).toBe(name);
    });

    it("keeps the author's spelling while identity matches Python's normalized name", () => {
      // Python's normalize_folder returns NFC+fold+trim before the name reaches
      // JS; a direct JS API call keeps its raw spelling (intentional asymmetry,
      // see declaredFolderOf). Identity is shared through normalizeFolderName,
      // so the two stacks still meet: switching this reader to normalize would
      // make the first assertion fail.
      const raw = "  Roads\tRoads  ";
      const pythonNormalized = "Roads Roads";
      const info = registry.createLayerInfo({ id: "spelling", folder: raw });
      expect(info.folder).toBe(raw);
      expect(normalizeFolderName(info.folder!)).toBe(
        normalizeFolderName(pythonNormalized),
      );
    });

    it("uses <unknown> as the layer id in the warning when none was given", () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const info = registry.createLayerInfo(
        asDouble<Parameters<LayerRegistry["createLayerInfo"]>[0]>({
          folder: 7,
        }),
      );
      expect(info.folder).toBeNull();
      expect(warnSpy).toHaveBeenCalledOnce();
      expect(String(warnSpy.mock.calls[0][0])).toContain('layer "<unknown>"');
      warnSpy.mockRestore();
    });

    it("drops a folder declared on a container (group) layer, mirroring Python", () => {
      const group = new RealLeaflet.LayerGroup();
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const info = registry.createLayerInfo({
        id: "grp-container",
        layer: group,
        folder: "Basemap",
      });
      expect(info.folder).toBeNull();
      expect(info.layer).toBe(group);
      expect(warnSpy).toHaveBeenCalledOnce();
      expect(String(warnSpy.mock.calls[0][0])).toContain(
        'layer "grp-container" is a container layer',
      );
      expect(String(warnSpy.mock.calls[0][0])).toContain(
        "is ignored (folders are root-only)",
      );
      warnSpy.mockRestore();
    });

    it("drops a folder declared on a layer inside a container, mirroring Python", () => {
      const leaf = new RealLeaflet.Marker([0, 0]);
      const group = new RealLeaflet.LayerGroup([leaf]);
      const map = { eachLayer: (fn: (layer: L.Layer) => void) => fn(group) };
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const info = registry.createLayerInfo(
        { id: "leaf-inner", layer: leaf, folder: "Basemap" },
        undefined,
        map as unknown as L.Map,
      );
      expect(info.folder).toBeNull();
      expect(info.layer).toBe(leaf);
      expect(warnSpy).toHaveBeenCalledOnce();
      expect(String(warnSpy.mock.calls[0][0])).toContain(
        'layer "leaf-inner" is a layer inside a container',
      );
      warnSpy.mockRestore();
    });

    it("reads a group nested inside a group as a container, matching Python's ordering", () => {
      const inner = new RealLeaflet.LayerGroup();
      const outer = new RealLeaflet.LayerGroup([inner]);
      const map = { eachLayer: (fn: (layer: L.Layer) => void) => fn(outer) };
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const info = registry.createLayerInfo(
        { id: "inner-grp", layer: inner, folder: "Nested" },
        undefined,
        map as unknown as L.Map,
      );
      expect(info.folder).toBeNull();
      expect(String(warnSpy.mock.calls[0][0])).toContain(
        'layer "inner-grp" is a container layer',
      );
      warnSpy.mockRestore();
    });

    it("keeps a folder declared on a root layer (no container), mirroring Python", () => {
      const leaf = new RealLeaflet.Marker([0, 0]);
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const info = registry.createLayerInfo({
        id: "root-leaf",
        layer: leaf,
        folder: "Basemap",
      });
      expect(info.folder).toBe("Basemap");
      expect(warnSpy).not.toHaveBeenCalled();
      warnSpy.mockRestore();
    });

    it("reports a nested folder once per layer+declaration", () => {
      const group = new RealLeaflet.LayerGroup();
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      registry.createLayerInfo({ id: "grp-once", layer: group, folder: "Dup" });
      registry.createLayerInfo({ id: "grp-once", layer: group, folder: "Dup" });
      expect(warnSpy).toHaveBeenCalledOnce();
      warnSpy.mockRestore();
    });

    it("leaves a nested layer with no folder declaration untouched", () => {
      const leaf = new RealLeaflet.Marker([0, 0]);
      const group = new RealLeaflet.LayerGroup([leaf]);
      const map = { eachLayer: (fn: (layer: L.Layer) => void) => fn(group) };
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const info = registry.createLayerInfo(
        { id: "leaf-no-folder", layer: leaf },
        undefined,
        map as unknown as L.Map,
      );
      expect(info.folder).toBeNull();
      expect(warnSpy).not.toHaveBeenCalled();
      warnSpy.mockRestore();
    });
  });

  describe("upsert", () => {
    it("adds a new layer", () => {
      registry.upsert(registry.createLayerInfo({ id: "new", name: "New" }));
      expect(registry.has("new")).toBe(true);
      expect(registry.size).toBe(4);
    });

    it("updates an existing layer in place", () => {
      registry.upsert(registry.createLayerInfo({ id: "overlay1", name: "Updated" }));
      expect(registry.get("overlay1")!.name).toBe("Updated");
      expect(registry.size).toBe(3);
    });

    it("refuses a role change in place and re-derives the boundary on swaps", () => {
      // The registry enforces the role-for-life rule itself, not through its
      // callers: createLayerInfo without an existing entry defaults to
      // overlay, so this swap would turn the sole base into an overlay and
      // strand the boundary — the backstop refuses it.
      const updated = registry.createLayerInfo({ id: "base1", name: "Satellite" });
      expect(() => registry.upsert(updated)).toThrow(/role/);
      // Nothing moved: the entry and the boundary are untouched.
      expect(registry.get("base1")!.name).toBe("OpenStreetMap");
      expect(registry.firstBaseIdx).toBe(2);

      // Same-role swaps still land and the boundary survives churn.
      registry.upsert(registry.createLayerInfo({ id: "overlay2", name: "v2" }));
      expect(registry.firstBaseIdx).toBe(2);
    });

    it("keeps the boundary correct for in-place and new entries", () => {
      // An in-place swap keeps the slot and cannot change the group (the gate
      // above); the commit re-derives the same answer.
      registry.upsert(registry.createLayerInfo({ id: "overlay1", name: "Updated" }));
      expect(registry.firstBaseIdx).toBe(2);

      // The fresh overlay enters before the base role, so the boundary moves.
      registry.upsert(registry.createLayerInfo({ id: "fresh" }));
      expect(registry.firstBaseIdx).toBe(3);
    });

    it("inserts a new overlay before the base role, never after it", () => {
      registry.upsert(registry.createLayerInfo({ id: "overlay3" }));
      expect(registry.layers.map(l => l.id)).toEqual([
        "overlay1",
        "overlay2",
        "overlay3",
        "base1",
      ]);
      expect(registry.firstBaseIdx).toBe(3);

      registry.upsert(registry.createLayerInfo({ id: "base2", role: ROLE.BASE }));
      // A new base appends to the base role; the boundary stays at base1.
      expect(registry.at(4).id).toBe("base2");
      expect(registry.firstBaseIdx).toBe(3);
    });

    it("repairs every derived map on an index/list disagreement", () => {
      // The defensive branch: id and list disagree (a lost delete or a bad
      // replace). The list is the truth, so the registry is rebuilt from it
      // and the upsert is re-applied against the rebuilt state.
      registry.replace([]);
      const ghost = { id: "overlay1", role: "overlay" } as LayerRecord;
      byIdOf(registry).set("overlay1", ghost);
      const recovered = registry.createLayerInfo({ id: "overlay1", name: "Recovered" });
      registry.upsert(recovered);

      expect(registry.size).toBe(1);
      expect(registry.at(0)).toBe(recovered);
      expect(registry.indexOfId("overlay1")).toBe(0);
      // Entries that were only in the index are gone with the rebuild.
      expect(registry.get("overlay1")).not.toBe(ghost);
      expect(registry.get("base1")).toBeUndefined();
      expect(registry.indexOfId("base1")).toBe(-1);
      expect(registry.firstBaseIdx).toBe(-1);
    });

    it("replaces the entry that owns the id after a rebuild", () => {
      // The index points at a ghost whose id the list carries under another
      // object: the rebuild resolves the real owner and the upsert replaces it
      // instead of appending a second entry with the same id.
      const stale = registry.get("overlay1")!;
      registry.replace([registry.createLayerInfo({ id: "overlay1", name: "Live" })]);
      byIdOf(registry).set("overlay1", stale);
      const updated = registry.createLayerInfo({ id: "overlay1", name: "Updated" });
      registry.upsert(updated);

      expect(registry.size).toBe(1);
      expect(registry.at(0)).toBe(updated);
      expect(registry.indexOfId("overlay1")).toBe(0);
    });

    it("refuses to bring a base layer to the front", () => {
      expect(() => registry.moveToFront("base1")).toThrow(/base/);
      // The overlay role is still movable.
      registry.moveToFront("overlay2");
      expect(registry.at(0).id).toBe("overlay2");
    });
  });

  describe("prepend", () => {
    it("adds a layer at the front", () => {
      registry.prepend(registry.createLayerInfo({ id: "new", name: "New" }));
      expect(registry.at(0).id).toBe("new");
      expect(registry.size).toBe(4);
    });

    it("refuses a base layer at index 0", () => {
      // Index 0 is inside the overlay role; a base there would invert the
      // partition and strand firstBaseIdx at 0.
      const base = registry.createLayerInfo({ id: "base2", role: ROLE.BASE });
      expect(() => registry.prepend(base)).toThrow(/base layer/);
      expect(registry.size).toBe(3);
      expect(registry.at(0).id).toBe("overlay1");
      expect(registry.firstBaseIdx).toBe(2);
    });

    it("refuses an id that is already registered", () => {
      expect(() =>
        registry.prepend(registry.createLayerInfo({ id: "overlay1" })),
      ).toThrow(/already registered/);
      expect(() =>
        registry.insertAt(registry.createLayerInfo({ id: "overlay1" }), 1),
      ).toThrow(/already registered/);
      // Refused before any mutation: one entry per id, no duplicate row.
      expect(registry.size).toBe(3);
      expect(registry.indexOfId("overlay1")).toBe(0);
    });
  });

  describe("insertAt", () => {
    it("inserts a layer at a specific index", () => {
      registry.insertAt(registry.createLayerInfo({ id: "new", name: "New" }), 1);
      expect(registry.at(1).id).toBe("new");
      expect(registry.size).toBe(4);
    });

    it("refuses a non-integer or out-of-range index", () => {
      const fresh = () => registry.createLayerInfo({ id: "new" });
      for (const idx of [-1, 4, 1.5, Number.NaN]) {
        expect(() => registry.insertAt(fresh(), idx)).toThrow(/insertAt: index/);
      }
      expect(registry.size).toBe(3);

      // items.length is the inclusive upper bound — appending is legal for a
      // base (an overlay may only land before the base role).
      registry.insertAt(
        registry.createLayerInfo({ id: "base2", role: ROLE.BASE }),
        registry.size,
      );
      expect(registry.at(3).id).toBe("base2");
      expect(registry.size).toBe(4);
    });

    it("keeps the overlay/base partition at the insertion edge", () => {
      const firstBase = registry.firstBaseIdx;
      expect(firstBase).toBe(2);

      const baseAt = (idx: number) =>
        registry.insertAt(
          registry.createLayerInfo({ id: `base-${idx}`, role: ROLE.BASE }),
          idx,
        );
      // A base may start the base role or append; anything before it is in
      // the overlay role.
      expect(() => baseAt(0)).toThrow(/base role/);
      expect(() => baseAt(1)).toThrow(/base role/);
      expect(registry.size).toBe(3);

      const overlayAt = (idx: number) =>
        registry.insertAt(registry.createLayerInfo({ id: `overlay-${idx}` }), idx);
      // An overlay may reach the boundary (it lands just before the first
      // base) but never cross into the base role.
      expect(() => overlayAt(registry.size)).toThrow(/base role/);
      expect(() => overlayAt(registry.firstBaseIdx + 1)).toThrow(/base role/);
      expect(registry.size).toBe(3);

      registry.insertAt(
        registry.createLayerInfo({ id: "base2", role: ROLE.BASE }),
        firstBase,
      );
      expect(registry.firstBaseIdx).toBe(firstBase);
      expect(registry.at(firstBase).id).toBe("base2");

      registry.insertAt(
        registry.createLayerInfo({ id: "overlay3" }),
        registry.firstBaseIdx,
      );
      // The overlay lands just before the first base; firstBaseIdx moves with
      // the base role, not with the inserted overlay.
      expect(registry.at(firstBase).id).toBe("overlay3");
      expect(registry.firstBaseIdx).toBe(3);
    });

    it("only appends a base when the base role is empty", () => {
      const r = new LayerRegistry([
        { id: "a", role: "overlay" },
        { id: "b", role: "overlay" },
      ] as LayerRecord[]);
      expect(() =>
        r.insertAt(r.createLayerInfo({ id: "base1", role: ROLE.BASE }), 0),
      ).toThrow(/base role/);
      r.insertAt(r.createLayerInfo({ id: "base1", role: ROLE.BASE }), r.size);
      expect(r.firstBaseIdx).toBe(2);
    });
  });

  describe("remove", () => {
    it("removes a layer by id", () => {
      registry.remove("overlay1");
      expect(registry.has("overlay1")).toBe(false);
      expect(registry.size).toBe(2);
    });

    it("returns null for unknown id", () => {
      expect(registry.remove("nonexistent")).toBeNull();
    });

    it("drops an index-only entry from the index", () => {
      // The list is the truth: an id that only the index knows is returned to
      // the caller and committed away, never left as a ghost.
      const ghost = { id: "ghost", role: "overlay" } as LayerRecord;
      byIdOf(registry).set("ghost", ghost);
      expect(registry.remove("ghost")).toBe(ghost);
      expect(registry.get("ghost")).toBeUndefined();
      expect(registry.size).toBe(3);
    });
  });

  describe("moveToFront (bringLayerToFront)", () => {
    it("moves an overlay to index 0", () => {
      registry.moveToFront("overlay2");
      expect(registry.at(0).id).toBe("overlay2");
    });

    it("re-derives the base boundary when an overlay behind a base moves", () => {
      // Registration order can put the base first (folium adds the tile layer
      // before its overlays), so an overlay may sit after the first base.
      const reg = new LayerRegistry([
        { id: "base1", name: "B", role: "base" },
        { id: "overlay1", name: "O1", role: "overlay" },
        { id: "overlay2", name: "O2", role: "overlay" },
      ] as LayerRecord[]);
      expect(reg.firstBaseIdx).toBe(0);

      reg.moveToFront("overlay2");
      // [overlay2, base1, overlay1]: the boundary moved with the base.
      expect(reg.firstBaseIdx).toBe(1);
      // A base may no longer be inserted inside the overlay block.
      expect(() =>
        reg.insertAt(reg.createLayerInfo({ id: "base2", role: ROLE.BASE }), 0),
      ).toThrow(/base role/);
    });

    it("does nothing when layer is already at front", () => {
      registry.moveToFront("overlay1");
      expect(registry.at(0).id).toBe("overlay1");
    });

    it("returns null for unknown id", () => {
      expect(registry.moveToFront("nonexistent")).toBeNull();
    });
  });

  describe("indexOfId", () => {
    it("tracks every structural mutation and returns -1 for an unknown id", () => {
      expect(registry.indexOfId("overlay2")).toBe(1);
      expect(registry.indexOfId("ghost")).toBe(-1);

      registry.prepend(registry.createLayerInfo({ id: "front" }));
      expect(registry.indexOfId("front")).toBe(0);

      registry.insertAt(registry.createLayerInfo({ id: "middle" }), 2);
      expect(registry.indexOfId("middle")).toBe(2);

      {
        const arr = registry.layers.slice();
        const [mv] = arr.splice(0, 1);
        arr.splice(1, 0, mv);
        registry.replace(arr);
      }
      expect(registry.indexOfId("front")).toBe(1);

      registry.remove("middle");
      expect(registry.indexOfId("overlay2")).toBe(2);

      registry.moveToFront("overlay2");
      expect(registry.indexOfId("overlay2")).toBe(0);

      registry.replace([registry.createLayerInfo({ id: "only" })]);
      expect(registry.indexOfId("only")).toBe(0);
      expect(registry.indexOfId("front")).toBe(-1);

      registry.clear();
      expect(registry.indexOfId("only")).toBe(-1);
    });

    it("blocks direct mutation through the read-only items view", () => {
      // `items` is the same read-only view as `layers`: a direct write would
      // desynchronise `byId` and the position map, so it throws instead.
      const items = registry.items as LayerRecord[];
      expect(() => {
        items.length = 0;
      }).toThrow(TypeError);
      expect(() => items.push({ id: "stray" } as LayerRecord)).toThrow(TypeError);
      expect(() => items.splice(0, 1)).toThrow(TypeError);
      expect(registry.indexOfId("overlay1")).toBe(0);
      expect(registry.size).toBe(3);
    });
  });

  describe("normalizeGroups", () => {
    it("reorders so overlays come before bases", () => {
      const r = new LayerRegistry([
        { id: "base1", name: "B1", role: "base" },
        { id: "overlay1", name: "O1", role: "overlay" },
        { id: "base2", name: "B2", role: "base" },
      ] as LayerRecord[]);
      r.normalizeGroups(["overlay1", "base1", "base2"]);
      expect(r.at(0).id).toBe("overlay1");
      expect(r.at(1).role === "base").toBe(true);
      expect(r.at(2).role === "base").toBe(true);
    });

    it("dedupes a repeated id instead of cloning the record", () => {
      // A repeated id would put one record in the list twice while `byId`
      // keeps one entry and the position map the last one.
      registry.normalizeGroups(["overlay2", "overlay2", "base1"]);
      expect(registry.layers.map(l => l.id)).toEqual(["overlay2", "overlay1", "base1"]);
      expect(registry.size).toBe(3);
    });

    it("keeps the partition for a layer the doc does not name yet", () => {
      // A registered layer absent from z stays in the list; stranding an
      // overlay after the base role would corrupt firstBaseIdx.
      registry.normalizeGroups(["overlay1", "base1"]);
      expect(registry.layers.map(l => l.id)).toEqual(["overlay1", "overlay2", "base1"]);
      expect(registry.firstBaseIdx).toBe(2);
    });
  });

  describe("clear", () => {
    it("removes all layers", () => {
      registry.clear();
      expect(registry.size).toBe(0);
      expect(registry.firstBaseIdx).toBe(-1);
    });
  });

  describe("canReorderBetween", () => {
    it("allows same-group reorder", () => {
      expect(registry.canReorderBetween(0, 1)).toBe(true);
      expect(registry.canReorderBetween(2, 2)).toBe(true);
    });

    it("blocks cross-group reorder", () => {
      expect(registry.canReorderBetween(0, 2)).toBe(false);
    });

    it("returns false for out-of-range indices", () => {
      expect(registry.canReorderBetween(0, 99)).toBe(false);
      expect(registry.canReorderBetween(-1, 0)).toBe(false);
    });
  });

  describe("readonly view", () => {
    it("throws on mutation via list", () => {
      expect(() => {
        registry.layers.push({ id: "x" } as LayerRecord);
      }).toThrow();
    });

    it("blocks mutating methods on view", () => {
      expect(() => {
        registry.layers.splice(0, 1);
      }).toThrow();
    });

    it("blocks defineProperty mutation on the view", () => {
      // Regression: the old Proxy without a defineProperty trap forwarded
      // Object.defineProperty to the internal mutable array, bypassing the
      // read-only guarantee. A frozen snapshot must throw instead.
      expect(() => {
        Object.defineProperty(registry.layers, "0", { value: { id: "x" } });
      }).toThrow();
    });

    it("blocks index assignment via the set trap", () => {
      // Index assignment bypasses the MUTATING_METHODS list — the set trap is
      // the backstop that must throw.
      expect(() => {
        registry.layers[0] = { id: "x" } as LayerRecord;
      }).toThrow();
    });

    it("blocks property deletion via the deleteProperty trap", () => {
      expect(() => {
        delete registry.layers[0];
      }).toThrow();
    });

    it("view reflects the latest items after an internal mutation", () => {
      registry.prepend(
        registry.createLayerInfo({ id: "new1", name: "New", role: "overlay" }),
      );
      expect(registry.layers[0].id).toBe("new1");
      expect(registry.layers.length).toBe(4);
    });

    it("exposes items as the same read-only view as layers", () => {
      expect(registry.items).toBe(registry.layers);
      expect(() => {
        (registry.items as LayerRecord[]).length = 0;
      }).toThrow(TypeError);
      expect(registry.size).toBe(3);
    });
  });

  describe("replace", () => {
    it("rebuilds list and identifies from a new ordered array", () => {
      const newList = [
        registry.createLayerInfo({ id: "a", name: "A", role: "overlay" }),
        registry.createLayerInfo({ id: "b", name: "B", role: "base" }),
      ];
      registry.replace(newList);
      expect(registry.size).toBe(2);
      expect(registry.at(0).id).toBe("a");
      expect(registry.get("b")!.role === "base").toBe(true);
      expect(registry.firstBaseIdx).toBe(1);
    });

    it("refuses a duplicate id", () => {
      expect(() => registry.replace([registry.at(0), registry.at(0)])).toThrow(
        /duplicate layer id/,
      );
      // The rejected write left the registry untouched.
      expect(registry.size).toBe(3);
    });

    it("refuses to break the overlay/base partition", () => {
      // Registry order is the z axis: a base above an overlay would invert it.
      expect(() =>
        registry.replace([registry.get("base1")!, registry.get("overlay1")!]),
      ).toThrow(/partition/);
      expect(registry.size).toBe(3);
    });

    it("refuses to replace before the role ladder is known", () => {
      // Registration order (base first) is not doc order: until
      // normalizeGroups establishes the ladder, a full replacement cannot
      // prove it keeps the partition.
      const r = new LayerRegistry([
        { id: "base1", role: "base" },
        { id: "overlay1", role: "overlay" },
      ] as LayerRecord[]);
      expect(() => r.replace([r.get("overlay1")!])).toThrow(/partition/);

      r.normalizeGroups(["overlay1", "base1"]);
      expect(r.firstBaseIdx).toBe(1);
      r.replace([r.get("overlay1")!, r.get("base1")!]);
      expect(r.size).toBe(2);
    });
  });

  describe("indexOf", () => {
    it("returns the index of a layer info", () => {
      const li = registry.get("overlay1");
      expect(registry.indexOf(li!)).toBe(0);
    });

    it("returns -1 for an unknown layer info", () => {
      expect(registry.indexOf({ id: "nope" } as LayerRecord)).toBe(-1);
    });
  });

  describe("touch", () => {
    it("stamps updatedAt and reports true for a known id", () => {
      const before = Date.now();
      expect(registry.touch("overlay1")).toBe(true);
      const stamped = registry.get("overlay1")!.updatedAt;
      // The contract is "now", not a specific value — assert a fresh epoch ms
      // value rather than comparing to Date.now(), which can differ by a tick.
      expect(typeof stamped).toBe("number");
      expect(stamped as number).toBeGreaterThanOrEqual(before);
    });

    it("does not invent an entry for an unknown id", () => {
      expect(registry.touch("nope")).toBe(false);
      expect(registry.size).toBe(3);
      // Map semantics: get() of an absent key is undefined, not null.
      expect(registry.has("nope")).toBe(false);
      expect(registry.get("nope")).toBeUndefined();
    });

    it("overwrites a caller-supplied updatedAt (a mutation is newer than registration)", () => {
      const li = registry.createLayerInfo({
        id: "touched1",
        updatedAt: "2026-01-01T00:00:00Z",
      });
      registry.upsert(li);
      registry.touch("touched1");
      // A string timestamp from registerLayer opts is replaced by the epoch ms
      // stamp — the panel then formats it as a real date instead of an ISO
      // literal.
      expect(registry.get("touched1")!.updatedAt).not.toBe("2026-01-01T00:00:00Z");
    });
  });

  describe("Symbol.iterator", () => {
    it("iterates in registry order, matching the view", () => {
      // `layers` is the view consumers already read; the iterator must agree on
      // both order and identity, or `for...of` and spread silently diverge from
      // the rest of the API.
      expect([...registry].map(l => l.id)).toEqual(registry.layers.map(l => l.id));
    });

    it("yields the same objects the index holds", () => {
      const li = registry.get("overlay1")!;
      expect([...registry].includes(li)).toBe(true);
    });

    it("reflects later insertions and removals", () => {
      registry.upsert(registry.createLayerInfo({ id: "tail", name: "Tail" }));
      // A new overlay enters before the base role, not at the array end.
      expect([...registry].map(l => l.id)).toEqual([
        "overlay1",
        "overlay2",
        "tail",
        "base1",
      ]);

      registry.remove("overlay1");
      expect([...registry].map(l => l.id)).not.toContain("overlay1");
    });

    it("iterates once, not twice", () => {
      // An iterator that returned a reused internal reference would be
      // surprising for consumers holding two loops over the same registry.
      const a = registry[Symbol.iterator]();
      const b = registry[Symbol.iterator]();
      expect(a).not.toBe(b);
    });
  });

  describe("authorName identity", () => {
    it("captures the declared name at creation, distinct from the display name", () => {
      const li = registry.createLayerInfo({ id: "layer", name: "Declared name" });
      expect(li.name).toBe("Declared name");
      expect(li.authorName).toBe("Declared name");

      // The display name is mutable by the rename projection; the captured
      // author name is not.
      li.name = "User renamed";
      expect(li.name).toBe("User renamed");
      expect(li.authorName).toBe("Declared name");
    });

    it("keeps the author name across a re-registration that renames the layer", () => {
      const original = registry.createLayerInfo({
        id: "layer",
        name: "Declared name",
      });
      original.name = "User renamed";

      const again = registry.createLayerInfo(
        { id: "layer", name: "Provider metadata name" },
        original,
      );

      expect(again.authorName).toBe("Declared name");
      expect(again.name).toBe("User renamed");
    });

    it("keeps author names independent for same-named layers in different roles", () => {
      const overlay = registry.createLayerInfo({
        id: "o",
        name: "Same",
        role: ROLE.OVERLAY,
      });
      const base = registry.createLayerInfo({
        id: "b",
        name: "Same",
        role: ROLE.BASE,
      });
      expect(overlay.authorName).toBe("Same");
      expect(base.authorName).toBe("Same");

      overlay.name = "Overlay renamed";
      const overlayAgain = registry.createLayerInfo({ id: "o", name: "Same" }, overlay);
      expect(overlayAgain.authorName).toBe("Same");
      expect(overlayAgain.name).toBe("Overlay renamed");
      expect(base.authorName).toBe("Same");
    });

    it("falls back to the id when the author declared no name", () => {
      expect(registry.createLayerInfo({ id: "bare" }).authorName).toBe("bare");
    });
  });
});

describe("LayerRegistry layerIds", () => {
  const info = (id: string) => ({ id, name: id, role: "overlay" }) as LayerRecord;

  it("is one frozen array per revision", () => {
    const reg = new LayerRegistry([info("a"), info("b")]);
    const ids = reg.layerIds;
    expect(reg.layerIds).toBe(ids);
    expect(ids).toEqual(["a", "b"]);
    expect(Object.isFrozen(ids)).toBe(true);
    // A consumer cannot mutate the shared view into a second source.
    expect(() => (ids as string[]).push("c")).toThrow(TypeError);
    expect(() => (ids as string[]).splice(0, 1)).toThrow(TypeError);
  });

  it("invalidates on every structural mutator", () => {
    // No source patch needed for the RED proof: delete any mutated() call and
    // the matching identity assertion below fails.
    const expectInvalidated = (
      setup: () => LayerRegistry,
      mutate: (reg: LayerRegistry) => void,
    ) => {
      const reg = setup();
      const before = reg.layerIds;
      expect(reg.layerIds).toBe(before);
      mutate(reg);
      expect(reg.layerIds).not.toBe(before);
    };
    const one = () => new LayerRegistry([info("a")]);
    expectInvalidated(one, reg => void reg.upsert(info("b")));
    expectInvalidated(one, reg => void reg.upsert(info("a")));
    // The repair branch must commit too: an index-only id is re-applied against
    // the list, and the cached id view is dropped with everything else.
    expectInvalidated(
      () => {
        const reg = new LayerRegistry([info("a")]);
        reg.replace([]);
        byIdOf(reg).set("a", info("a"));
        return reg;
      },
      reg => void reg.upsert(info("a")),
    );
    expectInvalidated(one, reg => void reg.prepend(info("b")));
    expectInvalidated(one, reg => void reg.insertAt(info("b"), 1));
    expectInvalidated(one, reg => void reg.remove("a"));
    expectInvalidated(
      () => new LayerRegistry([info("a"), info("b")]),
      reg => void reg.moveToFront("b"),
    );
    expectInvalidated(one, reg => reg.replace([info("b")]));
    expectInvalidated(
      () => new LayerRegistry([info("a"), info("b")]),
      reg => reg.normalizeGroups(["b"]),
    );
    expectInvalidated(one, reg => reg.clear());
  });

  it("keeps the id view on a metadata-only touch", () => {
    const reg = new LayerRegistry([info("a")]);
    const before = reg.layerIds;
    expect(reg.touch("a")).toBe(true);
    expect(reg.layerIds).toBe(before);
  });
});

describe("LayerRegistry derived invariants", () => {
  const info = (id: string, role: LayerRecord["role"] = ROLE.OVERLAY) =>
    ({ id, name: id, role }) as LayerRecord;

  // `positionById` is private by design (commitItems owns it). This matrix is
  // about the derived map itself, not only its public getter, so it reads the
  // field through one structural cast instead of asserting half the invariant.
  const positionsOf = (reg: LayerRegistry): ReadonlyMap<string, number> =>
    asDouble<{ positionById: ReadonlyMap<string, number> }>(reg).positionById;

  const snapshotOf = (reg: LayerRegistry): DerivedIndexSnapshot<LayerRecord> => ({
    list: reg.items,
    byId: byIdOf(reg),
    idsView: reg.layerIds,
    positionById: positionsOf(reg),
    firstBaseIdx: reg.firstBaseIdx,
  });

  // Every projection must equal both the list and a fresh registry built from
  // the same list: the rebuild is the reference implementation, so a mutator
  // that forgets one projection fails here even if its own getter looks right.
  const agree = (reg: LayerRegistry, label: string): void =>
    assertDerivedAgree(snapshotOf(reg), {
      label,
      isBase: entry => entry.role === ROLE.BASE,
      rebuild: list => snapshotOf(new LayerRegistry([...list])),
    });

  it("agrees with a full rebuild after every structural mutator", () => {
    const reg = new LayerRegistry([info("o1"), info("b1", ROLE.BASE), info("o2")]);
    agree(reg, "constructor: unsorted registration order");

    reg.moveToFront("o2");
    agree(reg, "moveToFront: overlay behind a base");
    reg.moveToFront("o2");
    agree(reg, "moveToFront: already at the front");

    reg.upsert(info("o3"));
    agree(reg, "upsert: new overlay");
    reg.upsert(info("b2", ROLE.BASE));
    agree(reg, "upsert: new base");
    reg.upsert(reg.createLayerInfo({ id: "o2", name: "renamed" }));
    agree(reg, "upsert: in-place re-register");

    reg.touch("o1");
    agree(reg, "touch: metadata only");

    reg.remove("o3");
    agree(reg, "remove");

    reg.normalizeGroups(["b1"]);
    agree(reg, "normalizeGroups: partial order");
    reg.normalizeGroups(["b2", "b2", "o2", "missing"]);
    agree(reg, "normalizeGroups: duplicate and unknown ids");

    reg.prepend(info("o4"));
    agree(reg, "prepend");
    reg.insertAt(info("o5"), reg.firstBaseIdx);
    agree(reg, "insertAt: overlay at the boundary");
    reg.insertAt(info("b3", ROLE.BASE), reg.size);
    agree(reg, "insertAt: base append");

    reg.replace([info("o6"), info("b4", ROLE.BASE)]);
    agree(reg, "replace");
    reg.clear();
    agree(reg, "clear");

    agree(new LayerRegistry(), "empty registry");
    agree(new LayerRegistry([info("a"), info("b")]), "base-free registry");
  });

  it("detects an index-only ghost and agrees again after the repair", () => {
    const reg = new LayerRegistry([info("a")]);
    reg.replace([]);
    byIdOf(reg).set("a", info("a"));

    // The injected ghost is exactly the defect the repair branch exists for:
    // one id in the index with no list row. The helper must see it.
    expect(() => agree(reg, "ghost before repair")).toThrow(
      /byId has 1 rows for 0 list entries/,
    );

    reg.upsert(info("a"));
    agree(reg, "upsert: repair from an index-only ghost");
  });

  it("repairs a stale index owner and agrees after re-applying the upsert", () => {
    const reg = new LayerRegistry([info("a")]);
    const stale = reg.get("a")!;
    reg.replace([reg.createLayerInfo({ id: "a", name: "live" })]);
    byIdOf(reg).set("a", stale);

    expect(() => agree(reg, "stale owner")).toThrow(/not list\[0\]/);

    reg.upsert(reg.createLayerInfo({ id: "a", name: "updated" }));
    agree(reg, "upsert: repair resolves the list owner");
  });

  it("stays consistent after every rejected write", () => {
    const reg = new LayerRegistry([info("o1"), info("b1", ROLE.BASE)]);
    const rejected: Array<() => unknown> = [
      () => reg.prepend(info("b2", ROLE.BASE)),
      () => reg.insertAt(info("o2"), reg.size),
      () => reg.insertAt(info("o3"), -1),
      () => reg.replace([info("b2", ROLE.BASE), info("o2")]),
      () => reg.replace([info("dup"), info("dup")]),
      () => reg.upsert({ ...info("b1"), role: ROLE.OVERLAY } as LayerRecord),
      () => reg.moveToFront("b1"),
    ];
    for (const [i, attempt] of rejected.entries()) {
      expect(attempt, `rejected write ${i}`).toThrow();
      agree(reg, `after rejected write ${i}`);
    }
  });
});
