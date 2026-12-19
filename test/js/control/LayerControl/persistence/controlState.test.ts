// test/js/control/LayerControl/persistence/controlState — the layer_doc ui domain: map-scoped control-local fold + panel-open state.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Storage from "#platform/storage.js";
import * as CONST from "#control/LayerControl/const.js";
import { ControlStatePersistence } from "#control/LayerControl/persistence/controlState.js";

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
        foldedRoles: (data as any).foldedRoles ?? {},
        foldedFolders: (data as any).foldedFolders ?? {},
        ...("panelOpen" in (data as object)
          ? { panelOpen: (data as any).panelOpen }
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

describe("ControlStatePersistence", () => {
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

  describe("load", () => {
    it("reads the control record and drops non-boolean opinions", () => {
      seedControl({
        foldedRoles: { overlay: true, base: false, bogus: 7 },
        foldedFolders: { "folder:overlay:roads": true, "folder:overlay:water": "yes" },
      });
      expect(makePersistence().load()).toEqual({
        foldedRoles: { overlay: true, base: false },
        foldedFolders: { "folder:overlay:roads": true },
        panelOpen: undefined,
      });
    });

    it("drops array-shaped and scalar opinion maps", () => {
      seedControl({ foldedRoles: ["overlay"], foldedFolders: "roads" });
      expect(makePersistence().load()).toEqual({
        foldedRoles: {},
        foldedFolders: {},
        panelOpen: undefined,
      });
    });

    it("treats a corrupt control record as empty", () => {
      window.localStorage.setItem(CONTROL_STORAGE.KEY, "{not json");
      expect(makePersistence().load()).toEqual({
        foldedRoles: {},
        foldedFolders: {},
        panelOpen: undefined,
      });
    });

    it("reads the panel-open intent and rejects a non-boolean", () => {
      seedControl({ panelOpen: true });
      expect(makePersistence().load().panelOpen).toBe(true);

      // A persisted scalar is trusted only in its exact type: a coercible
      // string is a corrupt value, not an intent the user expressed.
      seedControl({ panelOpen: "yes" });
      expect(makePersistence().load().panelOpen).toBeUndefined();
    });

    it("reads a record without panelOpen as no intent and keeps its fold opinions", () => {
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
        panelOpen: undefined,
      });
    });
  });

  describe("schedule", () => {
    it("merges only the scheduled dimensions", () => {
      vi.useFakeTimers();
      seedControl({ foldedRoles: { overlay: true }, foldedFolders: { a: true } });
      const save = spySave();
      const p = makePersistence();
      p.schedule({ foldedRoles: () => ({ base: false }) });
      p.flushAll();
      expect(save).toHaveBeenCalledTimes(1);
      expect(save.mock.calls[0][0]).toBe(CONTROL_STORAGE.KEY);
      expect(lastData(save)).toEqual({
        foldedRoles: { base: false },
        foldedFolders: { a: true },
        panelOpen: undefined,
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
      p.flushAll();
      expect(save).toHaveBeenCalledTimes(1);
      expect(lastData(save)).toEqual({
        foldedRoles: { overlay: true },
        foldedFolders: { b: false },
        panelOpen: undefined,
      });
      save.mockRestore();
      vi.useRealTimers();
    });

    it("writes panelOpen alone and copies the folds through", () => {
      vi.useFakeTimers();
      seedControl({ foldedRoles: { overlay: true }, foldedFolders: { a: true } });
      const save = spySave();
      const p = makePersistence();
      p.schedule({ panelOpen: () => true });
      p.flushAll();
      expect(lastData(save)).toEqual({
        foldedRoles: { overlay: true },
        foldedFolders: { a: true },
        panelOpen: true,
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
      p.schedule({ panelOpen: () => true });
      p.schedule({ panelOpen: () => false });
      p.flushAll();
      expect(save).toHaveBeenCalledTimes(1);
      expect((lastData(save) as { panelOpen: boolean }).panelOpen).toBe(false);
      save.mockRestore();
      vi.useRealTimers();
    });

    it("reuses one timer for repeated schedules and writes once", () => {
      vi.useFakeTimers();
      const save = spySave();
      const p = makePersistence();
      p.schedule({ foldedRoles: () => ({ overlay: true }) });
      p.schedule({ foldedFolders: () => ({ a: false }) });
      p.flushAll();
      expect(save).toHaveBeenCalledTimes(1);
      expect(lastData(save)).toEqual({
        foldedRoles: { overlay: true },
        foldedFolders: { a: false },
        panelOpen: undefined,
      });
      vi.advanceTimersByTime(CONST.SAVE_DEBOUNCE_MS + 50);
      expect(save).toHaveBeenCalledTimes(1);
      save.mockRestore();
      vi.useRealTimers();
    });

    it("flushAll and destroy settle the pending write once", () => {
      vi.useFakeTimers();
      const save = spySave();
      const p = makePersistence();
      p.schedule({ foldedRoles: () => ({ overlay: true }) });
      p.flushAll();
      p.destroy();
      expect(save).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(CONST.SAVE_DEBOUNCE_MS + 50);
      expect(save).toHaveBeenCalledTimes(1);
      save.mockRestore();
      vi.useRealTimers();
    });
  });
});
