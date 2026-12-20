// core/layer/model/filterDoc — the filter segment of the one LayerDoc intent record.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { layerDocKeyOf, layerIntentDomainOf } from "#core/layer/index.js";
import { createLayerDocFilterAdapter } from "#core/layer/model/filterDoc.js";

const ATOM = { kind: "atom", field: "v", op: "between", range: [1, 2] } as const;
const OTHER = { kind: "atom", field: "w", op: "eq", value: 3 } as const;

/** The adapter only needs the container id for the map-scoped storage key. A
 *  fresh map object is a fresh kernel mount: seeding storage only takes effect
 *  before the first read, exactly like a control's one mount. */
const newMap = () => ({ getContainer: () => ({ id: "filterdoc-probe" }) });
let map = newMap();
const KEY = layerDocKeyOf(map as never);

/** One runtime slot: the store's shape, `touched` always true. */
const intent = <T>(value: T) => ({ touched: true as const, value });

/** Raw storage input, typed `unknown` like any other untrusted record. */
const seed = (record: unknown): void => {
  window.localStorage.setItem(KEY, JSON.stringify({ version: 2, intent: record }));
  map = newMap();
};

/** The intent domain of the record as it now sits in storage. */
const storedIntent = (): Record<string, unknown> =>
  (
    JSON.parse(window.localStorage.getItem(KEY)!) as {
      intent: Record<string, unknown>;
    }
  ).intent;

const makeDoc = () => createLayerDocFilterAdapter(map as never);

describe("createLayerDocFilterAdapter", () => {
  beforeEach(() => {
    window.localStorage.clear();
    map = newMap();
  });

  afterEach(() => {
    window.localStorage.clear();
  });

  describe("read", () => {
    it("projects the stored slots onto the runtime record", () => {
      seed({
        renamedNames: {},
        layers: {
          a: {
            overrides: [],
            filter: {
              generic: { value: ATOM, owned: true },
              "dynamic:points": { value: null, owned: true },
            },
          },
          // A layer with no filter slots contributes nothing.
          b: { overrides: ["visible"], visible: false },
        },
      });

      expect(makeDoc().read()).toEqual({
        a: {
          generic: intent(ATOM),
          "dynamic:points": intent(null),
        },
      });
    });

    it("answers no record when no layer carries filter slots", () => {
      expect(makeDoc().read()).toBeUndefined();

      seed({
        renamedNames: { a: "A2" },
        layers: { a: { overrides: ["visible"], visible: false } },
      });
      expect(makeDoc().read()).toBeUndefined();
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

      expect(makeDoc().read()).toEqual({
        a: { measure: intent(null) },
      });
    });

    it("answers no record when every stored AST is unparsable", () => {
      seed({
        renamedNames: {},
        layers: {
          a: {
            overrides: [],
            filter: { generic: { value: { kind: "bogus" }, owned: true } },
          },
        },
      });

      expect(makeDoc().read()).toBeUndefined();
    });

    it("treats a non-object stored layers table as empty", () => {
      seed({ renamedNames: { a: "A2" }, layers: [] });

      makeDoc().write({ a: { generic: intent(ATOM) } }, "a");

      expect((storedIntent() as { layers: unknown }).layers).toEqual({
        a: { overrides: [], filter: { generic: { value: ATOM, owned: true } } },
      });
    });

    it("drops a stored layer entry that carries nothing", () => {
      seed({ renamedNames: {}, layers: { a: {} } });

      makeDoc().write(undefined, "a");

      expect(
        (storedIntent() as { layers: Record<string, unknown> }).layers.a,
      ).toBeUndefined();
    });

    it("reads the document, not a stale copy of its own last write", () => {
      // Two controls on one map share the map-scoped layer document, and each
      // has its own read face. A face must answer the document, not a copy of
      // its own last write, or a commit built on that copy drops the newer
      // write.
      const older = makeDoc();
      const newer = makeDoc();
      older.write({ a: { generic: intent(ATOM) } }, "a");
      newer.write({ a: { generic: intent(OTHER) } }, "a");

      expect(older.read()).toEqual({ a: { generic: intent(OTHER) } });
    });
  });

  describe("write", () => {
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

      doc.write({ a: { generic: intent(ATOM) } }, "a");

      // Flushed synchronously: the record is on disk before the call returns.
      expect((storedIntent() as { layers: unknown }).layers).toEqual({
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
      expect(doc.read()).toEqual({ a: { generic: intent(ATOM) } });
    });

    it("creates a layer entry that only carries a filter", () => {
      makeDoc().write({ a: { generic: intent(ATOM) } }, "a");

      expect((storedIntent() as { layers: Record<string, unknown> }).layers.a).toEqual({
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

      makeDoc().write(undefined, "a");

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

      makeDoc().write({ a: { generic: intent(OTHER) } }, "a");

      // The runtime record is the complete truth for filter slots: the absent
      // measure source disappears while the reported one is replaced.
      expect(
        (storedIntent() as { layers: Record<string, { filter: unknown }> }).layers.a
          ?.filter,
      ).toEqual({
        generic: { value: OTHER, owned: true },
      });
    });

    it("flushes a pending intent write before it reads, so neither patch is lost", () => {
      // The shared record queue keeps ONE resolver per domain, so a pending
      // write from the control's own persistence (here: a rename and a layer
      // dimension) would be replaced by this patch. The adapter flushes it
      // first, then merges its filter slots into the written record. Without
      // that flush the renamedNames below disappear.
      layerIntentDomainOf(map as never).submitReplace(() => ({
        renamedNames: { a: "A2" },
        layers: { a: { overrides: ["visible"], visible: false } },
      }));
      makeDoc().write({ onlyFilter: { generic: intent(ATOM) } }, "onlyFilter");

      const stored = storedIntent() as {
        renamedNames?: unknown;
        layers: Record<string, unknown>;
      };
      expect(stored.renamedNames).toEqual({ a: "A2" });
      expect(stored.layers.a).toEqual({ overrides: ["visible"], visible: false });
      expect(stored.layers.onlyFilter).toEqual({
        overrides: [],
        filter: { generic: { value: ATOM, owned: true } },
      });
    });
  });
});
