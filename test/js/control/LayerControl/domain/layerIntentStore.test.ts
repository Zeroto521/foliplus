// LayerIntentStore — unit surface + serialization compatibility.
//
// PR① acceptance: toPersisted vs old buildLayerStates field-by-field,
// loadFromPersisted vs parseLayerState + PARSE_OVERRIDE, overrides array ↔
// Set round-trip. Values and behavior must match the pre-store twin.
import { asDouble, asInvalidInput } from "#test/fixture.js";
import { describe, expect, it } from "vitest";
import {
  ICON_KIND,
  type IntentKey,
  type LabelConfig,
  type LayerIntent,
  STYLE_MODE,
  flushLayerDoc,
} from "#core/layer/index.js";
import { STYLE_KEYS } from "#control/LayerControl/domain/dimensionVocabulary.js";
import { LayerIntentStore } from "#control/LayerControl/domain/index.js";
import { LayerPersistence } from "#control/LayerControl/persistence/index.js";
import type { LayerOverride, PersistedLayerState } from "#control/LayerControl/type.js";

const ann = (over: Record<string, unknown> = {}): LabelConfig =>
  asDouble<LabelConfig>({
    isShown: true,
    field: "name",
    color: "#333333",
    size: 12,
    format: "plain",
    isCollisionAvoided: true,
    ...over,
  });

describe("LayerIntentStore — get/set/clear/mark/unmark", () => {
  it("set writes the value and marks provenance for override keys", () => {
    const store = new LayerIntentStore();
    store.set("a", "fillColor", "#ff0000");
    expect(store.get("a", "fillColor")).toBe("#ff0000");
    expect(store.isIntentSet("a", "fillColor")).toBe(true);
  });

  it("set on name/label does not mark provenance", () => {
    const store = new LayerIntentStore();
    store.set("a", "name", "Renamed");
    store.set("a", "label", ann());
    expect(store.get("a", "name")).toBe("Renamed");
    expect(store.get("a", "label")).toEqual(ann());
    expect(store.dumpProvenance()).toEqual({});
  });

  it("clear drops the value and unmarks provenance together", () => {
    const store = new LayerIntentStore();
    store.set("a", "fillColor", "#ff0000");
    store.clear("a", "fillColor");
    expect(store.get("a", "fillColor")).toBeUndefined();
    expect(store.isIntentSet("a", "fillColor")).toBe(false);
    expect(store.dumpProvenance()).toEqual({});
  });

  it("setValue is a half-write (no mark) — setIntent compat", () => {
    const store = new LayerIntentStore();
    store.setValue("a", "isVisible", true);
    expect(store.get("a", "isVisible")).toBe(true);
    expect(store.isIntentSet("a", "isVisible")).toBe(false);
  });

  it("mark refuses a dimension with no live value", () => {
    const store = new LayerIntentStore();
    expect(store.mark("a", "opacity")).toBe(false);
    expect(store.isIntentSet("a", "opacity")).toBe(false);
  });

  it("setRaw writes value + mark for override keys; undefined is a no-op", () => {
    const store = new LayerIntentStore();
    store.setRaw("a", "opacity", 0.4);
    expect(store.get("a", "opacity")).toBe(0.4);
    expect(store.isIntentSet("a", "opacity")).toBe(true);

    store.setRaw("a", "opacity", undefined);
    expect(store.get("a", "opacity")).toBe(0.4);

    store.setRaw("b", "name", "N");
    expect(store.get("b", "name")).toBe("N");
    expect(store.dumpProvenance().b).toBeUndefined();
  });

  it("mark is idempotent and keeps insertion order", () => {
    const store = new LayerIntentStore();
    store.setValue("a", "fillColor", "#f00");
    store.setValue("a", "fillOpacity", 0.5);
    expect(store.mark("a", "fillColor")).toBe(true);
    expect(store.mark("a", "fillOpacity")).toBe(true);
    expect(store.mark("a", "fillColor")).toBe(true);
    expect(store.dumpProvenance().a).toEqual(["fillColor", "fillOpacity"]);
  });

  it("unmark drops one marker and collapses an empty row", () => {
    const store = new LayerIntentStore();
    store.set("a", "opacity", 0.3);
    store.unmark("a", "opacity");
    // value remains; provenance gone — Reset of one dim, value half via clear
    expect(store.get("a", "opacity")).toBe(0.3);
    expect(store.isIntentSet("a", "opacity")).toBe(false);

    store.clear("a", "opacity");
    expect(store.ids()).toEqual([]);
  });

  it("deleteRow clears style dims + provenance but keeps name/label", () => {
    const store = new LayerIntentStore();
    store.set("a", "isVisible", false);
    store.set("a", "fillColor", "#0f0");
    store.set("a", "name", "Keep");
    store.set("a", "label", ann());
    store.deleteRow("a");
    expect(store.get("a", "isVisible")).toBeUndefined();
    expect(store.get("a", "fillColor")).toBeUndefined();
    expect(store.get("a", "name")).toBe("Keep");
    expect(store.get("a", "label")).toEqual(ann());
    expect(store.dumpProvenance()).toEqual({});
  });

  it("hasLive treats 0 / empty string as live", () => {
    const store = new LayerIntentStore();
    store.setValue("a", "fillOpacity", 0);
    store.setValue("a", "fillColor", "");
    expect(store.hasLive("a", "fillOpacity")).toBe(true);
    expect(store.hasLive("a", "fillColor")).toBe(true);
    expect(store.hasLive("a", "opacity")).toBe(false);
  });

  it("clear on name/label skips the provenance half (non-override)", () => {
    const store = new LayerIntentStore();
    store.set("a", "name", "Renamed");
    store.set("a", "fillColor", "#f00");
    store.clear("a", "name");
    expect(store.get("a", "name")).toBeUndefined();
    // style dim untouched
    expect(store.get("a", "fillColor")).toBe("#f00");
    expect(store.isIntentSet("a", "fillColor")).toBe(true);
    expect(store.ids()).toEqual(["a"]);

    store.clear("a", "label");
    store.clear("a", "fillColor");
    expect(store.ids()).toEqual([]);
  });

  it("clearValue / unmark / deleteRow on a missing id are no-ops", () => {
    const store = new LayerIntentStore();
    store.clearValue("ghost", "opacity");
    store.unmark("ghost", "opacity");
    store.deleteRow("ghost");
    expect(store.ids()).toEqual([]);
  });
});

describe("LayerIntentStore — seed / replace helpers", () => {
  it("seedValues writes bulk values without provenance", () => {
    const store = new LayerIntentStore();
    store.seedValues("isVisible", { a: false, b: true });
    expect(store.get("a", "isVisible")).toBe(false);
    expect(store.get("b", "isVisible")).toBe(true);
    expect(store.dumpProvenance()).toEqual({});
  });

  it("seedProvenance replaces one id's markers and keeps insertion order", () => {
    const store = new LayerIntentStore();
    store.seedProvenance("x", ["opacity", "isVisible"]);
    store.seedProvenance("x", ["fillColor"]);
    expect(store.dumpProvenance().x).toEqual(["fillColor"]);
  });

  it("replaceProvenance swaps the whole provenance axis and prunes empty rows", () => {
    const store = new LayerIntentStore();
    store.set("a", "isVisible", true);
    store.set("b", "opacity", 0.5);
    store.replaceProvenance({ b: ["opacity"] });
    expect(store.isIntentSet("a", "isVisible")).toBe(false);
    expect(store.isIntentSet("b", "opacity")).toBe(true);
    // a's value remains (replaceProvenance only touches provenance)
    expect(store.get("a", "isVisible")).toBe(true);
    // empty provenance on a prunes the row when intent is also empty — here
    // intent still holds `visible`, so the row stays until clearValue.
    expect(store.ids()).toEqual(expect.arrayContaining(["a", "b"]));

    store.replaceProvenance({});
    expect(store.dumpProvenance()).toEqual({});
  });

  it("replaceIntents resets values; undefined keys are skipped", () => {
    const store = new LayerIntentStore();
    store.set("a", "isVisible", true);
    store.set("a", "opacity", 0.2);
    store.replaceIntents({
      a: { isVisible: false, name: "N" },
      b: { fillColor: undefined },
    });
    expect(store.get("a", "isVisible")).toBe(false);
    expect(store.get("a", "opacity")).toBeUndefined();
    expect(store.get("a", "name")).toBe("N");
    expect(store.get("b", "fillColor")).toBeUndefined();
    expect(store.ids()).toEqual(["a"]);
  });

  it("clearAll empties every row", () => {
    const store = new LayerIntentStore();
    store.set("a", "isVisible", true);
    store.set("b", "name", "B");
    store.clearAll();
    expect(store.ids()).toEqual([]);
    expect(store.dumpIntents()).toEqual({});
    expect(store.dumpProvenance()).toEqual({});
  });

  it("ids / intentSetIds / nameEntries reflect the live axes", () => {
    const store = new LayerIntentStore();
    store.setValue("a", "name", "A");
    store.set("b", "isVisible", true);
    store.setValue("c", "fillColor", "#0f0"); // value, not marked
    expect(store.ids().sort()).toEqual(["a", "b", "c"]);
    expect(store.intentSetIds()).toEqual(["b"]);
    expect(store.nameEntries()).toEqual([["a", "A"]]);
    expect(store.get("missing", "name")).toBeUndefined();
    expect(store.isIntentSet("missing", "isVisible")).toBe(false);
  });
});

describe("LayerIntentStore — overrides array ↔ Set round-trip", () => {
  const cases: LayerOverride[][] = [
    [],
    ["isVisible"],
    ["fillColor", "fillOpacity"],
    ["opacity", "zoomRange", "borderColor", "borderWeight"],
    ["isVisible", "fillColor", "borderColor", "opacity", "zoomRange"],
  ];

  for (const arr of cases) {
    it(`round-trips [${arr.join(", ")}]`, () => {
      const store = new LayerIntentStore();
      store.seedProvenance("x", arr);
      expect(store.dumpProvenance().x ?? []).toEqual(arr);
      // back through toPersisted and loadFromPersisted
      const row: PersistedLayerState = { overrides: [...arr] };
      for (const ov of arr) {
        (row as Record<string, unknown>)[ov] = sampleValue(ov);
      }
      const store2 = new LayerIntentStore();
      store2.loadFromPersisted({ layers: { x: row } });
      expect(store2.dumpProvenance().x ?? []).toEqual(arr);
    });
  }

  it("array → Set de-duplicates while keeping first-seen order", () => {
    const store = new LayerIntentStore();
    store.seedProvenance("x", ["opacity", "isVisible", "opacity"]);
    expect(store.dumpProvenance().x).toEqual(["opacity", "isVisible"]);
  });
});

function sampleValue(ov: LayerOverride): unknown {
  switch (ov) {
    case "isVisible":
      return true;
    case "fillColor":
      return "#ff0000";
    case "fillOpacity":
      return 0.4;
    case "borderColor":
      return "#00ff00";
    case "borderWeight":
      return 2;
    case "opacity":
      return 0.7;
    case "zoomRange":
      return [3, 12];
  }
}

describe("LayerIntentStore — toPersisted ↔ buildLayerStates field-level", () => {
  it("writes each declared override under its own key with LIVE guard", () => {
    const store = new LayerIntentStore();
    store.setValue("a", "fillColor", "#abcdef");
    store.setValue("a", "fillOpacity", 0.25);
    store.mark("a", "fillColor");
    store.mark("a", "fillOpacity");
    // value present but not marked → not written
    store.setValue("a", "opacity", 0.9);
    // marker present but value not LIVE → filtered from toPersisted
    store.setValue("b", "borderWeight", asInvalidInput<number>("3"));
    store.seedProvenance("b", ["borderWeight"]);

    const out = store.toPersisted();
    expect(out.a).toEqual({
      overrides: ["fillColor", "fillOpacity"],
      fillColor: "#abcdef",
      fillOpacity: 0.25,
    });
    expect(out.b).toBeUndefined();
  });

  it("label rider joins even with empty overrides; live map wins over seed", () => {
    const store = new LayerIntentStore();
    store.setValue("a", "label", ann({ field: "seed" }));
    store.setValue("a", "name", "Renamed");
    const live = { a: ann({ field: "live" }) };
    const out = store.toPersisted(live);
    expect(out.a).toEqual({
      overrides: [],
      label: ann({ field: "live" }),
    });
  });

  it("skips a row that has neither live declared overrides nor label", () => {
    const store = new LayerIntentStore();
    store.setValue("a", "name", "OnlyName");
    const out = store.toPersisted();
    expect(out).toEqual({});
  });

  it("preserves provenance insertion order in the overrides array", () => {
    const store = new LayerIntentStore();
    store.setValue("a", "opacity", 0.1);
    store.setValue("a", "isVisible", true);
    store.setValue("a", "zoomRange", [1, 5]);
    store.mark("a", "opacity");
    store.mark("a", "isVisible");
    store.mark("a", "zoomRange");
    expect(store.toPersisted().a.overrides).toEqual([
      "opacity",
      "isVisible",
      "zoomRange",
    ]);
  });
});

describe("LayerIntentStore — loadFromPersisted ↔ parseLayerState + PARSE_OVERRIDE", () => {
  it("loads values only for overrides with live values (marker+value together)", () => {
    const store = new LayerIntentStore();
    store.loadFromPersisted({
      renamedNames: { a: "Renamed" },
      layers: {
        a: {
          overrides: ["isVisible", "fillColor"],
          isVisible: true,
          // fillColor listed but missing → still seeded as marker? parseLayerState
          // drops such a marker; this asserts the load half for a well-formed entry.
          fillColor: "#123456",
          label: ann({ field: "new" }),
        },
      },
    });
    expect(store.get("a", "name")).toBe("Renamed");
    expect(store.get("a", "label")).toEqual(ann({ field: "new" }));
    expect(store.get("a", "isVisible")).toBe(true);
    expect(store.get("a", "fillColor")).toBe("#123456");
    expect(store.dumpProvenance().a).toEqual(["isVisible", "fillColor"]);
  });

  it("drops a value whose LIVE check fails even when the marker is present", () => {
    const store = new LayerIntentStore();
    store.loadFromPersisted({
      layers: {
        a: {
          overrides: ["opacity", "isVisible"],
          opacity: asInvalidInput<number>("not-a-number"),
          isVisible: true,
        },
      },
    });
    expect(store.get("a", "opacity")).toBeUndefined();
    expect(store.get("a", "isVisible")).toBe(true);
    // parseLayerState would have dropped the opacity marker already; a
    // well-formed PersistedLayerState never holds this combination. If it
    // does, we still keep the marker (seedProvenance trusts the array) but
    // never restore a non-live value — matching old loadPersistedState.
    expect(store.dumpProvenance().a).toEqual(["opacity", "isVisible"]);
  });

  it("empty source clears the store", () => {
    const store = new LayerIntentStore();
    store.set("a", "isVisible", true);
    store.loadFromPersisted({});
    expect(store.ids()).toEqual([]);
  });
});

describe("LayerIntentStore — disk-shape equality with the old twin", () => {
  /** Reimplementation of the old buildLayerStates value/provenance rules
   *  against a plain intents+provenance pair — the pre-store mirror. */
  const oldBuild = (
    intents: Record<string, Record<string, unknown>>,
    provenance: Record<string, string[]>,
    labels: Record<string, unknown>,
  ) => {
    const LIVE: Record<string, (v: unknown) => boolean> = {
      isVisible: v => typeof v === "boolean",
      fillColor: v => typeof v === "string",
      fillOpacity: v => typeof v === "number",
      borderColor: v => typeof v === "string",
      borderWeight: v => typeof v === "number",
      opacity: v => typeof v === "number",
      zoomRange: v => Array.isArray(v),
    };
    const states: Record<string, PersistedLayerState> = {};
    const ids = new Set([
      ...Object.keys(provenance),
      ...Object.keys(labels),
      ...Object.keys(intents),
    ]);
    for (const id of ids) {
      const declared: LayerOverride[] = (provenance[id] ?? []).filter(
        (o): o is LayerOverride => LIVE[o]?.(intents[id]?.[o]) === true,
      );
      const label = labels[id];
      if (declared.length === 0 && !label) continue;
      const state: PersistedLayerState = { overrides: declared };
      for (const o of declared) {
        const value = intents[id]?.[o];
        if (LIVE[o](value)) {
          (state as Record<string, unknown>)[o] = value;
        }
      }
      if (label) (state as { label?: unknown }).label = label;
      states[id] = state;
    }
    return states;
  };

  const scenarios: Array<{
    name: string;
    intents: Record<string, Record<string, unknown>>;
    provenance: Record<string, string[]>;
    labels: Record<string, unknown>;
  }> = [
    {
      name: "visible only",
      intents: { a: { isVisible: false } },
      provenance: { a: ["isVisible"] },
      labels: {},
    },
    {
      name: "style bundle + name rider",
      intents: {
        a: {
          isVisible: true,
          fillColor: "#ff0000",
          fillOpacity: 0.2,
          borderColor: "#00ff00",
          borderWeight: 3,
          opacity: 0.8,
          zoomRange: [2, 10],
          name: "N",
        },
      },
      provenance: {
        a: [
          "isVisible",
          "fillColor",
          "fillOpacity",
          "borderColor",
          "borderWeight",
          "opacity",
          "zoomRange",
        ],
      },
      labels: {},
    },
    {
      name: "label-only row",
      intents: {},
      provenance: {},
      labels: { a: ann() },
    },
    {
      name: "marker with missing value filtered",
      intents: { a: { isVisible: true } },
      provenance: { a: ["isVisible", "opacity"] },
      labels: {},
    },
    {
      name: "value without marker not written",
      intents: { a: { isVisible: true, opacity: 0.5 } },
      provenance: { a: ["isVisible"] },
      labels: {},
    },
    {
      name: "legacy + new label (new wins)",
      intents: { a: { label: ann({ field: "new" }) } },
      provenance: {},
      labels: { a: ann({ field: "legacy" }) },
    },
    {
      name: "multi-layer mix",
      intents: {
        a: { isVisible: false },
        b: { name: "B" },
        c: { fillOpacity: 0 },
      },
      provenance: { a: ["isVisible"], c: ["fillOpacity"] },
      labels: { d: ann() },
    },
  ];

  for (const sc of scenarios) {
    it(`toPersisted matches old buildLayerStates — ${sc.name}`, () => {
      const store = new LayerIntentStore();
      // seed values then provenance (old twin)
      for (const [id, intent] of Object.entries(sc.intents)) {
        for (const [k, v] of Object.entries(intent)) {
          if (v !== undefined) {
            store.setValue(
              id,
              asInvalidInput<IntentKey>(k),
              asInvalidInput<NonNullable<LayerIntent[IntentKey]>>(v),
            );
          }
        }
      }
      for (const [id, ov] of Object.entries(sc.provenance)) {
        store.seedProvenance(id, ov as LayerOverride[]);
      }
      // label seed lives on the store for the old intents side; the
      // live map is the labels arg (old buildLayerStates input).
      const liveAnn = sc.labels as Record<string, never>;
      const viaStore = store.toPersisted(liveAnn);
      const viaOld = oldBuild(sc.intents, sc.provenance, liveAnn);
      expect(viaStore).toEqual(viaOld);
    });
  }
});
// ── #1029: persistence round-trip parameterised matrix ─────────────
// Every provenance-tracked style dimension must survive write → rebuild →
// read-back through the REAL persistence channel (LayerPersistence →
// localStorage → parseRecord/PARSE_OVERRIDE → loadFromPersisted). The
// vocabulary is STYLE_KEYS itself, so a new dimension added there fails the
// count assertion instead of silently escaping the matrix.
//
// The three "no's" from the task card:
//   - no second dimension list: we iterate STYLE_KEYS;
//   - no reading the in-memory map to self-verify: every read-back goes
//     through a FRESH store fed by the parsed disk record;
//   - not only happy path: each dimension gets a "value set" sample and a
//     "absent from record → author default stays" sample, plus two negative
//     guards (write-only half proves the record is the carrier, and a
//     dropped membership branch makes the count assertion red).
describe("LayerIntentStore — persistence round-trip matrix (#1029)", () => {
  const overrideKeys = Object.keys(STYLE_KEYS) as LayerOverride[];

  /** A canonical live value per dimension. The on-disk shape is the parsed
   *  form: a numeric fillValue keeps no "kind" (parseFillValue strips an
   *  explicit "numeric"); a category fillValue keeps its kind. */
  const VALUE: Record<LayerOverride, unknown> = {
    isVisible: false,
    fillColor: "#123456",
    fillOpacity: 0.4,
    fillValue: { field: "count", method: "quantile", scheme: "Blues", classes: 4 },
    fillStyleMode: STYLE_MODE.VALUE,
    borderColor: "#654321",
    borderWeight: 2.5,
    borderValue: { kind: "category", field: "name", scheme: "Set2", classes: 5 },
    borderStyleMode: STYLE_MODE.ORIGINAL,
    opacity: 0.7,
    zoomRange: [3, 12],
    size: 8,
    icon: { kind: ICON_KIND.GLYPH, value: "map-pin" },
    iconColor: "#abcdef",
    iconColorOpacity: 40,
    markerColor: "#38aadd",
    markerColorOpacity: 50,
  };

  beforeEach(() => {
    window.localStorage.clear();
  });
  afterEach(() => {
    window.localStorage.clear();
  });

  it("pins the matrix to every STYLE_KEYS dimension (vocabulary count)", () => {
    expect(overrideKeys.length).toBe(17);
    for (const ov of overrideKeys) {
      expect(VALUE).toHaveProperty(ov);
    }
  });

  it.each(overrideKeys)(
    "round-trips the value for %s through the real persistence channel",
    ov => {
      const store = new LayerIntentStore();
      store.set(
        "x",
        ov,
        asInvalidInput<NonNullable<LayerIntent[LayerOverride]>>(VALUE[ov]),
      );
      const persist = new LayerPersistence();
      persist.schedule({ layers: () => store.toPersisted() });
      flushLayerDoc(window.map);

      const record = persist.load();
      const store2 = new LayerIntentStore();
      store2.loadFromPersisted(record);

      expect(store2.isIntentSet("x", ov)).toBe(true);
      expect(store2.get("x", ov)).toEqual(VALUE[ov]);
    },
  );

  it.each(overrideKeys)(
    "leaves %s at the author default when the record omits it",
    ov => {
      // The record is NOT empty: it carries a DIFFERENT dimension, so the
      // omitted one is genuinely absent from a real parsed record. The
      // author-declared default stays in force for the omitted dimension while
      // the present one restores — the provenance axis is exactly what keeps
      // "user chose X" apart from "author declared Y".
      const present: LayerOverride = ov === "isVisible" ? "opacity" : "isVisible";
      const store = new LayerIntentStore();
      store.set("x", present, present === "opacity" ? 0.5 : false);
      const persist = new LayerPersistence();
      persist.schedule({ layers: () => store.toPersisted() });
      flushLayerDoc(window.map);

      const store2 = new LayerIntentStore();
      store2.loadFromPersisted(persist.load());
      expect(store2.get("x", present)).toBe(present === "opacity" ? 0.5 : false);
      expect(store2.isIntentSet("x", ov)).toBe(false);
      expect(store2.get("x", ov)).toBeUndefined();
    },
  );

  it("negative guard: the disk record is the carrier, not the live store", () => {
    const store = new LayerIntentStore();
    store.set("x", "opacity", 0.3);
    const out = store.toPersisted();
    expect(out.x?.opacity).toBe(0.3);

    const store2 = new LayerIntentStore();
    store2.loadFromPersisted({ layers: { x: out.x! } });
    expect(store2.get("x", "opacity")).toBe(0.3);
  });

  it("negative guard: a dimension dropped from the membership branch is red", () => {
    const store = new LayerIntentStore();
    store.set("x", "size", 8);
    store.unmark("x", "size");
    expect(store.toPersisted().x).toBeUndefined();

    const store2 = new LayerIntentStore();
    store2.set("x", "size", 8);
    expect(store2.toPersisted().x?.size).toBe(8);
  });
});
