// test/js/core/layer/resolve/view.test.ts — the order view adapter (defaults/merge/persist/view).
import { describe, expect, it } from "vitest";
import {
  FILTER_SOURCE,
  LAYER_KIND,
  type LayerDeclaration,
  type LayerInfo,
  ORDER_KIND,
  type OrderDoc,
  defaultDoc,
  derivePresenceIndex,
  folderBareOf,
  folderKeyOf,
  loadOrderDoc,
  mergeOrderDocs,
  parsePersistedFilter,
  resolveOrderView,
  resolveView,
  saveOrderDoc,
  withAggregates,
} from "#core/layer/index.js";
import { clearOrderDoc, orderKeyOf } from "#core/layer/model/persist.js";

const mapLike = () => ({ getContainer: () => ({ id: "map-x" }) });

const decl = (
  id: string,
  role: "base" | "overlay",
  folder?: string | null,
): LayerDeclaration => ({ id, role, folder: folder ?? null });

describe("defaultDoc", () => {
  it("assigns ranks by declaration order (not registration order)", () => {
    const d = defaultDoc([
      decl("b", "overlay"),
      decl("a", "overlay"),
      decl("c", "base"),
    ]);
    expect(Object.keys(d.nodes)).toEqual(["layer:b", "layer:a", "layer:c"]);
    expect(d.nodes["layer:b"].rank < d.nodes["layer:a"].rank).toBe(true);
    expect(d.nodes["layer:a"].rank < d.nodes["layer:c"].rank).toBe(true);
  });

  it("creates a folder node at its first member position", () => {
    const d = defaultDoc([
      decl("a", "overlay"),
      decl("b", "overlay", "Roads"),
      decl("c", "overlay", "Roads"),
    ]);
    const fk = "folder:overlay:roads";
    expect(d.nodes[fk]).toMatchObject({
      kind: ORDER_KIND.FOLDER,
      parent: null,
      name: "Roads",
    });
    expect(d.nodes["layer:b"].parent).toBe(fk);
    expect(d.nodes["layer:c"].parent).toBe(fk);
  });

  it("late registration lands at its default slot (declaration index rank)", () => {
    const d = defaultDoc([decl("a", "overlay"), decl("z", "overlay")]);
    expect(d.nodes["layer:z"].rank > d.nodes["layer:a"].rank).toBe(true);
  });

  it("folderKeyOf normalizes case + whitespace", () => {
    expect(folderKeyOf("  Roads  ")).toBe("roads");
    expect(folderKeyOf("Roads\tX")).toBe("roads x");
  });
});

describe("mergeOrderDocs", () => {
  it("saved node wins over the default for the same key", () => {
    const defaults = defaultDoc([decl("a", "overlay")]);
    const saved: OrderDoc = {
      nodes: {
        "layer:a": {
          kind: ORDER_KIND.LAYER,
          parent: null,
          rank: "z9",
          tombstone: true,
        },
      },
    };
    const m = mergeOrderDocs(saved, defaults, parsePersistedFilter);
    expect(m.nodes["layer:a"]).toMatchObject({ rank: "z9", tombstone: true });
  });

  it("keeps saved-only nodes (dormant/tombstone) at their rank", () => {
    const defaults = defaultDoc([decl("a", "overlay")]);
    const saved: OrderDoc = {
      nodes: { "layer:gone": { kind: ORDER_KIND.LAYER, parent: null, rank: "a0" } },
    };
    const m = mergeOrderDocs(saved, defaults, parsePersistedFilter);
    expect(m.nodes["layer:gone"]).toBeDefined();
  });

  it("defaults fill keys the saved doc lacks", () => {
    const defaults = defaultDoc([decl("a", "overlay"), decl("b", "overlay")]);
    const saved: OrderDoc = {
      nodes: { "layer:a": { kind: ORDER_KIND.LAYER, parent: null, rank: "a0" } },
    };
    const m = mergeOrderDocs(saved, defaults, parsePersistedFilter);
    expect(m.nodes["layer:b"]).toBeDefined();
  });

  it("saved filter intents survive the merge", () => {
    const defaults = defaultDoc([decl("a", "overlay")]);
    const filters = {
      a: {
        [FILTER_SOURCE.GENERIC]: {
          touched: true,
          value: { kind: "enum", field: "NAME_3", values: ["A"] },
        },
      },
    } as OrderDoc["filters"];
    const saved: OrderDoc = {
      nodes: { "layer:a": { kind: ORDER_KIND.LAYER, parent: null, rank: "a0" } },
      filters,
    };
    const m = mergeOrderDocs(saved, defaults, parsePersistedFilter);
    expect(m.filters).toEqual(filters);
  });

  it("declaration filters seed when the saved doc has none", () => {
    const filters = {
      a: {
        [FILTER_SOURCE.GENERIC]: {
          touched: true,
          value: { kind: "enum", field: "NAME_3", values: ["A"] },
        },
      },
    } as OrderDoc["filters"];
    const defaults = { ...defaultDoc([decl("a", "overlay")]), filters };
    const saved: OrderDoc = {
      nodes: { "layer:a": { kind: ORDER_KIND.LAYER, parent: null, rank: "a0" } },
    };
    expect(mergeOrderDocs(saved, defaults, parsePersistedFilter).filters).toEqual(
      filters,
    );
  });
});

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

describe("project", () => {
  const registry = [
    info("a", "overlay"),
    info("x", "overlay"),
    info("y", "overlay"),
    info("b", "base"),
  ];
  const present = derivePresenceIndex(registry).present;
  const doc = defaultDoc([
    decl("a", "overlay"),
    decl("x", "overlay", "Roads"),
    decl("y", "overlay", "Roads"),
    decl("b", "base"),
  ]);

  it("resolveOrderView returns typed rows/branches/z from one resolve (single source)", () => {
    const view = resolveOrderView(doc, registry);
    expect(view.z).toEqual(["a", "x", "y", "b"]);
    expect(view.rows.overlay.map(r => r.key)).toEqual([
      "layer:a",
      "folder:overlay:roads",
    ]);
    expect(view.rows.overlay[1]).toMatchObject({ kind: ORDER_KIND.FOLDER, depth: 1 });
    expect(view.rows.base.map(r => r.key)).toEqual(["layer:b"]);
    const f = view.entries.overlay.find(b => b.kind === "folder");
    expect(f).toMatchObject({ kind: ORDER_KIND.FOLDER, key: "roads", name: "Roads" });
    if (f && f.kind === "folder") expect(f.members.map(i => i.id)).toEqual(["x", "y"]);
  });

  it("derives z and branch membership from the same resolved entries", () => {
    const view = resolveOrderView(doc, registry);
    const leaves = (["overlay", "base"] as const).flatMap(role =>
      (view.entries[role] ?? []).flatMap(entry =>
        entry.kind === ORDER_KIND.LAYER
          ? [entry.layer.id]
          : entry.members.map(info => info.id),
      ),
    );
    expect(view.z).toEqual(leaves);
    expect(view.resolved).toEqual(resolveView(doc, present));
  });

  it("produces presence once per resolve from the registry, not a caller set", () => {
    // Count LayerInfo.id reads: presence (a Set) and the id map share the
    // registry, while the folder mirror reuses the map instead of rebuilding
    // a third index. Two walks per resolve, not three.
    let idReads = 0;
    const counted = [info("count-a", "overlay"), info("count-b", "base")].map(
      i =>
        new Proxy(i, {
          get(target, key) {
            if (key === "id") idReads += 1;
            return Reflect.get(target, key);
          },
        }),
    );
    const d2: OrderDoc = {
      nodes: {
        "layer:count-a": { kind: ORDER_KIND.LAYER, parent: null, rank: "a0" },
        "layer:count-b": { kind: ORDER_KIND.LAYER, parent: null, rank: "a1" },
      },
    };
    const view = resolveOrderView(d2, counted);
    expect(idReads).toBe(counted.length * 2);
    expect(view.present("layer:count-a")).toBe(true);
    expect(view.present("layer:ghost")).toBe(false);
    // One predicate per resolve; repeated reads of the same view never
    // recompute it. A second resolve produces its own predicate.
    expect(idReads).toBe(counted.length * 2);
    const again = resolveOrderView(d2, counted);
    expect(again.present).not.toBe(view.present);
    expect(idReads).toBe(counted.length * 4);
  });

  it("exposes the folder mirror derived from the same resolution", () => {
    const view = resolveOrderView(doc, registry);
    for (const role of ["overlay", "base"] as const) {
      for (const entry of view.entries[role] ?? []) {
        if (entry.kind === ORDER_KIND.LAYER) continue;
        const key = folderBareOf(entry.key);
        for (const info of entry.members) {
          expect(view.folderView.members[info.id]?.folder).toBe(key);
        }
      }
    }
  });
  it("presentOf hides a layer whose info is not registered", () => {
    const p = derivePresenceIndex([info("a", "overlay")]).present;
    expect(p("layer:a")).toBe(true);
    expect(p("layer:zzz")).toBe(false);
  });
});

describe("persist", () => {
  it("round-trips a document through localStorage", () => {
    const map = mapLike();
    clearOrderDoc(map);
    expect(loadOrderDoc(map, parsePersistedFilter)).toBeNull();
    const d = defaultDoc([decl("a", "overlay")]);
    expect(saveOrderDoc(map, d)).toBe(true);
    expect(loadOrderDoc(map, parsePersistedFilter)).toEqual(d);
    expect(orderKeyOf(map)).toContain("layer_doc");
    clearOrderDoc(map);
    expect(loadOrderDoc(map, parsePersistedFilter)).toBeNull();
  });

  it("returns null for an invalid shape (no migration)", () => {
    const map = mapLike();
    saveOrderDoc(map, { version: 2, nodes: { x: 1 } } as unknown as OrderDoc);
    expect(loadOrderDoc(map, parsePersistedFilter)).toBeNull();
    window.localStorage.removeItem(orderKeyOf(map));
  });

  it("clamps an over-depth subtree on load by promoting its leaves, not fatal", () => {
    const map = mapLike();
    const over: OrderDoc = {
      nodes: {
        "folder:overlay:a": {
          kind: ORDER_KIND.FOLDER,
          parent: null,
          rank: "a0",
          name: "A",
          role: "overlay",
        },
        "folder:overlay:b": {
          kind: ORDER_KIND.FOLDER,
          parent: "folder:overlay:a",
          rank: "a0",
          name: "B",
          role: "overlay",
        },
        "folder:overlay:c": {
          kind: ORDER_KIND.FOLDER,
          parent: "folder:overlay:b",
          rank: "a0",
          name: "C",
          role: "overlay",
        },
        "folder:overlay:d": {
          kind: ORDER_KIND.FOLDER,
          parent: "folder:overlay:c",
          rank: "a0",
          name: "D",
          role: "overlay",
        },
        "layer:x": { kind: ORDER_KIND.LAYER, parent: "folder:overlay:d", rank: "a0" },
      },
    };
    saveOrderDoc(map, over);
    const loaded = loadOrderDoc(map, parsePersistedFilter);
    expect(loaded).not.toBeNull();
    // x is preserved and re-hung on the nearest legal container (b); the
    // over-deep container d is dropped, c stays as an empty depth-3 folder.
    expect(loaded!.nodes["layer:x"]).toMatchObject({
      kind: ORDER_KIND.LAYER,
      parent: "folder:overlay:b",
    });
    expect(loaded!.nodes["folder:overlay:d"]).toBeUndefined();
    expect(loaded!.nodes["folder:overlay:c"]).toBeDefined();
    expect(loaded!.nodes["folder:overlay:b"]).toBeDefined();
    window.localStorage.removeItem(orderKeyOf(map));
  });
});

describe("projection edges", () => {
  const doc = (nodes: OrderDoc["nodes"]): OrderDoc => ({ nodes });
  const info = (id: string, role: "overlay" | "base"): LayerInfo =>
    ({
      id,
      name: id,
      layer: null,
      kind: LAYER_KIND.TILE,
      carrier: {},
      role,
    }) as unknown as LayerInfo;

  it("resolveOrderView skips unknown ids and keeps empty folders in their role", () => {
    const d = doc({
      "layer:p1": { kind: ORDER_KIND.LAYER, parent: null, rank: "a0" },
      "folder:overlay:vacant": {
        kind: ORDER_KIND.FOLDER,
        parent: null,
        rank: "a1",
        name: "Vacant",
        role: "overlay",
      },
      "layer:gone": {
        kind: ORDER_KIND.LAYER,
        parent: "folder:overlay:vacant",
        rank: "a0",
      },
      "layer:q1": { kind: ORDER_KIND.LAYER, parent: null, rank: "a2" },
    });
    const reg = [info("p1", "overlay"), info("q1", "base")];
    const view = resolveOrderView(d, reg);
    expect(view.rows.overlay.some(r => r.kind === "folder")).toBe(true);
    expect(view.rows.base.some(r => r.key === "layer:gone")).toBe(false);
    expect(view.rows.overlay.some(r => r.key === "layer:p1")).toBe(true);
    expect(view.rows.base.some(r => r.key === "layer:q1")).toBe(true);
  });

  it("defaultDoc skips a duplicate layer id", () => {
    const d = defaultDoc([
      { id: "a", role: "overlay", folder: null },
      { id: "a", role: "overlay", folder: null },
    ]);
    expect(Object.keys(d.nodes).filter(k => k === "layer:a").length).toBe(1);
  });

  it("folder view omits group containers (folders only)", () => {
    const d = doc({
      "folder:overlay:f": {
        kind: ORDER_KIND.FOLDER,
        parent: null,
        rank: "a0",
        name: "F",
        role: "overlay",
      },
      "group:overlay:g": {
        kind: ORDER_KIND.GROUP,
        parent: null,
        rank: "a1",
        name: "G",
        role: "overlay",
      },
    });
    const view = resolveOrderView(d, []);
    expect(view.folderView.folders.map(f => f.name)).toEqual(["F"]);
  });
});
describe("golden projection", () => {
  const registry = [
    info("a", "overlay"),
    info("x", "overlay"),
    info("y", "overlay"),
    info("b", "base"),
  ];
  const doc = defaultDoc([
    decl("a", "overlay"),
    decl("x", "overlay", "Roads"),
    decl("y", "overlay", "Roads"),
    decl("b", "base"),
  ]);

  /** Stable projection: keys, order and counts only - never a Map, a Set or an
   *  object identity. Sorted where the source is a Map, so the snapshot cannot
   *  depend on insertion order. */
  const normalizeOrderView = (
    view: ReturnType<typeof resolveOrderView>,
    layers: LayerInfo[],
  ) => {
    const entries = (role: "overlay" | "base") =>
      view.entries[role].map(entry =>
        entry.kind === ORDER_KIND.LAYER
          ? `layer:${entry.layer.id}`
          : `${entry.kind}:${entry.key}[${entry.members.map(m => m.id).join(",")}]`,
      );
    return {
      rows: {
        overlay: view.rows.overlay.map(r => `${r.key}@${r.depth}`),
        base: view.rows.base.map(r => `${r.key}@${r.depth}`),
      },
      entries: { overlay: entries("overlay"), base: entries("base") },
      z: view.z,
      present: [...layers.map(l => l.id), "ghost"]
        .sort()
        .map(id => `${id}=${view.present(`layer:${id}`)}`),
      aggregates: [...view.aggregates.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(
          ([role, agg]) =>
            `${role}:${agg.total}/${agg.on}[${[...agg.folders.entries()]
              .sort(([left], [right]) => left.localeCompare(right))
              .map(([key, folder]) => `${key}:${folder.total}/${folder.on}`)
              .join(" ")}]`,
        ),
    };
  };

  it("pins the whole projection of one document", () => {
    const view = withAggregates(resolveOrderView(doc, registry), id => id !== "y");
    expect(normalizeOrderView(view, registry)).toMatchInlineSnapshot(`
      {
        "aggregates": [
          "base:1/1[]",
          "overlay:3/2[roads:2/1]",
        ],
        "entries": {
          "base": [
            "layer:b",
          ],
          "overlay": [
            "layer:a",
            "folder:roads[x,y]",
          ],
        },
        "present": [
          "a=true",
          "b=true",
          "ghost=false",
          "x=true",
          "y=true",
        ],
        "rows": {
          "base": [
            "layer:b@1",
          ],
          "overlay": [
            "layer:a@1",
            "folder:overlay:roads@1",
          ],
        },
        "z": [
          "a",
          "x",
          "y",
          "b",
        ],
      }
    `);
  });
});

describe("resolveOrderView freezing", () => {
  const built = () => {
    const d = defaultDoc([
      decl("a", "overlay"),
      decl("b", "base"),
      decl("c", "overlay", "f"),
    ]);
    const infos = ["a", "b", "c"].map(id => ({
      id,
      role: id === "b" ? "base" : "overlay",
      members: { overlay1: [] },
    })) as unknown as LayerInfo[];
    return resolveOrderView(d, infos);
  };

  it("freezes the projection arrays, their elements, the folder mirror and presence", () => {
    const v = built();
    const role = Object.keys(v.entries)[0] as keyof typeof v.entries;
    for (const target of [
      v.resolved.rows[0],
      v.resolved.branches[0],
      v.entries[role][0],
      v.z,
      v.folderView,
      v.present,
    ]) {
      expect(Object.isFrozen(target)).toBe(true);
    }
    // The shell and the aggregates Map stay writable: #2121 replaces the Map.
    expect(Object.isFrozen(v)).toBe(false);
    expect(Object.isFrozen(v.aggregates)).toBe(false);
  });

  it("throws on a strict-mode write to a frozen projection", () => {
    const v = built();
    expect(() => {
      (v.resolved.rows[0] as { kind: string }).kind = "x";
    }).toThrow(TypeError);
    expect(() => {
      (v.folderView as unknown as Record<string, unknown>).__x = 1;
    }).toThrow(TypeError);
    expect(() => {
      (v.present as unknown as Record<string, unknown>).__x = 1;
    }).toThrow(TypeError);
  });
});
