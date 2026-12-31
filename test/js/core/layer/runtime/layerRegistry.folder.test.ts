import * as RealLeaflet from "leaflet";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type LayerRecord, LayerRegistry } from "#core/layer/index.js";

/** The root-only folder rule mirrored on the JS read side: the registry's
 *  `declaredFolderOf` drops a declaration that would nest a folder (a
 *  container/group layer, or a layer already inside a container) and warns
 *  once. The Python CONF channel already rejects the same declarations, so
 *  these cover the direct-JS surface only. */
describe("LayerRegistry folder root-only rule", () => {
  let registry: LayerRegistry;

  beforeEach(() => {
    registry = new LayerRegistry([
      { id: "overlay1", name: "Points", role: "overlay" },
      { id: "overlay2", name: "Lines", role: "overlay" },
      { id: "base1", name: "OpenStreetMap", role: "base" },
    ] as LayerRecord[]);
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
    const map: L.Map = { eachLayer: (fn: (layer: L.Layer) => void) => fn(group) };
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const info = registry.createLayerInfo(
      { id: "leaf-inner", layer: leaf, folder: "Basemap" },
      undefined,
      map,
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
    const map: L.Map = { eachLayer: (fn: (layer: L.Layer) => void) => fn(outer) };
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const info = registry.createLayerInfo(
      { id: "inner-grp", layer: inner, folder: "Nested" },
      undefined,
      map,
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
    const map: L.Map = { eachLayer: (fn: (layer: L.Layer) => void) => fn(group) };
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const info = registry.createLayerInfo(
      { id: "leaf-no-folder", layer: leaf },
      undefined,
      map,
    );
    expect(info.folder).toBeNull();
    expect(warnSpy).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("keeps a folder when the layer object is not yet resolvable, mirroring Python", () => {
    // No layer object and no map hit: the container check cannot run (the
    // containment walk needs the layer), so the declaration is kept — the
    // registration-order case, not a nested declaration.
    const map: L.Map = { eachLayer: () => {} };
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const info = registry.createLayerInfo(
      { id: "not-yet-on-map", folder: "Basemap" },
      undefined,
      map,
    );
    expect(info.folder).toBe("Basemap");
    expect(warnSpy).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("keeps reporting nested folders past the one-shot cap, clearing wholesale", () => {
    // Python's shared warning filter clears its memo wholesale at the cap
    // rather than silently suppressing; the JS mirror does the same, so a
    // long process that registers many distinct nested declarations keeps
    // reporting after the cap.
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (let i = 0; i < 65; i++) {
      registry.createLayerInfo({
        id: `grp-cap-${i}`,
        layer: new RealLeaflet.LayerGroup(),
        folder: "Cap",
      });
    }
    expect(warnSpy).toHaveBeenCalledTimes(65);
    warnSpy.mockRestore();
  });
});
