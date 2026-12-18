// control/LayerControl/persistence/filterDoc — the single filter-write funnel.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as CONST from "#control/LayerControl/const.js";
import { createPersistenceFilterDoc } from "#control/LayerControl/persistence/filterDoc.js";
import { LayerPersistence } from "#control/LayerControl/persistence/index.js";
import type { LayerPersistedRecord } from "#control/LayerControl/type.js";

const ATOM = { kind: "atom", field: "v", op: "between", range: [1, 2] } as const;
const OTHER = { kind: "atom", field: "w", op: "eq", value: 3 } as const;

/** One runtime slot: the store's shape, `touched` always true. */
const intent = <T>(value: T) => ({ touched: true as const, value });

/** Raw storage input, typed `unknown` like any other untrusted record. */
const seed = (record: unknown): void => {
  window.localStorage.setItem(
    CONST.STORAGE.KEY,
    JSON.stringify({ version: 2, intent: record }),
  );
};

/** The intent domain of the record as it now sits in storage. */
const storedIntent = (): LayerPersistedRecord =>
  (
    JSON.parse(window.localStorage.getItem(CONST.STORAGE.KEY)!) as {
      intent: LayerPersistedRecord;
    }
  ).intent;

const makeDoc = () =>
  createPersistenceFilterDoc({ persistence: new LayerPersistence() });

describe("createPersistenceFilterDoc", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.CONFIG = { ...window.CONFIG, name: "LayerControl" };
  });

  afterEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
  });

  it("preserves stored filters across an ordinary layer save and clears only through the filter writer", () => {
    const persistence = new LayerPersistence();
    const doc = createPersistenceFilterDoc({ persistence });
    doc.writeFilterDoc({
      a: { generic: intent(ATOM) },
      onlyFilter: { generic: intent(OTHER) },
    });
    // A visibility/label save re-projects layers from the intent store, which
    // carries no filter slots; both a's filter and the filter-only layer survive.
    persistence.schedule({
      layers: () => ({ a: { overrides: ["visible"], visible: false } }),
    });
    persistence.flushAll();
    expect(storedIntent()).toEqual({
      renamedNames: {},
      layers: {
        a: {
          overrides: ["visible"],
          visible: false,
          filter: { generic: { value: ATOM, owned: true } },
        },
        onlyFilter: {
          overrides: [],
          filter: { generic: { value: OTHER, owned: true } },
        },
      },
    });
    // Only the filter writer may drop filters; the ordinary intent state stays.
    doc.writeFilterDoc(undefined);
    expect(storedIntent().layers.a).toEqual({
      overrides: ["visible"],
      visible: false,
    });
    expect(storedIntent().layers.onlyFilter).toBeUndefined();
  });

  describe("readFilterDoc", () => {
    it("projects the stored slots onto the runtime record", () => {
      seed({
        renamedNames: {},
        layers: {
          a: {
            overrides: [],
            filter: {
              generic: { value: ATOM, owned: true },
              "heatmap:points": { value: null, owned: true },
            },
          },
          // A layer with no filter slots contributes nothing.
          b: { overrides: ["visible"], visible: false },
        },
      });

      expect(makeDoc().readFilterDoc()).toEqual({
        a: {
          generic: intent(ATOM),
          "heatmap:points": intent(null),
        },
      });
    });

    it("answers no record when no layer carries filter slots", () => {
      expect(makeDoc().readFilterDoc()).toBeUndefined();

      seed({
        renamedNames: { a: "A2" },
        layers: { a: { overrides: ["visible"], visible: false } },
      });
      expect(makeDoc().readFilterDoc()).toBeUndefined();
    });

    it("never hands an unparsable stored AST to the runtime", () => {
      // A record from another build (or a hand edit) can carry any object as a
      // slot value. Projecting it would make the filter host compile an
      // unknown kind and throw; the read boundary drops it instead.
      seed({
        renamedNames: {},
        layers: {
          a: {
            overrides: [],
            filter: {
              generic: { value: { kind: "bogus" }, owned: true },
              measure: { value: null, owned: true },
            },
          },
        },
      });

      expect(makeDoc().readFilterDoc()).toEqual({
        a: { measure: intent(null) },
      });
    });

    it("reads the document, not a stale copy of its own last write", () => {
      // Two LayerControls on one map share the map-scoped layer document, and
      // each has its own read face. A face must answer the document, not a
      // copy of its own last write, or a commit built on that copy drops the
      // newer write.
      const older = makeDoc();
      const newer = makeDoc();
      older.writeFilterDoc({ a: { generic: intent(ATOM) } });
      newer.writeFilterDoc({ a: { generic: intent(OTHER) } });

      expect(older.readFilterDoc()).toEqual({ a: { generic: intent(OTHER) } });
    });
  });

  describe("writeFilterDoc", () => {
    it("replaces the stored slots and keeps every other dimension", () => {
      seed({
        renamedNames: { a: "A2" },
        layers: {
          a: { overrides: ["visible"], visible: false },
          b: {
            overrides: [],
            label: { show: true, field: "name", format: "auto" },
          },
        },
      });
      const doc = makeDoc();

      doc.writeFilterDoc({ a: { generic: intent(ATOM) } });

      // Flushed synchronously: the record is on disk before the call returns.
      expect(storedIntent().layers).toEqual({
        a: {
          overrides: ["visible"],
          visible: false,
          filter: { generic: { value: ATOM, owned: true } },
        },
        b: {
          overrides: [],
          label: { show: true, field: "name", format: "auto" },
        },
      });
      expect(doc.readFilterDoc()).toEqual({ a: { generic: intent(ATOM) } });
    });

    it("creates a layer entry that only carries a filter", () => {
      makeDoc().writeFilterDoc({ a: { generic: intent(ATOM) } });

      expect(storedIntent().layers.a).toEqual({
        overrides: [],
        filter: { generic: { value: ATOM, owned: true } },
      });
    });

    it("drops a layer whose last stored dimension was its filter", () => {
      seed({
        renamedNames: { a: "A2" },
        layers: {
          a: {
            overrides: [],
            filter: { generic: { value: ATOM, owned: true } },
          },
        },
      });

      makeDoc().writeFilterDoc(undefined);

      expect(storedIntent()).toEqual({ renamedNames: { a: "A2" }, layers: {} });
    });

    it("drops a source the store no longer reports", () => {
      seed({
        renamedNames: {},
        layers: {
          a: {
            overrides: [],
            filter: {
              generic: { value: ATOM, owned: true },
              measure: { value: OTHER, owned: true },
            },
          },
        },
      });

      makeDoc().writeFilterDoc({ a: { generic: intent(OTHER) } });

      // The runtime record is the complete truth for filter slots: the absent
      // measure source disappears while the reported one is replaced.
      expect(storedIntent().layers.a?.filter).toEqual({
        generic: { value: OTHER, owned: true },
      });
    });
  });
});
