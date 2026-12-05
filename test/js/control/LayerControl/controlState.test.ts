// test/js/control/LayerControl/controlState — map-scoped control-local fold + panel-open record.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Storage from "#platform/storage.js";
import * as CONST from "#control/LayerControl/const.js";
import { ControlStatePersistence } from "#control/LayerControl/controlState.js";

// The owner exposes its single-source key and shape version as class members:
// tests read the same values production uses without new top-level exports.
const CONTROL_STORAGE = { KEY: ControlStatePersistence.storageKey };
const CONTROL_RECORD_VERSION = ControlStatePersistence.recordVersion;

const makePersistence = () => new ControlStatePersistence();

const seedControl = (data: unknown) => {
  window.localStorage.setItem(
    CONTROL_STORAGE.KEY,
    JSON.stringify({
      version: 1,
      ui: {
        version: CONTROL_RECORD_VERSION,
        foldedRoles: (data as any).foldedRoles ?? {},
        foldedFolders: (data as any).foldedFolders ?? {},
        panelOpen: (data as any).panelOpen ?? false,
      },
    }),
  );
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
        foldedFolders: { "overlay::roads": true, "overlay::water": "yes" },
      });
      expect(makePersistence().load()).toEqual({
        version: CONTROL_RECORD_VERSION,
        foldedRoles: { overlay: true, base: false },
        foldedFolders: { "overlay::roads": true },
        panelOpen: false,
      });
    });

    it("drops array-shaped and scalar opinion maps", () => {
      seedControl({ foldedRoles: ["overlay"], foldedFolders: "roads" });
      expect(makePersistence().load()).toEqual({
        version: CONTROL_RECORD_VERSION,
        foldedRoles: {},
        foldedFolders: {},
        panelOpen: false,
      });
    });

    it("treats a corrupt control record as empty", () => {
      window.localStorage.setItem(CONTROL_STORAGE.KEY, "{not json");
      expect(makePersistence().load()).toEqual({
        version: CONTROL_RECORD_VERSION,
        foldedRoles: {},
        foldedFolders: {},
        panelOpen: false,
      });
    });

    it("reads the panel-open intent and rejects a non-boolean", () => {
      seedControl({ panelOpen: true });
      expect(makePersistence().load().panelOpen).toBe(true);

      // A persisted scalar is trusted only in its exact type: a coercible
      // string is a corrupt value, not an intent the user expressed.
      seedControl({ panelOpen: "yes" });
      expect(makePersistence().load().panelOpen).toBe(false);
    });

    it("reads a v1 record as closed and keeps its fold opinions", () => {
      // The record written before panelOpen existed: version 1, fold maps only.
      // The missing scalar takes the default; the version is a shape marker,
      // not a dispatch branch, so the folds are not discarded.
      window.localStorage.setItem(
        CONTROL_STORAGE.KEY,
        JSON.stringify({
          version: 1,
          ui: { version: 1, foldedRoles: { overlay: true } },
        }),
      );
      expect(makePersistence().load()).toEqual({
        version: CONTROL_RECORD_VERSION,
        foldedRoles: { overlay: true },
        foldedFolders: {},
        panelOpen: false,
      });
    });

    it("ignores fold opinions left in the old layer_state key", () => {
      window.localStorage.setItem(
        CONST.STORAGE.KEY,
        JSON.stringify({ foldedRoles: { overlay: true } }),
      );
      expect(makePersistence().load()).toEqual({
        version: CONTROL_RECORD_VERSION,
        foldedRoles: {},
        foldedFolders: {},
        panelOpen: false,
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
        version: CONTROL_RECORD_VERSION,
        foldedRoles: { base: false },
        foldedFolders: { a: true },
        panelOpen: false,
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
        version: CONTROL_RECORD_VERSION,
        foldedRoles: { overlay: true },
        foldedFolders: { b: false },
        panelOpen: false,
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
        version: CONTROL_RECORD_VERSION,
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
        version: CONTROL_RECORD_VERSION,
        foldedRoles: { overlay: true },
        foldedFolders: { a: false },
        panelOpen: false,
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
