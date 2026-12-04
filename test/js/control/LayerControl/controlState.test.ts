// test/js/control/LayerControl/controlState — map-scoped control-local fold record.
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
    JSON.stringify({ version: CONTROL_RECORD_VERSION, data }),
  );
};

const seedLegacy = (record: unknown) => {
  window.localStorage.setItem(CONST.STORAGE.KEY, JSON.stringify(record));
};

const spySave = () =>
  vi.spyOn(Storage, "saveVersionedObject").mockImplementation(() => true);

const lastData = (save: ReturnType<typeof spySave>) =>
  (save.mock.calls.at(-1)![1] as { data: unknown }).data;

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
      });
    });

    it("falls back to the raw legacy layer_state envelope", () => {
      seedLegacy({
        version: 6,
        data: {
          foldedRoles: { overlay: true },
          foldedFolders: { "overlay::roads": false },
        },
      });
      expect(makePersistence().load()).toEqual({
        version: CONTROL_RECORD_VERSION,
        foldedRoles: { overlay: true },
        foldedFolders: { "overlay::roads": false },
      });
    });

    it("falls back to a flat legacy record and drops an array-shaped role map", () => {
      seedLegacy({ version: 5, foldedRoles: ["OVERLAYS"] });
      expect(makePersistence().load()).toEqual({
        version: CONTROL_RECORD_VERSION,
        foldedRoles: {},
        foldedFolders: {},
      });
    });

    it("does not fall back once the control key exists, even when corrupt", () => {
      seedLegacy({ foldedRoles: { overlay: true } });
      window.localStorage.setItem(CONTROL_STORAGE.KEY, "{not json");
      expect(makePersistence().load()).toEqual({
        version: CONTROL_RECORD_VERSION,
        foldedRoles: {},
        foldedFolders: {},
      });
    });
  });

  describe("schedule", () => {
    it("migrates the legacy opinions on the first write and leaves the old key untouched", () => {
      vi.useFakeTimers();
      seedLegacy({ foldedRoles: { overlay: true } });
      const oldRaw = window.localStorage.getItem(CONST.STORAGE.KEY);
      const save = spySave();
      const p = makePersistence();
      p.schedule({ foldedFolders: () => ({ "overlay::roads": true }) });
      vi.advanceTimersByTime(CONST.SAVE_DEBOUNCE_MS + 50);

      expect(save).toHaveBeenCalledTimes(1);
      expect(save.mock.calls[0][0]).toBe(CONTROL_STORAGE.KEY);
      expect(lastData(save)).toEqual({
        version: CONTROL_RECORD_VERSION,
        foldedRoles: { overlay: true },
        foldedFolders: { "overlay::roads": true },
      });
      expect(window.localStorage.getItem(CONST.STORAGE.KEY)).toBe(oldRaw);
      expect(save.mock.calls[0][0]).toBe(CONTROL_STORAGE.KEY);
      save.mockRestore();
      vi.useRealTimers();
    });

    it("merges only the scheduled dimensions", () => {
      vi.useFakeTimers();
      seedControl({ foldedRoles: { overlay: true }, foldedFolders: { a: true } });
      const save = spySave();
      const p = makePersistence();
      p.schedule({ foldedRoles: () => ({ base: false }) });
      p.flushAll();
      expect(lastData(save)).toEqual({
        version: CONTROL_RECORD_VERSION,
        foldedRoles: { base: false },
        foldedFolders: { a: true },
      });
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
