// test/js/control/LayerControl/persistence/controlState — the layer_doc ui domain: map-scoped control-local fold + panel-open state.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushLayerDoc, layerDocDomainOf, saveOrderDoc } from "#core/layer/index.js";
import * as Storage from "#platform/storage.js";
import * as CONST from "#control/LayerControl/const.js";
import { ControlStatePersistence } from "#control/LayerControl/persistence/controlState.js";
import { LayerPersistence } from "#control/LayerControl/persistence/index.js";

// The owner exposes its single-source key as a class member: tests read the
// same value production uses without a top-level export.
const CONTROL_STORAGE = { KEY: ControlStatePersistence.storageKey };

const makePersistence = () => new ControlStatePersistence();

const seedControl = (data: unknown) => {
  window.localStorage.setItem(
    CONTROL_STORAGE.KEY,
    JSON.stringify({
      version: 2,
      ui: {
        foldedRoles:
          (data as { foldedRoles?: Record<string, boolean> }).foldedRoles ?? {},
        foldedFolders:
          (data as { foldedFolders?: Record<string, boolean> }).foldedFolders ?? {},
        ...("isPanelOpen" in (data as object)
          ? { isPanelOpen: (data as { isPanelOpen?: boolean }).isPanelOpen }
          : {}),
      },
    }),
  );
  // A fresh map identity is a fresh mount: the persistence kernel reads the
  // seeded record instead of answering from the previous seed's authority.
  window.map = { ...window.map };
};

const spySave = () => vi.spyOn(Storage, "saveRecord").mockImplementation(() => true);

const lastData = (save: ReturnType<typeof spySave>) =>
  (save.mock.calls.at(-1)![1] as { ui?: unknown }).ui;

const storedUi = (): unknown =>
  (
    JSON.parse(window.localStorage.getItem(CONTROL_STORAGE.KEY) ?? "null") as {
      ui?: unknown;
    } | null
  )?.ui;

/** A codec with no relation to the ui owner: registering it on the same slice
 *  is refused while the owner is registered and accepted after release. */
const foreignCodec = () => ({
  parse: (value: unknown): unknown => value,
  serialize: (value: unknown): unknown => value,
});

describe("ControlStatePersistence", () => {
  beforeEach(() => {
    window.localStorage.clear();
    // A fresh map identity per test = a fresh kernel and a fresh owner count.
    window.map = { ...window.map };
    vi.useRealTimers();
    window.CONFIG = { ...window.CONFIG, name: "LayerControl" };
  });

  afterEach(() => {
    // Restore, not just clear: a failed assertion before mockRestore() must not
    // leak a mocked storage writer into the next test.
    vi.restoreAllMocks();
    vi.useRealTimers();
    window.localStorage.clear();
  });

  describe("load", () => {
    it("reads the control record and drops non-boolean opinions", () => {
      seedControl({
        foldedRoles: { overlay: true, base: false, bogus: 7 },
        foldedFolders: { "folder:overlay:roads": true, "folder:overlay:water": "yes" },
      });
      expect(makePersistence().load()).toEqual({
        foldedRoles: { overlay: true, base: false },
        foldedFolders: { "folder:overlay:roads": true },
        isPanelOpen: undefined,
      });
    });

    it("drops array-shaped and scalar opinion maps", () => {
      seedControl({ foldedRoles: ["overlay"], foldedFolders: "roads" });
      expect(makePersistence().load()).toEqual({
        foldedRoles: {},
        foldedFolders: {},
        isPanelOpen: undefined,
      });
    });

    it("treats a corrupt control record as empty", () => {
      window.localStorage.setItem(CONTROL_STORAGE.KEY, "{not json");
      expect(makePersistence().load()).toEqual({
        foldedRoles: {},
        foldedFolders: {},
        isPanelOpen: undefined,
      });
    });

    it("treats a non-object ui domain as empty", () => {
      window.localStorage.setItem(
        CONTROL_STORAGE.KEY,
        JSON.stringify({ version: 2, ui: "garbage" }),
      );
      window.map = { ...window.map };
      expect(makePersistence().load()).toEqual({
        foldedRoles: {},
        foldedFolders: {},
        isPanelOpen: undefined,
      });
    });

    it("reads the panel-open intent and rejects a non-boolean", () => {
      seedControl({ isPanelOpen: true });
      expect(makePersistence().load().isPanelOpen).toBe(true);

      // A persisted scalar is trusted only in its exact type: a coercible
      // string is a corrupt value, not an intent the user expressed.
      seedControl({ isPanelOpen: "yes" });
      expect(makePersistence().load().isPanelOpen).toBeUndefined();
    });

    it("reads a record without isPanelOpen as no intent and keeps its fold opinions", () => {
      // The field parser owns the fallback, not a version branch: an absent
      // scalar is "no opinion" (the panel then uses the author default) and
      // the stored folds survive.
      window.localStorage.setItem(
        CONTROL_STORAGE.KEY,
        JSON.stringify({ version: 2, ui: { foldedRoles: { overlay: true } } }),
      );
      // A fresh map identity is a fresh mount, so the seeded record is read.
      window.map = { ...window.map };
      expect(makePersistence().load()).toEqual({
        foldedRoles: { overlay: true },
        foldedFolders: {},
        isPanelOpen: undefined,
      });
    });
  });

  describe("schedule", () => {
    it("does not patch when no live dimension is supplied", () => {
      vi.useFakeTimers();
      seedControl({ foldedRoles: { overlay: true } });
      const save = spySave();
      const p = makePersistence();
      p.schedule({});
      flushLayerDoc(window.map);
      expect(save).not.toHaveBeenCalled();
      vi.useRealTimers();
    });

    it("merges only the scheduled dimensions", () => {
      vi.useFakeTimers();
      seedControl({ foldedRoles: { overlay: true }, foldedFolders: { a: true } });
      const save = spySave();
      const p = makePersistence();
      p.schedule({ foldedRoles: () => ({ base: false }) });
      flushLayerDoc(window.map);
      expect(save).toHaveBeenCalledTimes(1);
      expect(save.mock.calls[0][0]).toBe(CONTROL_STORAGE.KEY);
      expect(lastData(save)).toEqual({
        foldedRoles: { base: false },
        foldedFolders: { a: true },
        isPanelOpen: undefined,
      });
      save.mockRestore();
      vi.useRealTimers();
    });

    it("copies through the dimension that was not scheduled", () => {
      vi.useFakeTimers();
      seedControl({ foldedRoles: { overlay: true }, foldedFolders: { a: true } });
      const save = spySave();
      const p = makePersistence();
      p.schedule({ foldedFolders: () => ({ b: false }) });
      flushLayerDoc(window.map);
      expect(save).toHaveBeenCalledTimes(1);
      expect(lastData(save)).toEqual({
        foldedRoles: { overlay: true },
        foldedFolders: { b: false },
        isPanelOpen: undefined,
      });
      save.mockRestore();
      vi.useRealTimers();
    });

    it("writes isPanelOpen alone and copies the folds through", () => {
      vi.useFakeTimers();
      seedControl({ foldedRoles: { overlay: true }, foldedFolders: { a: true } });
      const save = spySave();
      const p = makePersistence();
      p.schedule({ isPanelOpen: () => true });
      flushLayerDoc(window.map);
      expect(lastData(save)).toEqual({
        foldedRoles: { overlay: true },
        foldedFolders: { a: true },
        isPanelOpen: true,
      });
      save.mockRestore();
      vi.useRealTimers();
    });

    it("replaces the pending panel intent when it flips before the flush", () => {
      // Expand then collapse inside the debounce window: the later getter
      // overwrites the earlier one, so one flush persists the final intent
      // instead of resurrecting an intermediate state.
      vi.useFakeTimers();
      const save = spySave();
      const p = makePersistence();
      p.schedule({ isPanelOpen: () => true });
      p.schedule({ isPanelOpen: () => false });
      flushLayerDoc(window.map);
      expect(save).toHaveBeenCalledTimes(1);
      expect((lastData(save) as { isPanelOpen: boolean }).isPanelOpen).toBe(false);
      save.mockRestore();
      vi.useRealTimers();
    });

    it("reuses one timer for repeated schedules and writes once", () => {
      vi.useFakeTimers();
      const save = spySave();
      const p = makePersistence();
      p.schedule({ foldedRoles: () => ({ overlay: true }) });
      p.schedule({ foldedFolders: () => ({ a: false }) });
      flushLayerDoc(window.map);
      expect(save).toHaveBeenCalledTimes(1);
      expect(lastData(save)).toEqual({
        foldedRoles: { overlay: true },
        foldedFolders: { a: false },
        isPanelOpen: undefined,
      });
      vi.advanceTimersByTime(CONST.SAVE_DEBOUNCE_MS + 50);
      expect(save).toHaveBeenCalledTimes(1);
      save.mockRestore();
      vi.useRealTimers();
    });

    it("keeps two instances' dimensions apart and isolates an overlapping write", () => {
      // Two instances are two owners of the ui slice. Disjoint paths both
      // land; a second write of a path another owner holds is isolated (never
      // applied over it), so no instance can overwrite a field it does not own.
      vi.useFakeTimers();
      const save = spySave();
      const first = makePersistence();
      const second = makePersistence();
      first.schedule({ isPanelOpen: () => true });
      second.schedule({ foldedFolders: () => ({ a: true }) });
      flushLayerDoc(window.map);
      expect(lastData(save)).toEqual({
        foldedFolders: { a: true },
        isPanelOpen: true,
      });

      second.schedule({ isPanelOpen: () => false });
      flushLayerDoc(window.map);
      expect((lastData(save) as { isPanelOpen: boolean }).isPanelOpen).toBe(true);
      save.mockRestore();
      vi.useRealTimers();
    });

    it("interleaves with the intent writer on the same record without losing either domain", () => {
      vi.useFakeTimers();
      seedControl({ foldedRoles: { overlay: true } });
      const save = spySave();
      const intent = new LayerPersistence();
      const ui = makePersistence();
      intent.schedule({ renamedNames: () => ({ a: "A" }) });
      ui.schedule({ foldedRoles: () => ({ base: true }) });
      flushLayerDoc(window.map);
      expect(lastData(save)).toEqual({
        foldedRoles: { base: true },
        foldedFolders: {},
        isPanelOpen: undefined,
      });
      const stored = () =>
        save.mock.calls.at(-1)![1] as {
          intent?: { renamedNames?: Record<string, string> };
        };
      expect(stored().intent?.renamedNames).toEqual({ a: "A" });

      // The reverse order lands both domains too: neither write wipes the
      // other's slice.
      ui.schedule({ foldedFolders: () => ({ b: true }) });
      intent.schedule({ renamedNames: () => ({ c: "C" }) });
      flushLayerDoc(window.map);
      expect(lastData(save)).toEqual({
        foldedRoles: { base: true },
        foldedFolders: { b: true },
        isPanelOpen: undefined,
      });
      expect(stored().intent?.renamedNames).toEqual({ c: "C" });
      save.mockRestore();
      vi.useRealTimers();
    });

    it("flush and dispose settle the pending write once", () => {
      vi.useFakeTimers();
      const save = spySave();
      const p = makePersistence();
      p.schedule({ foldedRoles: () => ({ overlay: true }) });
      flushLayerDoc(window.map);
      p.dispose();
      expect(save).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(CONST.SAVE_DEBOUNCE_MS + 50);
      expect(save).toHaveBeenCalledTimes(1);
      save.mockRestore();
      vi.useRealTimers();
    });
  });

  describe("ui domain ownership", () => {
    it("shares one module-level codec across instances", () => {
      vi.useFakeTimers();
      const save = spySave();
      const first = makePersistence();
      const second = makePersistence();
      first.schedule({ foldedRoles: () => ({ overlay: true }) });
      flushLayerDoc(window.map);
      second.schedule({ foldedFolders: () => ({ a: true }) });
      flushLayerDoc(window.map);
      // A per-instance codec would have been rejected by the kernel: one
      // parser per slice is the identity rule. The second write reads the
      // first's authority, so nothing is lost between instances.
      expect(save).toHaveBeenCalledTimes(2);
      expect(lastData(save)).toEqual({
        foldedRoles: { overlay: true },
        foldedFolders: { a: true },
        isPanelOpen: undefined,
      });
      save.mockRestore();
      vi.useRealTimers();
    });

    it("parses the stored slice when the owner is constructed", () => {
      window.localStorage.setItem(
        CONTROL_STORAGE.KEY,
        JSON.stringify({
          version: 2,
          ui: { foldedRoles: { overlay: true }, unknownField: 1 },
        }),
      );
      const p = makePersistence();
      // The owner registered at construction: a foreign codec is refused
      // before any load could have happened.
      expect(() => layerDocDomainOf(window.map, "ui", foreignCodec(), {})).toThrow(
        /another codec/,
      );
      expect(p.load().foldedRoles).toEqual({ overlay: true });
    });

    it("releases the codec only when the last owner disposes", () => {
      window.localStorage.setItem(
        CONTROL_STORAGE.KEY,
        JSON.stringify({
          version: 2,
          ui: { foldedRoles: { overlay: true }, isPanelOpen: true },
        }),
      );
      const first = makePersistence();
      const second = makePersistence();
      first.dispose();
      second.dispose();
      // Released: another codec may own the slice again (it would be refused
      // with "another codec" while the ui codec is still registered).
      layerDocDomainOf(window.map, "ui", foreignCodec(), {}).submitSync(() => ({
        foldedRoles: { base: true },
      }));
      flushLayerDoc(window.map);
      expect(storedUi()).toEqual({ foldedRoles: { base: true } });
    });

    it("a remount parses the slice the previous owner released", () => {
      window.localStorage.setItem(
        CONTROL_STORAGE.KEY,
        JSON.stringify({
          version: 2,
          ui: { foldedRoles: { overlay: true }, isPanelOpen: true },
        }),
      );
      makePersistence().dispose();
      const remounted = makePersistence();
      expect(remounted.load()).toEqual({
        foldedRoles: { overlay: true },
        foldedFolders: {},
        isPanelOpen: true,
      });
      remounted.dispose();
    });

    it("a write of another domain keeps an unregistered ui slice verbatim", () => {
      const seeded = { foldedRoles: { overlay: true }, futureField: [1, 2] };
      window.localStorage.setItem(
        CONTROL_STORAGE.KEY,
        JSON.stringify({ version: 2, ui: seeded }),
      );
      saveOrderDoc(window.map, { nodes: {} });
      const stored = JSON.parse(
        window.localStorage.getItem(CONTROL_STORAGE.KEY) ?? "null",
      ) as { ui?: unknown; order?: unknown };
      expect(stored.ui).toEqual(seeded);
      expect(stored.order).toEqual({ nodes: {} });
    });

    it("rewrites a corrupt slice as the dimensions it understands", () => {
      vi.useFakeTimers();
      window.localStorage.setItem(
        CONTROL_STORAGE.KEY,
        JSON.stringify({
          version: 2,
          ui: { foldedRoles: { overlay: true }, isPanelOpen: "yes", junk: 7 },
        }),
      );
      const save = spySave();
      const p = makePersistence();
      expect(p.load()).toEqual({
        foldedRoles: { overlay: true },
        foldedFolders: {},
        isPanelOpen: undefined,
      });
      p.schedule({ isPanelOpen: () => true });
      flushLayerDoc(window.map);
      expect(lastData(save)).toEqual({
        foldedRoles: { overlay: true },
        foldedFolders: {},
        isPanelOpen: true,
      });
      save.mockRestore();
      vi.useRealTimers();
    });
  });
});
