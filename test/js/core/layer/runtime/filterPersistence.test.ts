// core/layer/runtime/filterPersistence — the filter segment of the one LayerDoc intent record.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createLayerDocFilterAdapter,
  layerDocKeyOf,
  layerIntentDomainOf,
} from "#core/layer/index.js";

const ATOM = { kind: "atom", field: "v", op: "between", range: [1, 2] } as const;
const OTHER = { kind: "atom", field: "w", op: "eq", value: 3 } as const;

/** The control projection's logical writer identity in the shared-intent test. */
const CONTROL_WRITER: object = {};

/** The adapter only needs the container id for the map-scoped storage key. A
 *  fresh map object is a fresh kernel mount: seeding storage only takes effect
 *  before the first read, exactly like a control's one mount. */
const newMap = () => ({ getContainer: () => ({ id: "filterdoc-probe" }) });
let map = newMap();
const KEY = layerDocKeyOf(map);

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

const makeDoc = () => createLayerDocFilterAdapter(map);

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
          b: { overrides: ["isVisible"], isVisible: false },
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
        layers: { a: { overrides: ["isVisible"], isVisible: false } },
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
        a: { filter: { generic: { value: ATOM, owned: true } } },
      });
    });

    it("leaves a stored layer entry that carries nothing alone", () => {
      // A path-scoped owner declares only slots it writes; an entry with no
      // dimension is not one of them, so nothing is claimed or deleted.
      seed({ renamedNames: {}, layers: { a: {} } });

      makeDoc().write(undefined, "a");

      expect((storedIntent() as { layers: Record<string, unknown> }).layers).toEqual({
        a: {},
      });
    });

    it("reads the document, not a stale copy of its own last write", () => {
      // A face must answer the document, not a copy of its own last write: a
      // commit built on that copy would drop the newer write.
      const doc = makeDoc();
      doc.write({ a: { generic: intent(ATOM) } }, "a");
      doc.write({ a: { generic: intent(OTHER) } }, "a");

      expect(doc.read()).toEqual({ a: { generic: intent(OTHER) } });
    });
  });

  describe("write", () => {
    it("replaces the stored slots and keeps every other dimension", () => {
      seed({
        renamedNames: { a: "A2" },
        layers: {
          a: { overrides: ["isVisible"], isVisible: false },
          b: {
            overrides: [],
            label: { isShown: true, field: "name", format: "auto" },
          },
        },
      });
      const doc = makeDoc();

      doc.write({ a: { generic: intent(ATOM) } }, "a");

      // Flushed synchronously: the record is on disk before the call returns.
      expect((storedIntent() as { layers: unknown }).layers).toEqual({
        a: {
          overrides: ["isVisible"],
          isVisible: false,
          filter: { generic: { value: ATOM, owned: true } },
        },
        b: {
          overrides: [],
          label: { isShown: true, field: "name", format: "auto" },
        },
      });
      expect(doc.read()).toEqual({ a: { generic: intent(ATOM) } });
    });

    it("keeps a control dimension and a filter slot written by two owners", () => {
      // The real cross-owner case: the control projection owns layer
      // dimensions while the filter runtime owns the slot on the same entry.
      // Neither write may drop the other's field.
      layerIntentDomainOf(map, CONTROL_WRITER).patch(
        [
          ["layers", "a", "overrides"],
          ["layers", "a", "isVisible"],
        ],
        () => ({ layers: { a: { overrides: ["isVisible"], isVisible: false } } }),
      );
      makeDoc().write({ a: { generic: intent(ATOM) } }, "a");

      expect((storedIntent() as { layers: Record<string, unknown> }).layers.a).toEqual({
        overrides: ["isVisible"],
        isVisible: false,
        filter: { generic: { value: ATOM, owned: true } },
      });
    });

    it("a released adapter frees its paths, so a remount writes them again", () => {
      // The controller unregisters its adapter on teardown; the next mount on
      // the same map must be able to claim the same filter paths instead of
      // being isolated behind the released writer forever.
      const first = makeDoc();
      first.write({ a: { generic: intent(ATOM) } }, "a");
      first.dispose();

      const second = makeDoc();
      second.write({ a: { generic: intent(OTHER) } }, "a");

      expect(
        (storedIntent() as { layers: Record<string, { filter: unknown }> }).layers.a
          ?.filter,
      ).toEqual({ generic: { value: OTHER, owned: true } });
    });

    it("creates a layer entry that only carries a filter", () => {
      makeDoc().write({ a: { generic: intent(ATOM) } }, "a");

      expect((storedIntent() as { layers: Record<string, unknown> }).layers.a).toEqual({
        filter: { generic: { value: ATOM, owned: true } },
      });
    });

    it("drops a layer whose last stored dimension was its filter", () => {
      seed({
        renamedNames: { a: "A2" },
        layers: { a: { filter: { generic: { value: ATOM, owned: true } } } },
      });

      makeDoc().write(undefined, "a");

      // The slot is the entry's last key: deleting it prunes the entry and the
      // emptied layers table, so only the rename survives.
      expect(storedIntent()).toEqual({ renamedNames: { a: "A2" } });
    });

    it("leaves another owner's dimensions when the filter is deleted", () => {
      seed({
        layers: {
          a: {
            overrides: [],
            filter: { generic: { value: ATOM, owned: true } },
          },
        },
      });

      makeDoc().write(undefined, "a");

      // `overrides` belongs to the LayerControl projection: this owner deletes
      // only its own slot and never claims another writer's path.
      expect((storedIntent() as { layers: unknown }).layers).toEqual({
        a: { overrides: [] },
      });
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
      // The control projection's pending path write must land before the
      // filter patch reads and writes: the queue keeps the submission order,
      // and the two owners declare disjoint paths, so neither is isolated.
      layerIntentDomainOf(map, CONTROL_WRITER).patch(
        [["renamedNames"], ["layers", "a", "overrides"], ["layers", "a", "isVisible"]],
        () => ({
          renamedNames: { a: "A2" },
          layers: { a: { overrides: ["isVisible"], isVisible: false } },
        }),
      );
      makeDoc().write({ onlyFilter: { generic: intent(ATOM) } }, "onlyFilter");

      const stored = storedIntent() as {
        renamedNames?: unknown;
        layers: Record<string, unknown>;
      };
      expect(stored.renamedNames).toEqual({ a: "A2" });
      expect(stored.layers.a).toEqual({ overrides: ["isVisible"], isVisible: false });
      expect(stored.layers.onlyFilter).toEqual({
        filter: { generic: { value: ATOM, owned: true } },
      });
    });
  });
});
