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

    it("drops array-shaped and scalar opinion maps", () => {
      seedControl({ foldedRoles: ["overlay"], foldedFolders: "roads" });
      expect(makePersistence().load()).toEqual({
        version: CONTROL_RECORD_VERSION,
        foldedRoles: {},
        foldedFolders: {},
      });
    });

    it("treats a corrupt control record as empty", () => {
      window.localStorage.setItem(CONTROL_STORAGE.KEY, "{not json");
      expect(makePersistence().load()).toEqual({
        version: CONTROL_RECORD_VERSION,
        foldedRoles: {},
        foldedFolders: {},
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
      });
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
