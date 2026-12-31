import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type LayerFilter,
  STYLE_MODE,
  flushLayerDoc,
  isValueConfig,
} from "#core/layer/index.js";
import * as Storage from "#platform/storage.js";
import * as CONST from "#control/LayerControl/const.js";
import { LayerPersistence } from "#control/LayerControl/persistence/index.js";
import type { LayerPersistedRecord } from "#control/LayerControl/type.js";
import { legacyAliasCheck } from "#script/check/style-mode-usage.mjs";

const makePersistence = () => new LayerPersistence();

const emptyRecord = (): LayerPersistedRecord => ({
  renamedNames: {},
  layers: {},
});

/** Seed localStorage with a raw record, so load() is exercised against corrupt
 *  shapes as well as well-formed ones. */
const seedStorage = (record: unknown) => {
  window.localStorage.setItem(
    CONST.STORAGE.KEY,
    JSON.stringify({ version: 2, intent: record }),
  );
  // A fresh map identity is a fresh mount: the persistence kernel reads the
  // seeded record instead of answering from the previous seed's authority.
  window.map = { ...window.map };
};

/** Spy `Storage.saveRecord` so a test can count writes without touching
 *  localStorage -- the record under assertion is the payload the spy received. */
const spySave = () => vi.spyOn(Storage, "saveRecord").mockImplementation(() => true);

const lastRecord = (save: ReturnType<typeof spySave>): LayerPersistedRecord =>
  (save.mock.calls.at(-1)![1] as { intent: LayerPersistedRecord }).intent;

const REPO_ROOT = process.cwd();

describe("LayerPersistence", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.useRealTimers();
    window.CONFIG = { ...window.CONFIG, name: "LayerControl" };
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
    window.localStorage.clear();
  });

  // ── Read ────────────────────────────────────────────────────────

  describe("loadRecord", () => {
    it("loads every layer dimension from one record", () => {
      seedStorage({
        renamedNames: { a: "A2" },
        layers: { a: { isVisible: false, overrides: ["isVisible"] } },
      });
      expect(makePersistence().load()).toEqual({
        renamedNames: { a: "A2" },
        layers: { a: { isVisible: false, overrides: ["isVisible"] } },
      });
    });

    it("round-trips every layer dimension the record declares", () => {
      // Forward-compat guard: parseRecord must copy through every section of
      // LayerPersistedRecord, because the write rebuilds the record through it.
      // Add a dimension to the type and forget the parser, and this test fails
      // on the new field — the silent-loss case has no other visible symptom.
      const record: LayerPersistedRecord = {
        renamedNames: { a: "A2" },
        layers: {
          a: {
            isVisible: false,
            opacity: 0.4,
            zoomRange: [3, 12],
            overrides: ["isVisible", "opacity", "zoomRange"],
          },
          b: { isVisible: true, overrides: ["isVisible"] },
        },
      };
      seedStorage(record);
      expect(makePersistence().load()).toEqual(record);
    });

    it("ignores the legacy top-level annotations segment", () => {
      // The label config lives in `layers[id].label` only. A slot from before
      // that move carries an `annotations` segment; the domain parser does not
      // read it and does not invent a label from it.
      seedStorage({
        annotations: { both: { show: false, field: "old" } },
        layers: {
          // A label-only entry — empty `overrides` survives parse.
          both: { overrides: [], label: { isShown: true, field: "new" } },
        },
      });

      const rec = makePersistence().load();
      expect(rec.layers.both).toEqual({
        overrides: [],
        label: { isShown: true, field: "new" },
      });
      expect("annotations" in rec).toBe(false);
    });

    it("drops the legacy layers[id].annotation key (current label key only)", () => {
      // There is deliberately no compatibility read: the old key is ignored
      // (label config dropped) while every other field survives.
      seedStorage({
        renamedNames: { a: "A2" },
        layers: {
          a: { overrides: [], annotation: { show: true, field: "name" } },
        },
      });

      const rec = makePersistence().load();

      expect(rec.renamedNames).toEqual({ a: "A2" });
      expect(rec.layers).toEqual({});
    });

    it("drops a filter slot whose AST is not this build's schema", () => {
      // The slot envelope (owned + a value key) is not the whole contract: the
      // AST inside is persisted data from another build or a hand edit, and
      // resolve's parser is the only schema owner. A bad slot is dropped alone
      // (a null tombstone is a legal clear and stays) so it can never reach the
      // filter host as a throwing AST.
      seedStorage({
        layers: {
          a: {
            overrides: [],
            filter: {
              generic: { value: { kind: "bogus", field: "x" }, owned: true },
              measure: { value: null, owned: true },
            },
          },
          b: {
            overrides: [],
            filter: {
              generic: {
                value: { kind: "atom", field: "", op: "eq", value: 1 },
                owned: true,
              },
            },
          },
          c: {
            overrides: [],
            filter: {
              generic: {
                value: { kind: "atom", field: "v", op: "eq", value: 3 },
                owned: true,
              },
            },
          },
        },
      });

      const layers = makePersistence().load().layers;
      expect(layers.a?.filter).toEqual({ measure: { value: null, owned: true } });
      // A layer whose only slot is invalid reads as absent, not as an empty filter.
      expect(layers.b).toBeUndefined();
      expect(layers.c?.filter).toEqual({
        generic: {
          value: { kind: "atom", field: "v", op: "eq", value: 3 },
          owned: true,
        },
      });
    });

    it("keeps intent and renames for ids that are not registered yet", () => {
      // attachUI lands before HeatmapControl and MeasureControl register in
      // their own constructor, so filtering here dropped their entries and the
      // layer came back on the map after every reload. Stale-id cleanup stays
      // with the applyIntentState sweep, which runs after the late registrations.
      seedStorage({
        layers: { a: { isVisible: false, overrides: ["isVisible"] } },
        renamedNames: { ghost: "Ghost", a: "A2" },
      });
      const p = makePersistence();

      expect(p.load().layers).toEqual({
        a: { isVisible: false, overrides: ["isVisible"] },
      });
      expect(p.load().renamedNames).toEqual({ ghost: "Ghost", a: "A2" });
    });

    it("returns empty containers where storage has nothing", () => {
      expect(makePersistence().load()).toEqual(emptyRecord());
    });

    it("tolerates a corrupt record of the wrong shape", () => {
      seedStorage("not-json-object");
      expect(makePersistence().load()).toEqual(emptyRecord());

      seedStorage([42]);
      expect(makePersistence().load()).toEqual(emptyRecord());
    });

    it("drops label configs that are not plain objects", () => {
      // Arrays pass the typeof object check, so they are excluded explicitly --
      // a corrupted record must not leak into the config as a valid object.
      // The label config rides `layers[id].label`, so a non-object
      // value drops the whole layer entry (no overrides, no label).
      seedStorage({
        layers: {
          a: {
            overrides: [],
            label: { isShown: true, field: "name", format: "auto" },
          },
          b: { overrides: [], label: null },
          c: { overrides: [], label: "not-object" },
          d: { overrides: [], label: ["array"] },
        },
      });
      const p = makePersistence();

      expect(p.load().layers).toEqual({
        a: { overrides: [], label: { isShown: true, field: "name", format: "auto" } },
      });
    });

    it("expands short hex label color to #rrggbb", () => {
      // The label color is the label paint and also goes through the
      // style panel's <input type=color>, so the same expansion applies as
      // to layers' fill/border: #rgb on disk becomes #rrggbb on read. Long
      // hex (either case) is left alone — normalizeHexColor only expands the
      // short form.
      seedStorage({
        layers: {
          a: {
            overrides: [],
            label: { isShown: true, field: "n", format: "auto", color: "#fff" },
          },
          b: {
            overrides: [],
            label: { isShown: true, field: "n", format: "auto", color: "#ABC" },
          },
          c: {
            overrides: [],
            label: { isShown: true, field: "n", format: "auto", color: "#ff0000" },
          },
          d: {
            overrides: [],
            label: { isShown: true, field: "n", format: "auto", color: "#FF0000" },
          },
        },
      });
      const layers = makePersistence().load().layers;
      expect(layers.a?.label).toEqual({
        isShown: true,
        field: "n",
        format: "auto",
        color: "#ffffff",
      });
      expect(layers.b?.label).toEqual({
        isShown: true,
        field: "n",
        format: "auto",
        color: "#aabbcc",
      });
      expect(layers.c?.label).toEqual({
        isShown: true,
        field: "n",
        format: "auto",
        color: "#ff0000",
      });
      expect(layers.d?.label).toEqual({
        isShown: true,
        field: "n",
        format: "auto",
        color: "#FF0000",
      });
    });

    it("leaves a non-hex label color alone", () => {
      // The label config has no isHexColor gate (unlike layers), so
      // values the UI would not have written still round-trip unchanged —
      // the write side is equally permissive, and both consumers (canvas
      // fillStyle, color input) tolerate a bad value by falling back to
      // their default.
      seedStorage({
        layers: {
          a: {
            overrides: [],
            label: { isShown: true, field: "n", format: "auto", color: "red" },
          },
          b: {
            overrides: [],
            label: { isShown: true, field: "n", format: "auto", color: "#ffff" },
          },
          c: {
            overrides: [],
            label: { isShown: true, field: "n", format: "auto", color: "123" },
          },
          d: {
            overrides: [],
            label: { isShown: true, field: "n", format: "auto", color: 42 },
          },
          e: {
            overrides: [],
            label: { isShown: true, field: "n", format: "auto", color: null },
          },
          f: { overrides: [], label: { isShown: true, field: "n", format: "auto" } },
        },
      });
      const layers = makePersistence().load().layers;
      expect(layers.a?.label).toEqual({
        isShown: true,
        field: "n",
        format: "auto",
        color: "red",
      });
      expect(layers.b?.label).toEqual({
        isShown: true,
        field: "n",
        format: "auto",
        color: "#ffff",
      });
      expect(layers.c?.label).toEqual({
        isShown: true,
        field: "n",
        format: "auto",
        color: "123",
      });
      expect(layers.d?.label).toEqual({
        isShown: true,
        field: "n",
        format: "auto",
        color: 42,
      });
      expect(layers.e?.label).toEqual({
        isShown: true,
        field: "n",
        format: "auto",
        color: null,
      });
      expect(layers.f?.label).toEqual({ isShown: true, field: "n", format: "auto" });
    });

    it("passes unknown label fields through (future dims, e.g. position)", () => {
      // The label parse is shape-tolerant on purpose: a field the running
      // code does not know yet (label position, …) rides the same record and
      // survives a round-trip, so a future reader finds it where the writer
      // left it. Field rules live in `coerceLabelFields`, not here.
      seedStorage({
        layers: {
          b: {
            overrides: [],
            label: { isShown: false, field: "n", position: "center" },
          },
        },
      });
      const rec = makePersistence().load();
      expect(rec.layers.b?.label).toMatchObject({ position: "center" });
    });
  });

  describe("fillValue / fillStyleMode", () => {
    it("rejects the pre-rename fillStyleMode literal (no compatibility migration)", () => {
      // The stored mode spelling changed ("ramp" → "value"), but the lead
      // chose to drop the migration branch entirely: a pre-rename record
      // reads with the mode treated as absent (no mode claim), and the value
      // config alone stays valid for the next write.
      seedStorage({
        layers: {
          a: {
            fillStyleMode: "ramp",
            fillValue: {
              field: "price",
              method: "quantile",
              classes: 5,
              scheme: "Reds",
            },
            overrides: ["fillValue", "fillStyleMode"],
          },
        },
      });
      const loaded = makePersistence().load().layers.a;
      // The mode segment is dropped (absent), so the mode falls back to the
      // derived "solid" default rather than claiming the renamed "value".
      // parseFillValue keeps the kindless shape (kind: undefined for numeric),
      // and the invalid mode marker is dropped from overrides with it.
      expect(loaded).toEqual({
        fillValue: {
          kind: undefined,
          field: "price",
          method: "quantile",
          classes: 5,
          scheme: "Reds",
        },
        overrides: ["fillValue"],
      });
    });

    it("accepts both mode literals", () => {
      for (const mode of ["solid", "value"] as const) {
        seedStorage({
          layers: { a: { fillStyleMode: mode, overrides: ["fillStyleMode"] } },
        });
        expect(makePersistence().load().layers.a).toEqual({
          fillStyleMode: mode,
          overrides: ["fillStyleMode"],
        });
      }
    });

    it("rejects a pre-rename mode literal on a bare fillStyleMode record", () => {
      seedStorage({
        layers: { a: { fillStyleMode: "ramp", overrides: ["fillStyleMode"] } },
      });
      // The renamed "value" is the only value-mode literal now; "ramp" reads
      // as an invalid mode (absent), so the record keeps no mode claim.
      // With the only marker invalid, the layer state has no overrides and no
      // label, so parseLayerState returns null — the layer reads absent.
      expect(makePersistence().load().layers.a).toBeUndefined();
    });

    it("never writes the old literal back", () => {
      // The write path stamps only "value" (or the derived solid) — "ramp" is
      // not a legal literal anymore, so no code path may emit it. The last
      // assertion checks the serialized record, so a field-level pass can't be
      // faked by some branch re-stamping "ramp" elsewhere in the record.
      seedStorage({
        layers: { a: { fillStyleMode: "value", overrides: ["fillStyleMode"] } },
      });
      const loaded = makePersistence().load();
      expect(loaded.layers.a?.fillStyleMode).toBe("value");

      vi.useFakeTimers();
      const save = spySave();
      const p = makePersistence();
      p.schedule({ layers: () => loaded.layers });
      flushLayerDoc(window.map);

      expect(lastRecord(save).layers.a?.fillStyleMode).toBe("value");
      expect(JSON.stringify(lastRecord(save))).not.toContain('"ramp"');
      save.mockRestore();
      vi.useRealTimers();
    });

    it("keeps a whitespace-padded field name verbatim", () => {
      // "  price  " is a different GeoJSON property from "price" (RFC 7946
      // section 3.2 with RFC 8259 section 4), so trimming it on read would
      // miss every feature after a reload — or read the other column when both
      // spellings exist. The reader checks for non-whitespace and stores the
      // key as it came.
      seedStorage({
        layers: {
          a: {
            fillValue: {
              field: "  price  ",
              method: "equal",
              classes: 3,
              scheme: "Reds",
            },
            overrides: ["fillValue"],
          },
        },
      });
      expect(makePersistence().load().layers.a).toEqual({
        fillValue: { field: "  price  ", method: "equal", classes: 3, scheme: "Reds" },
        overrides: ["fillValue"],
      });
    });

    it("carries a whitespace-padded field through the next write", () => {
      // The reader's verbatim key must reach storage untouched, or the next
      // reload would ask for a column that does not exist. The write rebuilds
      // the whole record from what storage holds, so the read-time key is what
      // the record is judged on.
      seedStorage({
        layers: {
          a: {
            fillValue: {
              field: "  price  ",
              method: "equal",
              classes: 3,
              scheme: "Reds",
            },
            overrides: ["fillValue"],
          },
        },
      });
      vi.useFakeTimers();
      const save = spySave();
      const p = makePersistence();
      p.schedule({
        layers: () => ({
          a: {
            fillValue: {
              field: "  price  ",
              method: "equal",
              classes: 3,
              scheme: "Reds",
            },
            overrides: ["fillValue"],
          },
        }),
      });

      vi.advanceTimersByTime(CONST.SAVE_DEBOUNCE_MS + 50);

      expect(lastRecord(save).layers.a?.fillValue?.field).toBe("  price  ");
      save.mockRestore();
      vi.useRealTimers();
    });

    it("strips an explicit numeric kind — absence is the same config", () => {
      // "numeric" is the default, so persisting it would add no information.
      // The reader drops it on the way in and the stored record keeps reading
      // "kindless = numeric", which is what an older writer produced.
      seedStorage({
        layers: {
          a: {
            fillValue: {
              kind: "numeric",
              field: "price",
              method: "equal",
              classes: 3,
              scheme: "Reds",
            },
            overrides: ["fillValue"],
          },
        },
      });
      const loaded = makePersistence().load().layers.a;
      expect(loaded).toEqual({
        fillValue: { field: "price", method: "equal", classes: 3, scheme: "Reds" },
        overrides: ["fillValue"],
      });
      expect(loaded!.fillValue!.kind).toBeUndefined();
    });

    it("drops a ramp whose kind this client cannot build", () => {
      // The categorical mode is a later batch. A record that asks for it (or
      // for any non-numeric spelling) must be dropped whole rather than
      // painted as a numeric ramp over category values.
      for (const kind of ["categorical", "linear", "", "NUMERIC", 5, null]) {
        seedStorage({
          layers: {
            a: {
              fillValue: {
                kind,
                field: "price",
                method: "equal",
                classes: 3,
                scheme: "Reds",
              },
              overrides: ["fillValue"],
            },
          },
        });
        expect(makePersistence().load().layers.a, JSON.stringify(kind)).toBeUndefined();
      }
    });

    it("drops a ramp config that misses a string field", () => {
      const bads = [
        { field: "", method: "equal", classes: 3, scheme: "Reds" },
        { field: "   ", method: "equal", classes: 3, scheme: "Reds" },
        { field: "price", method: "", classes: 3, scheme: "Reds" },
        { field: "price", method: "equal", classes: 3, scheme: "" },
        { method: "equal", classes: 3, scheme: "Reds" },
      ];
      for (const bad of bads) {
        seedStorage({
          layers: { a: { fillValue: bad, overrides: ["fillValue"] } },
        });
        // The marker has no surviving value, so the layer entry is dropped
        // rather than kept as an empty object.
        expect(makePersistence().load().layers.a, JSON.stringify(bad)).toBeUndefined();
      }
    });

    it("drops a class count outside the 2-9 bounds or that is not whole", () => {
      for (const classes of [1, 10, 0, -2, 3.5, Number.NaN]) {
        seedStorage({
          layers: {
            a: {
              fillValue: { field: "price", method: "equal", classes, scheme: "Reds" },
              overrides: ["fillValue"],
            },
          },
        });
        expect(makePersistence().load().layers.a, `classes=${classes}`).toBeUndefined();
      }
    });

    it("drops a ramp config that is not a plain object", () => {
      for (const bad of [null, undefined, "Reds", 7, [], [1, 2, 3]]) {
        seedStorage({
          layers: { a: { fillValue: bad, overrides: ["fillValue"] } },
        });
        expect(makePersistence().load().layers.a, JSON.stringify(bad)).toBeUndefined();
      }
    });

    it("accepts exactly the records the live validator accepts", () => {
      // The panel and the storage path must agree on what a ramp record is:
      // a record one accepts and the other drops would vanish on the next
      // reload, and one the panel rejects would never be offered in the
      // first place. `parseFillValue` delegates to the same predicate the
      // live intent write runs through, so the table is the contract.
      const cases: Array<[boolean, unknown]> = [
        [true, { field: "price", method: "equal", classes: 3, scheme: "Reds" }],
        [
          true,
          {
            field: "price",
            method: "quantile",
            classes: 9,
            scheme: "Reds",
            kind: "numeric",
          },
        ],
        [false, { field: "", method: "equal", classes: 3, scheme: "Reds" }],
        [false, { field: "   ", method: "equal", classes: 3, scheme: "Reds" }],
        [false, { field: "price", method: "", classes: 3, scheme: "Reds" }],
        [false, { field: "price", method: "equal", classes: 3, scheme: "" }],
        [false, { field: "price", method: "equal", classes: 1, scheme: "Reds" }],
        [false, { field: "price", method: "equal", classes: 10, scheme: "Reds" }],
        [false, { field: "price", method: "equal", classes: 3.5, scheme: "Reds" }],
        [false, { field: "price", method: "equal", scheme: "Reds" }],
        [false, { field: "price", method: "equal", classes: 3 }],
        [false, { field: "price", method: "equal", classes: 3, kind: "other" }],
        [false, "Reds"],
        [false, [1, 2, 3]],
        [false, null],
      ];
      for (const [ok, config] of cases) {
        expect(isValueConfig(config), JSON.stringify(config)).toBe(ok);
        seedStorage({
          layers: { a: { fillValue: config, overrides: ["fillValue"] } },
        });
        const loaded = makePersistence().load();
        expect(
          loaded !== null && loaded.layers.a !== undefined,
          JSON.stringify(config),
        ).toBe(ok);
      }
    });

    it("drops a fillStyleMode that is not one of the three literals", () => {
      for (const bad of [
        "RAMP",
        "linear",
        // The mode's pre-release spelling: the option is a stored choice now,
        // and a record from a build that offered it must not load as one.
        "feature",
        "",
        1,
        null,
        undefined,
        {},
      ]) {
        seedStorage({
          layers: { a: { fillStyleMode: bad, overrides: ["fillStyleMode"] } },
        });
        expect(makePersistence().load().layers.a, JSON.stringify(bad)).toBeUndefined();
      }
    });

    it("keeps the original-colors mode as a stored choice", () => {
      seedStorage({
        layers: { a: { fillStyleMode: "original", overrides: ["fillStyleMode"] } },
      });
      expect(makePersistence().load().layers.a).toEqual({
        fillStyleMode: "original",
        overrides: ["fillStyleMode"],
      });
    });

    it("parses each override independently — a bad ramp keeps the mode", () => {
      seedStorage({
        layers: {
          a: {
            fillStyleMode: "value",
            fillValue: { field: "", method: "equal", classes: 3, scheme: "Reds" },
            fillOpacity: 0.5,
            overrides: ["fillStyleMode", "fillValue", "fillOpacity"],
          },
        },
      });
      // Only the provenance markers whose value survives are kept, in the
      // declaration order of PARSE_OVERRIDE.
      expect(makePersistence().load().layers.a).toEqual({
        fillStyleMode: "value",
        fillOpacity: 0.5,
        overrides: ["fillOpacity", "fillStyleMode"],
      });
    });
  });

  // ── Embedded version key ────────────────────────────────────────

  describe("embedded version key", () => {
    it("ignores a version key inside the intent domain", () => {
      // The layer_doc record version is the one shape gate (see
      // core/layer/model/layerDoc/index.ts); the intent domain carries no version of
      // its own, so a stray key is just an unknown key and every dimension
      // still parses.
      seedStorage({
        version: 99,
        renamedNames: { a: "A2" },
        layers: { a: { isVisible: false, overrides: ["isVisible"] } },
      });
      expect(makePersistence().load()).toEqual({
        renamedNames: { a: "A2" },
        layers: { a: { isVisible: false, overrides: ["isVisible"] } },
      });
    });
  });

  // ── Provenance ──────────────────────────────────────────────────

  describe("layers (overrides)", () => {
    it("restores each dimension the user set, with its provenance", () => {
      seedStorage({
        layers: {
          a: { isVisible: false, overrides: ["isVisible"] },
          b: { isVisible: true, overrides: ["isVisible"] },
          c: { opacity: 0.5, overrides: ["opacity"] },
          d: { zoomRange: [3, 12], overrides: ["zoomRange"] },
          e: {
            isVisible: false,
            opacity: 0.4,
            zoomRange: [4, 10],
            overrides: ["isVisible", "opacity", "zoomRange"],
          },
        },
      });
      expect(makePersistence().load().layers).toEqual({
        a: { isVisible: false, overrides: ["isVisible"] },
        b: { isVisible: true, overrides: ["isVisible"] },
        c: { opacity: 0.5, overrides: ["opacity"] },
        d: { zoomRange: [3, 12], overrides: ["zoomRange"] },
        e: {
          isVisible: false,
          opacity: 0.4,
          zoomRange: [4, 10],
          overrides: ["isVisible", "opacity", "zoomRange"],
        },
      });
    });

    it("drops zoom ranges that are not two finite numbers in order", () => {
      seedStorage({
        layers: {
          a: { zoomRange: [12, 3], overrides: ["zoomRange"] },
          b: { zoomRange: [3], overrides: ["zoomRange"] },
          c: { zoomRange: [3, "12"], overrides: ["zoomRange"] },
          d: { zoomRange: [NaN, 12], overrides: ["zoomRange"] },
          e: { zoomRange: { min: 3, max: 12 }, overrides: ["zoomRange"] },
          f: { zoomRange: [0, 24], overrides: ["zoomRange"] },
          g: { zoomRange: [7, 7], overrides: ["zoomRange"] },
        },
      });
      expect(makePersistence().load().layers).toEqual({
        // The low end is allowed to equal the high end: a layer shown at one
        // zoom level only.
        f: { zoomRange: [0, 24], overrides: ["zoomRange"] },
        g: { zoomRange: [7, 7], overrides: ["zoomRange"] },
      });
    });

    it("drops a value that has no provenance", () => {
      // `visible: false` with an empty overrides list is a value the record
      // itself says was never chosen, so it is dropped: keeping it would hide a
      // layer the user never touched. An author's declared min_zoom / max_zoom
      // reaches the record the same way — as a value with no provenance — so the
      // declaration must never masquerade as a user's drag. The border axes
      // ride the same rule: an authored stroke with no provenance must stay a
      // declaration, never a user choice.
      seedStorage({
        layers: {
          a: { isVisible: false, overrides: [] },
          b: { isVisible: false },
          c: { opacity: 0.3 },
          d: { zoomRange: [3, 12], overrides: [] },
          e: { zoomRange: [3, 12] },
          f: { borderColor: "#ff0000" },
          g: { borderWeight: 3, overrides: [] },
          h: { borderColor: "#ff0000", overrides: [] },
          i: { borderWeight: 3 },
        },
      });
      expect(makePersistence().load().layers).toEqual({});
    });

    it("drops an override that has no valid value", () => {
      seedStorage({
        layers: {
          a: { overrides: ["isVisible"] },
          b: { isVisible: "yes", overrides: ["isVisible"] },
          c: { opacity: 0.5, overrides: ["opacity"] },
          d: { overrides: ["zoomRange"] },
          e: { zoomRange: [12, 3], overrides: ["zoomRange"] },
        },
      });
      // a, b, d and e claim a choice the record cannot honor, so they are
      // dropped entirely; c keeps its value and its provenance.
      expect(makePersistence().load().layers).toEqual({
        c: { opacity: 0.5, overrides: ["opacity"] },
      });
    });

    it("drops opacity values outside the valid range", () => {
      seedStorage({
        layers: {
          a: { opacity: 2, overrides: ["opacity"] },
          b: { opacity: -0.1, overrides: ["opacity"] },
          c: { opacity: "high", overrides: ["opacity"] },
          d: { opacity: 0.5, overrides: ["opacity"] },
          e: { opacity: NaN, overrides: ["opacity"] },
        },
      });
      expect(makePersistence().load().layers).toEqual({
        d: { opacity: 0.5, overrides: ["opacity"] },
      });
    });

    it("restores a border color and width with their provenance", () => {
      // The border dimensions ride the same value-plus-provenance rule as the
      // rest: a stored stroke without an override is an author default, and
      // reading it back as a user choice would repaint a layer nobody touched.
      seedStorage({
        layers: {
          a: { borderColor: "#ff0000", overrides: ["borderColor"] },
          b: { borderWeight: 3.5, overrides: ["borderWeight"] },
          c: {
            borderColor: "#00ff00",
            borderWeight: 6,
            overrides: ["borderColor", "borderWeight"],
          },
        },
      });
      expect(makePersistence().load().layers).toEqual({
        a: { borderColor: "#ff0000", overrides: ["borderColor"] },
        b: { borderWeight: 3.5, overrides: ["borderWeight"] },
        c: {
          borderColor: "#00ff00",
          borderWeight: 6,
          overrides: ["borderColor", "borderWeight"],
        },
      });
    });

    it("keeps the fill color and opacity the user set, with provenance", () => {
      seedStorage({
        layers: {
          a: { fillColor: "#ff0000", overrides: ["fillColor"] },
          b: { fillOpacity: 0.4, overrides: ["fillOpacity"] },
          c: {
            fillColor: "#00ff00",
            fillOpacity: 0.6,
            overrides: ["fillColor", "fillOpacity"],
          },
        },
      });
      expect(makePersistence().load().layers).toEqual({
        a: { fillColor: "#ff0000", overrides: ["fillColor"] },
        b: { fillOpacity: 0.4, overrides: ["fillOpacity"] },
        c: {
          fillColor: "#00ff00",
          fillOpacity: 0.6,
          overrides: ["fillColor", "fillOpacity"],
        },
      });
    });

    it("keeps the icon color the user set, with provenance", () => {
      // The icon color rides the same value-plus-provenance rule as the
      // border/fill dimensions: only a value WITH an override is a user
      // choice; a bare iconColor is an author default and stays untouched.
      seedStorage({
        layers: {
          a: { iconColor: "#ff0000", overrides: ["iconColor"] },
          b: { iconColor: "#12abef", overrides: ["iconColor"] },
        },
      });
      expect(makePersistence().load().layers).toEqual({
        a: { iconColor: "#ff0000", overrides: ["iconColor"] },
        b: { iconColor: "#12abef", overrides: ["iconColor"] },
      });
    });

    it("drops an invalid icon color that the swatch could not display", () => {
      // line 195 mode: isHexColor false -> null (corrupt entry must not leak).
      seedStorage({
        layers: {
          a: { iconColor: "red", overrides: ["iconColor"] },
          b: { iconColor: "#1234567", overrides: ["iconColor"] },
          c: { iconColor: "#fff", overrides: ["iconColor"] },
        },
      });
      expect(makePersistence().load().layers).toEqual({
        c: { iconColor: "#ffffff", overrides: ["iconColor"] },
      });
    });

    it("keeps the glyph opacity the user set, with provenance", () => {
      // The opacity rides the same value-plus-provenance rule as the color:
      // only a value WITH an override is a user choice.
      seedStorage({
        layers: {
          a: { iconColorOpacity: 40, overrides: ["iconColorOpacity"] },
          b: { iconColorOpacity: 100, overrides: ["iconColorOpacity"] },
        },
      });
      expect(makePersistence().load().layers).toEqual({
        a: { iconColorOpacity: 40, overrides: ["iconColorOpacity"] },
        b: { iconColorOpacity: 100, overrides: ["iconColorOpacity"] },
      });
    });

    it("drops an invalid glyph opacity that the number field could not display", () => {
      // line 195 arm: out-of-range / non-integer / non-number -> null.
      seedStorage({
        layers: {
          a: { iconColorOpacity: 150, overrides: ["iconColorOpacity"] },
          b: { iconColorOpacity: -5, overrides: ["iconColorOpacity"] },
          c: { iconColorOpacity: 50.5, overrides: ["iconColorOpacity"] },
          d: { iconColorOpacity: "40", overrides: ["iconColorOpacity"] },
          e: { iconColorOpacity: NaN, overrides: ["iconColorOpacity"] },
        },
      });
      expect(makePersistence().load().layers).toEqual({});
    });

    it("keeps the marker chassis hex the user set, with provenance", () => {
      // The chassis rides the same value-plus-provenance rule as the icon
      // color: only a value WITH an override is a user choice; a bare
      // markerColor is an author default and stays untouched.
      seedStorage({
        layers: {
          a: { markerColor: "#38aadd", overrides: ["markerColor"] },
          b: { markerColor: "#d63e2a", overrides: ["markerColor"] },
        },
      });
      expect(makePersistence().load().layers).toEqual({
        a: { markerColor: "#38aadd", overrides: ["markerColor"] },
        b: { markerColor: "#d63e2a", overrides: ["markerColor"] },
      });
    });

    it("drops an invalid marker chassis hex that the swatch could not display", () => {
      // isHexColor false -> null (corrupt entry must not leak).
      seedStorage({
        layers: {
          a: { markerColor: "red", overrides: ["markerColor"] },
          b: { markerColor: "#1234567", overrides: ["markerColor"] },
          c: { markerColor: "#fff", overrides: ["markerColor"] },
          d: { markerColor: "#38AADD", overrides: ["markerColor"] },
        },
      });
      expect(makePersistence().load().layers).toEqual({
        c: { markerColor: "#ffffff", overrides: ["markerColor"] },
        d: { markerColor: "#38AADD", overrides: ["markerColor"] },
      });
    });

    it("keeps the marker chassis opacity the user set, with provenance", () => {
      // The opacity rides the same value-plus-provenance rule as the color:
      // only a value WITH an override is a user choice.
      seedStorage({
        layers: {
          a: { markerColorOpacity: 40, overrides: ["markerColorOpacity"] },
          b: { markerColorOpacity: 100, overrides: ["markerColorOpacity"] },
        },
      });
      expect(makePersistence().load().layers).toEqual({
        a: { markerColorOpacity: 40, overrides: ["markerColorOpacity"] },
        b: { markerColorOpacity: 100, overrides: ["markerColorOpacity"] },
      });
    });

    it("drops an invalid marker chassis opacity that the number field could not display", () => {
      // out-of-range / non-integer / non-number -> null.
      seedStorage({
        layers: {
          a: { markerColorOpacity: 150, overrides: ["markerColorOpacity"] },
          b: { markerColorOpacity: -5, overrides: ["markerColorOpacity"] },
          c: { markerColorOpacity: 50.5, overrides: ["markerColorOpacity"] },
          d: { markerColorOpacity: "40", overrides: ["markerColorOpacity"] },
          e: { markerColorOpacity: NaN, overrides: ["markerColorOpacity"] },
        },
      });
      expect(makePersistence().load().layers).toEqual({});
    });

    it("drops border values the UI could not display", () => {
      // A corrupt entry must not leak into <input type=color> nor ask for a
      // width outside the shared bounds: both validators fail closed, and a
      // dimension that loses its value drops its provenance with it. c and d
      // are 4 and 5 hex digits — legal-looking, but no input type=color accepts
      // anything but 3 or 6.
      seedStorage({
        layers: {
          a: { borderColor: "red", overrides: ["borderColor"] },
          b: { borderColor: "#1234567", overrides: ["borderColor"] },
          c: { borderColor: "#aabb", overrides: ["borderColor"] },
          d: { borderColor: "#aaabb", overrides: ["borderColor"] },
          e: { borderColor: 42, overrides: ["borderColor"] },
          f: { borderColor: "#a1b", overrides: ["borderColor"] },
          g: { borderWeight: 99, overrides: ["borderWeight"] },
          h: { borderWeight: -1, overrides: ["borderWeight"] },
          i: { borderWeight: NaN, overrides: ["borderWeight"] },
          j: { borderWeight: "3", overrides: ["borderWeight"] },
          k: { borderWeight: 0.5, overrides: ["borderWeight"] },
          l: { borderWeight: 10, overrides: ["borderWeight"] },
        },
      });
      expect(makePersistence().load().layers).toEqual({
        // #a1b is a valid short hex, so it survives — expanded to #rrggbb,
        // which is what <input type=color> accepts.
        f: { borderColor: "#aa11bb", overrides: ["borderColor"] },
        k: { borderWeight: 0.5, overrides: ["borderWeight"] },
        // The upper bound is inclusive: the field's own max.
        l: { borderWeight: 10, overrides: ["borderWeight"] },
      });
    });

    it("drops fill colors that are not #rgb or #rrggbb hex", () => {
      seedStorage({
        layers: {
          a: { fillColor: "red", overrides: ["fillColor"] },
          b: { fillColor: "#ff00", overrides: ["fillColor"] },
          c: { fillColor: 42, overrides: ["fillColor"] },
          d: { fillColor: "#123456", overrides: ["fillColor"] },
          e: { fillColor: "#fff", overrides: ["fillColor"] },
        },
      });
      // a, b and c cannot feed <input type=color>; d and e are valid hex, and
      // e is short-form — read back in its expanded form.
      expect(makePersistence().load().layers).toEqual({
        d: { fillColor: "#123456", overrides: ["fillColor"] },
        e: { fillColor: "#ffffff", overrides: ["fillColor"] },
      });
    });

    it("expands #rgb to #rrggbb on fill and border, so #fff and #ffffff round-trip equal", () => {
      // <input type=color> only accepts #rrggbb, and Python-authored defaults are
      // frequently short hex. The panel must see the long form regardless of the
      // shape on disk, so the two spellings collapse to the same stored value.
      seedStorage({
        layers: {
          a: { fillColor: "#f00", overrides: ["fillColor"] },
          b: { borderColor: "#0f0", overrides: ["borderColor"] },
          c: {
            fillColor: "#f0f",
            borderColor: "#00f",
            overrides: ["fillColor", "borderColor"],
          },
        },
      });
      expect(makePersistence().load().layers).toEqual({
        a: { fillColor: "#ff0000", overrides: ["fillColor"] },
        b: { borderColor: "#00ff00", overrides: ["borderColor"] },
        c: {
          fillColor: "#ff00ff",
          borderColor: "#0000ff",
          overrides: ["fillColor", "borderColor"],
        },
      });
    });

    it("drops fill opacities outside the valid range", () => {
      seedStorage({
        layers: {
          a: { fillOpacity: 2, overrides: ["fillOpacity"] },
          b: { fillOpacity: -0.1, overrides: ["fillOpacity"] },
          c: { fillOpacity: "high", overrides: ["fillOpacity"] },
          d: { fillOpacity: NaN, overrides: ["fillOpacity"] },
          e: { fillOpacity: 0.5, overrides: ["fillOpacity"] },
        },
      });
      expect(makePersistence().load().layers).toEqual({
        e: { fillOpacity: 0.5, overrides: ["fillOpacity"] },
      });
    });

    it("keeps sizes inside the shared bounds, rounding, and drops the rest", () => {
      // A corrupt entry must not silently resize the layer: out of bounds and
      // non-numeric values are dropped with their provenance marker, and a
      // fractional value is rounded because the field steps by one.
      seedStorage({
        layers: {
          a: { size: 30, overrides: ["size"] },
          b: { size: 30.6, overrides: ["size"] },
          c: { size: 1, overrides: ["size"] },
          d: { size: 64, overrides: ["size"] },
          e: { size: 0, overrides: ["size"] },
          f: { size: -5, overrides: ["size"] },
          g: { size: 65, overrides: ["size"] },
          h: { size: "30", overrides: ["size"] },
          // JSON.stringify turns a non-finite value into null on disk, so these
          // two exercise the non-number branch: either way they cannot resize.
          i: { size: NaN, overrides: ["size"] },
          j: { size: Infinity, overrides: ["size"] },
          k: { size: { px: 30 }, overrides: ["size"] },
          l: { size: 30, borderColor: "#abcdef", overrides: ["size", "borderColor"] },
        },
      });
      expect(makePersistence().load().layers).toEqual({
        a: { size: 30, overrides: ["size"] },
        b: { size: 31, overrides: ["size"] },
        c: { size: 1, overrides: ["size"] },
        d: { size: 64, overrides: ["size"] },
        // Provenance is recorded in the dimension registry's own order, not the
        // seeded one.
        l: { size: 30, borderColor: "#abcdef", overrides: ["borderColor", "size"] },
      });
    });

    it("restores an icon override and drops a malformed one", () => {
      seedStorage({
        layers: {
          a: { icon: { kind: "glyph", value: "map-pin" }, overrides: ["icon"] },
          b: { icon: { kind: "glyph", value: 42 }, overrides: ["icon"] },
          c: { icon: { kind: "ramp" }, overrides: ["icon"] },
          d: { icon: "map-pin", overrides: ["icon"] },
          e: { icon: null, overrides: ["icon"] },
          f: { icon: { kind: "glyph", value: "star" }, overrides: ["icon", "icon"] },
        },
      });
      expect(makePersistence().load().layers).toEqual({
        a: { icon: { kind: "glyph", value: "map-pin" }, overrides: ["icon"] },
        f: { icon: { kind: "glyph", value: "star" }, overrides: ["icon"] },
      });
    });
    it("keeps a url icon source that passes the whitelist and drops one that fails it", () => {
      // Per-kind validation (PR #1228): a url icon is validated by the SAME
      // isAllowedIconUrl the renderer uses, so a non-whitelisted value never
      // persists and can never reach an <img src> from storage.
      seedStorage({
        layers: {
          a: {
            icon: { kind: "url", value: "https://example.com/pin.png" },
            overrides: ["icon"],
          },
          b: {
            icon: { kind: "url", value: "data:text/html,<script>" },
            overrides: ["icon"],
          },
          c: {
            icon: { kind: "url", value: "javascript:alert(1)" },
            overrides: ["icon"],
          },
        },
      });
      expect(makePersistence().load().layers).toEqual({
        a: {
          icon: { kind: "url", value: "https://example.com/pin.png" },
          overrides: ["icon"],
        },
      });
    });
    it("keeps a divicon-class icon whose shape is whitelisted and drops an unknown shape", () => {
      // Per-kind validation: the persisted value is the SHAPE KEY, gated by
      // the className whitelist. An unknown shape drops the whole intent (the
      // author icon stays), never misapplied as another source.
      seedStorage({
        layers: {
          a: { icon: { kind: "divicon-class", value: "square" }, overrides: ["icon"] },
          b: {
            icon: { kind: "divicon-class", value: "not-a-shape" },
            overrides: ["icon"],
          },
        },
      });
      expect(makePersistence().load().layers).toEqual({
        a: { icon: { kind: "divicon-class", value: "square" }, overrides: ["icon"] },
      });
    });
    it("drops a fill override whose value fails validation", () => {
      seedStorage({
        layers: {
          a: { fillColor: "not-a-color", overrides: ["fillColor"] },
          b: {
            fillColor: "#abcdef",
            fillOpacity: 3,
            overrides: ["fillColor", "fillOpacity"],
          },
          c: {
            isVisible: false,
            fillColor: "x",
            overrides: ["isVisible", "fillColor"],
          },
        },
      });
      expect(makePersistence().load().layers).toEqual({
        b: { fillColor: "#abcdef", overrides: ["fillColor"] },
        c: { isVisible: false, overrides: ["isVisible"] },
      });
    });

    it("drops an entry that loses every dimension to validation", () => {
      // One bad dimension must not sink the good one: a and b survive, c does
      // not, so the record cannot keep provenance for a value it lost.
      seedStorage({
        layers: {
          a: { isVisible: false, opacity: 2, overrides: ["isVisible", "opacity"] },
          b: { isVisible: true, opacity: 0.4, overrides: ["isVisible", "opacity"] },
          c: { opacity: 2, overrides: ["opacity"] },
        },
      });
      expect(makePersistence().load().layers).toEqual({
        a: { isVisible: false, overrides: ["isVisible"] },
        b: { isVisible: true, opacity: 0.4, overrides: ["isVisible", "opacity"] },
      });
    });

    it("deduplicates a repeated override", () => {
      seedStorage({
        layers: {
          a: { isVisible: false, overrides: ["isVisible", "isVisible", "opacity"] },
        },
      });
      expect(makePersistence().load().layers).toEqual({
        a: { isVisible: false, overrides: ["isVisible"] },
      });
    });

    it("keeps declarations and derived state out of the record", () => {
      // A zoom range is intent only after the user has moved the handles: with
      // provenance the value is kept, without it (the author's declaration) it
      // is discarded, and an override with no valid value drops the whole entry.
      // The record has no top-level place for a policy either, which is what
      // keeps a policy from being able to write over a user's intent.
      seedStorage({
        zoomRange: { min: 3, max: 12 },
        effectiveShown: { a: false },
        layers: {
          a: {
            isVisible: false,
            overrides: ["isVisible"],
            zoomRange: { min: 3, max: 12 },
          },
          b: { zoomRange: [3, 12], overrides: [] },
          c: { isVisible: false, overrides: ["zoomRange"] },
        },
      });
      const record = makePersistence().load();

      expect(record.layers.a).toEqual({ isVisible: false, overrides: ["isVisible"] });
      expect(record.layers.b).toBeUndefined();
      expect(record.layers.c).toBeUndefined();
      expect((record as Record<string, unknown>).zoomRange).toBeUndefined();
      expect((record as Record<string, unknown>).effectiveShown).toBeUndefined();
    });

    it("drops a layer entry that is not an object", () => {
      seedStorage({ layers: { a: ["array"], b: null, c: "text" } });
      expect(makePersistence().load().layers).toEqual({});
    });

    it("drops a non-string renamed name but keeps the valid ones", () => {
      // One corrupt entry must not take the whole section down with it.
      seedStorage({ renamedNames: { good: "Good", bad: 42 }, layers: {} });
      expect(makePersistence().load().renamedNames).toEqual({ good: "Good" });
    });
  });

  // ── Write ───────────────────────────────────────────────────────

  describe("schedule", () => {
    it("returns without a patch when nothing live or stored is declared", () => {
      vi.useFakeTimers();
      const save = spySave();
      const p = makePersistence();
      // No dimension supplied means no path to write: no patch is queued, so
      // the debounce has nothing to flush.
      p.schedule({});
      vi.advanceTimersByTime(CONST.SAVE_DEBOUNCE_MS + 50);
      expect(save).not.toHaveBeenCalled();
      save.mockRestore();
      vi.useRealTimers();
    });

    it("skips the rename path while applying the layer paths", () => {
      vi.useFakeTimers();
      const save = spySave();
      const p = makePersistence();
      // One call declares both segments: the path loop sees the rename path
      // first and must leave it to the renamedNames branch it already wrote.
      p.schedule({
        renamedNames: () => ({ a: "A" }),
        layers: () => ({ a: { isVisible: false, overrides: ["isVisible"] } }),
      });
      vi.advanceTimersByTime(CONST.SAVE_DEBOUNCE_MS + 50);
      expect(save).toHaveBeenCalledTimes(1);
      expect(lastRecord(save)).toEqual({
        renamedNames: { a: "A" },
        layers: { a: { isVisible: false, overrides: ["isVisible"] } },
      });
      save.mockRestore();
      vi.useRealTimers();
    });

    it("debounces rapid writes into one record of the last state", () => {
      vi.useFakeTimers();
      const save = spySave();
      const p = makePersistence();
      p.schedule({ renamedNames: () => ({ a: "A" }) });
      p.schedule({ renamedNames: () => ({ a: "B" }) });
      p.schedule({ renamedNames: () => ({ a: "C" }) });
      expect(save).not.toHaveBeenCalled();

      vi.advanceTimersByTime(CONST.SAVE_DEBOUNCE_MS + 50);

      // The last getter wins -- it reads the live names, not the names at the
      // first call of the batch.
      expect(save).toHaveBeenCalledTimes(1);
      expect(lastRecord(save).renamedNames).toEqual({ a: "C" });
      save.mockRestore();
      vi.useRealTimers();
    });

    it("merges dimensions scheduled separately into one record", () => {
      vi.useFakeTimers();
      const save = spySave();
      const p = makePersistence();
      p.schedule({
        layers: () => ({ a: { isVisible: false, overrides: ["isVisible"] } }),
      });
      p.schedule({ renamedNames: () => ({ a: "A" }) });

      vi.advanceTimersByTime(CONST.SAVE_DEBOUNCE_MS + 50);

      // Three schedules, one write: there is a single timer for the whole
      // record, so no dimension needs its own debounce bookkeeping. The
      // legacy `annotations` segment no longer exists.
      expect(save).toHaveBeenCalledTimes(1);
      expect(lastRecord(save)).toEqual({
        renamedNames: { a: "A" },
        layers: { a: { isVisible: false, overrides: ["isVisible"] } },
      });
      save.mockRestore();
      vi.useRealTimers();
    });

    it("leaves a dimension alone when it is not scheduled", () => {
      // One record means one write must not be able to reset a dimension the
      // caller never touched -- a rename must not be able to reset a stored
      // layer config the caller never read.
      seedStorage({
        renamedNames: { a: "A" },
        layers: { a: { isVisible: false, overrides: ["isVisible"] } },
      });
      vi.useFakeTimers();
      const save = spySave();
      const p = makePersistence();
      p.schedule({ renamedNames: () => ({ a: "B" }) });

      vi.advanceTimersByTime(CONST.SAVE_DEBOUNCE_MS + 50);

      expect(lastRecord(save)).toEqual({
        renamedNames: { a: "B" },
        layers: { a: { isVisible: false, overrides: ["isVisible"] } },
      });
      save.mockRestore();
      vi.useRealTimers();
    });

    it("never writes the filter slot another owner keeps on the same layer", () => {
      // The filter runtime owns layers[id].filter: this projection declares only
      // its own dimensions, so a filter slot in the live state is not a write
      // and the stored slot survives untouched.
      const stored: NonNullable<LayerFilter> = {
        kind: "atom",
        field: "score",
        op: "between",
        range: [10, 50],
      };
      const live: NonNullable<LayerFilter> = {
        kind: "atom",
        field: "score",
        op: "between",
        range: [20, 80],
      };
      seedStorage({
        layers: {
          a: { overrides: [], filter: { generic: { value: stored, owned: true } } },
        },
      });
      vi.useFakeTimers();
      const save = spySave();
      const p = makePersistence();
      p.schedule({
        layers: () => ({
          a: { overrides: [], filter: { generic: { value: live, owned: true } } },
        }),
      });

      vi.advanceTimersByTime(CONST.SAVE_DEBOUNCE_MS + 50);

      expect(lastRecord(save).layers.a?.filter).toEqual({
        generic: { value: stored, owned: true },
      });
      save.mockRestore();
      vi.useRealTimers();
    });

    it("carries a dimension another owner wrote on the same layer entry", () => {
      // The intent codec keeps dimensions it does not own verbatim (a future
      // other owner on layers[id]). This projection is authoritative for
      // LayerControl's dimensions only: a rename write, and a live layers
      // projection that dropped the id, must both carry the opaque dimension.
      seedStorage({
        layers: {
          a: { overrides: [], futureDimension: "kept" },
          b: { futureDimension: 7 },
        },
      });
      vi.useFakeTimers();
      const save = spySave();
      const p = makePersistence();
      p.schedule({ renamedNames: () => ({ a: "A" }) });

      vi.advanceTimersByTime(CONST.SAVE_DEBOUNCE_MS + 50);

      // The rename write declares only renamedNames: a dimension another owner
      // wrote stays byte-identical instead of being re-projected.
      expect(lastRecord(save).layers.a).toEqual({
        overrides: [],
        futureDimension: "kept",
      });
      expect(lastRecord(save).layers.b).toEqual({ futureDimension: 7 });

      p.schedule({ layers: () => ({}) });
      vi.advanceTimersByTime(CONST.SAVE_DEBOUNCE_MS + 50);
      expect(lastRecord(save).layers).toEqual({
        a: { futureDimension: "kept" },
        b: { futureDimension: 7 },
      });
      save.mockRestore();
      vi.useRealTimers();
    });

    it("isolates a second instance's overlapping write and keeps disjoint ones", () => {
      // Two LayerPersistence instances are two owners of the intent domain.
      // The first claimed renamedNames, so the second's write of the same path
      // is isolated; its write of a different path still lands.
      vi.useFakeTimers();
      const save = spySave();
      const first = makePersistence();
      const second = makePersistence();
      first.schedule({ renamedNames: () => ({ a: "A" }) });
      second.schedule({ renamedNames: () => ({ a: "B" }) });
      second.schedule({
        layers: () => ({ b: { isVisible: false, overrides: ["isVisible"] } }),
      });
      flushLayerDoc(window.map);
      expect(lastRecord(save).renamedNames).toEqual({ a: "A" });
      expect(lastRecord(save).layers.b).toEqual({
        isVisible: false,
        overrides: ["isVisible"],
      });
      save.mockRestore();
      vi.useRealTimers();
    });

    it("a remount after dispose can write the paths the previous projection owned", () => {
      // Teardown releases the projection's intent handle; a later mount on the
      // same map must own the same paths again instead of colliding with a
      // released-but-still-owning writer.
      vi.useFakeTimers();
      const save = spySave();
      const first = makePersistence();
      first.schedule({ renamedNames: () => ({ a: "A" }) });
      flushLayerDoc(window.map);
      first.dispose();

      const second = makePersistence();
      second.schedule({ renamedNames: () => ({ a: "B" }) });
      flushLayerDoc(window.map);

      expect(lastRecord(save).renamedNames).toEqual({ a: "B" });
      save.mockRestore();
      vi.useRealTimers();
    });

    it("writes the whole record to the single key", () => {
      vi.useFakeTimers();
      const save = spySave();
      const p = makePersistence();
      p.schedule({
        layers: () => ({ a: { isVisible: false, overrides: ["isVisible"] } }),
      });

      vi.advanceTimersByTime(CONST.SAVE_DEBOUNCE_MS + 50);

      expect(save).toHaveBeenCalledWith(
        CONST.STORAGE.KEY,
        expect.objectContaining({
          version: 2,
          intent: expect.any(Object),
        }),
        "LayerDoc",
      );
      save.mockRestore();
      vi.useRealTimers();
    });

    it("leaves a short-hex color on disk verbatim after a write that never touches layers", () => {
      // A path-scoped write touches only the dimensions it declared: the
      // rename below never re-projects the layer entries, so stored values a
      // read would normalize keep their exact bytes on disk.
      seedStorage({
        layers: {
          a: {
            fillColor: "#f00",
            borderColor: "#0f0",
            overrides: ["fillColor", "borderColor"],
          },
        },
      });
      vi.useFakeTimers();
      const save = spySave();
      const p = makePersistence();
      p.schedule({ renamedNames: () => ({}) });

      vi.advanceTimersByTime(CONST.SAVE_DEBOUNCE_MS + 50);

      expect(lastRecord(save).layers.a).toEqual({
        fillColor: "#f00",
        borderColor: "#0f0",
        overrides: ["fillColor", "borderColor"],
      });
      save.mockRestore();
      vi.useRealTimers();
    });

    it("is a no-op when nothing is scheduled", () => {
      const save = spySave();
      flushLayerDoc(window.map);
      expect(save).not.toHaveBeenCalled();
      save.mockRestore();
      vi.useRealTimers();
    });
  });

  describe("flushLayerDoc", () => {
    it("commits the pending record immediately", () => {
      vi.useFakeTimers();
      const save = spySave();
      const p = makePersistence();
      p.schedule({
        layers: () => ({ a: { isVisible: false, overrides: ["isVisible"] } }),
      });

      flushLayerDoc(window.map);
      expect(save).toHaveBeenCalledTimes(1);
      // Only the scheduled dimensions are written; an unscheduled segment is
      // not re-stamped with a default.
      expect(lastRecord(save)).toEqual({
        layers: { a: { isVisible: false, overrides: ["isVisible"] } },
      });

      // The write is consumed, so advancing writes nothing else.
      vi.advanceTimersByTime(CONST.SAVE_DEBOUNCE_MS + 50);
      expect(save).toHaveBeenCalledTimes(1);
      save.mockRestore();
      vi.useRealTimers();
    });

    it("rebuilds the record at flush time, not at schedule time", () => {
      vi.useFakeTimers();
      const save = spySave();
      const layers: Record<string, unknown> = {
        a: { isVisible: false, overrides: ["isVisible"] },
      };
      const p = makePersistence();
      p.schedule({ layers: () => layers as Record<string, any> });

      layers.a = { isVisible: true, overrides: ["isVisible"] };
      flushLayerDoc(window.map);
      expect(lastRecord(save).layers).toEqual({
        a: { isVisible: true, overrides: ["isVisible"] },
      });
      save.mockRestore();
      vi.useRealTimers();
    });
  });

  describe("folder layout storage independence", () => {
    it("does not read a v1 folder order from the control record", () => {
      // The v2 layout lives under its OWN storage key; the LayerControl
      // record must not carry (or leak) the old folderOrder field.
      seedStorage({
        folderOrder: { version: 1, sections: { overlay: ["a"] } },
      });
      const record = makePersistence().load() as Record<string, unknown>;
      expect(record.folderOrder).toBeUndefined();
    });

    it("does not invent a folderOrder when the live state has none", () => {
      seedStorage({});
      const record = makePersistence().load();
      expect(record).not.toHaveProperty("folderOrder");
    });
  });
});

describe("borderStyleMode value domain", () => {
  // The border mode is a closed domain (solid / value / original). The parser
  // must keep a legal literal and drop anything else — a corrupt stored value
  // cannot leak a broken border mode through provenance.
  it("accepts solid / value / original borderStyleMode literals", () => {
    for (const mode of [
      STYLE_MODE.SOLID,
      STYLE_MODE.VALUE,
      STYLE_MODE.ORIGINAL,
    ] as const) {
      seedStorage({
        layers: { a: { borderStyleMode: mode, overrides: ["borderStyleMode"] } },
      });
      expect(makePersistence().load().layers.a).toEqual({
        borderStyleMode: mode,
        overrides: ["borderStyleMode"],
      });
    }
  });

  it("drops a borderStyleMode outside the domain rather than leaking it", () => {
    // The parser returns null for a bad literal and the marker is dropped
    // with it; with only that marker invalid the layer has no overrides and
    // reads absent — same contract as the fillStyleMode "ramp" case.
    seedStorage({
      layers: { a: { borderStyleMode: "ramp", overrides: ["borderStyleMode"] } },
    });
    expect(makePersistence().load().layers.a).toBeUndefined();
  });
});

describe("borderValue parse", () => {
  // The border's value config rides the same parseFillValue path as the
  // fill's (one predicate, one shape) — but the PARSE_OVERRIDE key is its
  // own arrow, so a borderValue record must be exercised on its own to
  // prove the key is wired. The fillValue suite owns the shared validator's
  // edge cases; this block proves the border key dispatches to it.
  it("keeps a legal numeric borderValue record", () => {
    seedStorage({
      layers: {
        a: {
          borderValue: {
            field: "count",
            method: "quantile",
            classes: 5,
            scheme: "Reds",
          },
          overrides: ["borderValue"],
        },
      },
    });
    const loaded = makePersistence().load().layers.a;
    expect(loaded).toEqual({
      borderValue: {
        kind: undefined,
        field: "count",
        method: "quantile",
        classes: 5,
        scheme: "Reds",
      },
      overrides: ["borderValue"],
    });
  });

  it("drops a borderValue outside the shared validator's domain", () => {
    for (const bad of [
      { field: "", method: "equal", classes: 3, scheme: "Reds" },
      { field: "count", method: "equal", classes: 1, scheme: "Reds" },
      { field: "count", method: "equal", classes: 3, scheme: "" },
      "Reds",
      null,
    ]) {
      seedStorage({
        layers: { a: { borderValue: bad, overrides: ["borderValue"] } },
      });
      expect(makePersistence().load().layers.a, JSON.stringify(bad)).toBeUndefined();
    }
  });
});

describe("no legacy fillMode alias (compat surface removed)", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.useRealTimers();
    window.CONFIG = { ...window.CONFIG, name: "LayerControl" };
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
    window.localStorage.clear();
  });

  it("ignores a record that carries only the old fillMode key", () => {
    seedStorage({
      layers: {
        a: { fillMode: STYLE_MODE.VALUE, overrides: ["fillMode"] },
      },
    });
    const loaded = makePersistence().load();
    // No compat read: one key, one spelling. The legacy key is dropped and
    // the layer entry loses all its dimensions with it.
    expect(loaded.layers.a).toBeUndefined();
  });

  it("drops a record without the layer_doc version marker (no migration)", () => {
    // A raw shape without the record's {version: 2} marker is discarded whole
    // by readLayerDoc before the intent parser runs: no version dispatch,
    // no field migration, no second read path.
    window.localStorage.setItem(
      CONST.STORAGE.KEY,
      JSON.stringify({
        layers: {
          a: { fillStyleMode: STYLE_MODE.VALUE, overrides: ["fillStyleMode"] },
        },
      }),
    );
    const loaded = makePersistence().load();
    expect(loaded.layers).toEqual({});
    expect(loaded.renamedNames).toEqual({});
  });

  it("the old key is gone from production code (guard)", () => {
    // --check-legacy-alias asserts the literal appears nowhere in code: the
    // compat definition itself must not come back.
    const { failing, sites } = legacyAliasCheck(REPO_ROOT);
    expect(failing).toBe(false);
    expect(sites.filter(s => s.fatal)).toHaveLength(0);
  });

  it("drops an unknown-kind icon intent (not glyph/url/divicon-class)", () => {
    // Per-kind validation: the parser only recognises the three icon kinds.
    // An unknown kind (e.g. "ramp") passes isIconIntent (a known kind string)
    // but fails every per-kind gate and must drop the whole intent — it can
    // never reach a renderer that would misinterpret it as another source.
    seedStorage({
      layers: {
        a: { icon: { kind: "ramp", value: "x" }, overrides: ["icon"] },
      },
    });
    expect(makePersistence().load().layers).toEqual({});
  });
  it("drops a divicon-class icon whose value is null (non-string)", () => {
    // divIconClassNameOf(non-string) returns null → the intent is dropped.
    seedStorage({
      layers: {
        a: { icon: { kind: "divicon-class", value: null }, overrides: ["icon"] },
      },
    });
    expect(makePersistence().load().layers).toEqual({});
  });

  it("drops a glyph icon whose value passes isIconIntent but fails glyph syntax", () => {
    // Line 229 false path: kind=glyph reaches the per-kind gate, but the
    // value is a string that fails isGlyphSyntax (bad characters) -> null.
    seedStorage({
      layers: {
        a: { icon: { kind: "glyph", value: "!!bad!!" }, overrides: ["icon"] },
      },
    });
    expect(makePersistence().load().layers).toEqual({});
  });

  describe("persistence coverage edges", () => {
    it("keeps a category kind on a category fill value", () => {
      seedStorage({
        layers: {
          a: {
            fillValue: { kind: "category", field: "cls", scheme: "Reds" },
            overrides: ["fillValue"],
          },
        },
      });
      const loaded = makePersistence().load().layers.a;
      expect(loaded?.fillValue?.kind).toBe("category");
      expect(loaded?.overrides).toEqual(["fillValue"]);
    });

    it("keeps a whitelisted divicon-class icon", () => {
      seedStorage({
        layers: {
          a: { icon: { kind: "divicon-class", value: "pin" }, overrides: ["icon"] },
        },
      });
      const loaded = makePersistence().load().layers.a;
      expect(loaded?.icon?.kind).toBe("divicon-class");
      expect(typeof loaded?.icon?.value).toBe("string");
      expect((loaded?.icon?.value as string).length).toBeGreaterThan(0);
    });
  });

  it("keeps stored filter slots when another dimension is saved", () => {
    // The filter runtime owns the filter slots of the same layer record. A
    // visibility/label save re-projects layers from the intent store, which
    // carries no filter slots, so the write must carry the stored ones through.
    // A filter-only id the intent projection does not know keeps ONLY its
    // filter segment: the old visible/name/label fields are never resurrected
    // from the stored row (mergeFields' tombstone branch).
    const atom = { kind: "atom", field: "v", op: "eq", value: 1 } as const;
    const other = { kind: "atom", field: "w", op: "eq", value: 3 } as const;
    seedStorage({
      renamedNames: {},
      layers: {
        a: { overrides: [], filter: { generic: { value: atom, owned: true } } },
        onlyFilter: {
          overrides: ["isVisible"],
          isVisible: true,
          filter: { generic: { value: other, owned: true } },
        },
      },
    });
    const save = spySave();
    const persistence = makePersistence();
    persistence.schedule({
      layers: () => ({ a: { overrides: ["isVisible"], isVisible: false } }),
    });
    flushLayerDoc(window.map);

    expect(lastRecord(save).layers).toEqual({
      a: {
        overrides: ["isVisible"],
        isVisible: false,
        filter: { generic: { value: atom, owned: true } },
      },
      onlyFilter: {
        filter: { generic: { value: other, owned: true } },
      },
    });
  });
});
