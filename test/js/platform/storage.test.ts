import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createPersisted,
  hasRecord,
  loadRecord,
  loadVersioned,
  loadVersionedObject,
  removeRecord,
  saveRecord,
  saveVersioned,
  saveVersionedObject,
} from "#platform/storage.js";

// jsdom implements Storage#getOwnPropertyDescriptor as a trap that throws on
// any descriptor rewrite, so vi.spyOn(localStorage, "setItem") silently no-ops
// — the native method keeps running and the stub never fires. Replace the
// property descriptor instead, and restore it after each failing test.
let restore: (() => void) | undefined;
const runWithSetItem = (
  implementation: (key: string, value: string) => void,
  fn: () => void,
): void => {
  const descriptor = Object.getOwnPropertyDescriptor(
    Storage.prototype,
    "setItem",
  ) as PropertyDescriptor;
  restore = () => Object.defineProperty(Storage.prototype, "setItem", descriptor);
  Object.defineProperty(Storage.prototype, "setItem", {
    configurable: true,
    value: implementation,
  });
  try {
    fn();
  } finally {
    restore();
    restore = undefined;
  }
};

afterEach(() => {
  restore?.();
});

describe("storage", () => {
  beforeEach(() => {
    vi.stubGlobal("console", { warn: vi.fn() });
  });

  it("returns null when key does not exist", () => {
    expect(loadRecord("nonexistent")).toBeNull();
  });

  it("saves and loads JSON values", () => {
    saveRecord("test_key", { foo: "bar" });
    expect(loadRecord("test_key")).toEqual({ foo: "bar" });
  });

  it("returns null for corrupted JSON", () => {
    window.localStorage.setItem("bad", "not json");
    expect(loadRecord("bad")).toBeNull();
    expect(console.warn).toHaveBeenCalled();
  });

  it("handles primitive values", () => {
    saveRecord("num", 42);
    expect(loadRecord("num")).toBe(42);
  });

  it("reports a write as landed on the default path", () => {
    expect(saveRecord("ok", { a: 1 })).toBe(true);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it("reports false when the backend rejects with QuotaExceededError", () => {
    runWithSetItem(
      () => {
        throw new DOMException("quota", "QuotaExceededError");
      },
      () => {
        expect(saveRecord("denied", { a: 1 })).toBe(false);
        expect(console.warn).toHaveBeenCalled();
      },
    );
  });

  it("surfaces any rejected write, not only quota exhaustion", () => {
    // Security policies, private-mode restrictions, and the Storage Event API's
    // synchronous throw all surface as non-Quota errors.
    runWithSetItem(
      () => {
        throw new Error("blocked");
      },
      () => {
        expect(saveRecord("blocked", { a: 1 })).toBe(false);
      },
    );
  });

  it("still reports a write as landed when the backend swallows it", () => {
    // Some sandboxed iframes accept a write and drop it without throwing —
    // saveRecord() can only observe a throw, so that case reports landed.
    runWithSetItem(
      () => {},
      () => {
        expect(saveRecord("silent", { a: 1 })).toBe(true);
        expect(console.warn).not.toHaveBeenCalled();
      },
    );
  });

  describe("hasRecord", () => {
    it("reports a key's presence even when its JSON cannot be parsed", () => {
      expect(hasRecord("missing")).toBe(false);
      window.localStorage.setItem("bad-json", "{not json");
      expect(hasRecord("bad-json")).toBe(true);
      expect(loadRecord("bad-json")).toBeNull();
      window.localStorage.removeItem("bad-json");
    });
  });

  describe("removeRecord", () => {
    it("returns true when the key existed and was deleted", () => {
      window.localStorage.setItem("del_key", JSON.stringify({ a: 1 }));
      expect(removeRecord("del_key")).toBe(true);
      expect(window.localStorage.getItem("del_key")).toBeNull();
    });

    it("returns false when the key did not exist", () => {
      expect(removeRecord("missing_key")).toBe(false);
    });

    it("returns false and warns when getItem throws", () => {
      const descriptor = Object.getOwnPropertyDescriptor(
        Storage.prototype,
        "getItem",
      ) as PropertyDescriptor;
      Object.defineProperty(Storage.prototype, "getItem", {
        configurable: true,
        value: () => {
          throw new DOMException("blocked", "SecurityError");
        },
      });
      try {
        expect(removeRecord("blocked_key")).toBe(false);
        expect(console.warn).toHaveBeenCalled();
      } finally {
        Object.defineProperty(Storage.prototype, "getItem", descriptor);
      }
    });

    it("passes a custom caller name to the warning", () => {
      window.localStorage.setItem("named", "x");
      expect(removeRecord("named", "MyControl")).toBe(true);
      expect(console.warn).not.toHaveBeenCalled();
    });
  });

  describe("saveVersioned", () => {
    it("writes a versioned envelope with the default data field", () => {
      expect(saveVersioned("k", { data: [1, 2], version: 1 })).toBe(true);
      expect(JSON.parse(window.localStorage.getItem("k")!)).toEqual({
        version: 1,
        data: [1, 2],
      });
    });

    it("respects a custom data field and caller name", () => {
      saveVersioned("k", {
        data: [1, 2],
        version: 1,
        name: "Measure",
        dataField: "items",
      });
      expect(JSON.parse(window.localStorage.getItem("k")!)).toEqual({
        version: 1,
        items: [1, 2],
      });
    });

    it("reports false when the backend rejects", () => {
      runWithSetItem(
        () => {
          throw new DOMException("quota", "QuotaExceededError");
        },
        () => {
          expect(saveVersioned("k", { data: [1], version: 1 })).toBe(false);
        },
      );
    });
  });

  describe("loadVersioned", () => {
    it("unwraps a versioned envelope with the default data field", () => {
      window.localStorage.setItem("k", JSON.stringify({ version: 1, data: [1, 2] }));
      expect(loadVersioned("k")).toEqual([1, 2]);
    });

    it("unwraps a versioned envelope with a custom data field", () => {
      window.localStorage.setItem("k", JSON.stringify({ version: 1, items: [1, 2] }));
      expect(
        loadVersioned<unknown>("k", { name: "Measure", dataField: "items" }),
      ).toEqual([1, 2]);
    });

    it("returns a legacy bare array as-is", () => {
      window.localStorage.setItem("k", JSON.stringify([1, 2]));
      expect(loadVersioned("k")).toEqual([1, 2]);
    });

    it("returns null when the key is missing", () => {
      expect(loadVersioned("k")).toBeNull();
    });

    it("returns null for corrupted JSON", () => {
      window.localStorage.setItem("k", "not json");
      expect(loadVersioned("k")).toBeNull();
    });

    it("returns null for a non-array, non-object value", () => {
      window.localStorage.setItem("k", JSON.stringify("string"));
      expect(loadVersioned("k")).toBeNull();
    });

    it("returns null for an object whose data field is missing", () => {
      window.localStorage.setItem("k", JSON.stringify({ version: 1 }));
      expect(loadVersioned("k")).toBeNull();
    });

    it("returns null for an object whose data field is not an array", () => {
      window.localStorage.setItem(
        "k",
        JSON.stringify({ version: 1, data: "not-array" }),
      );
      expect(loadVersioned("k")).toBeNull();
    });
  });

  describe("createPersisted", () => {
    it("writes through synchronously with debounceMs=0", () => {
      const saveMock = vi.fn(() => true);
      const p = createPersisted({
        save: saveMock,
        debounceMs: 0,
      });
      p.schedule();
      expect(saveMock).toHaveBeenCalledTimes(1);
    });

    it("coalesces writes with debounceMs>0", () => {
      vi.useFakeTimers();
      const saveMock = vi.fn(() => true);
      const p = createPersisted({
        save: saveMock,
        debounceMs: 100,
      });
      p.schedule();
      p.schedule();
      p.schedule();
      expect(saveMock).not.toHaveBeenCalled();
      vi.advanceTimersByTime(100);
      expect(saveMock).toHaveBeenCalledTimes(1);
      vi.useRealTimers();
    });

    it("flush writes the pending save and prevents the debounce from firing again", () => {
      vi.useFakeTimers();
      const saveMock = vi.fn(() => true);
      const p = createPersisted({
        save: saveMock,
        debounceMs: 100,
      });
      p.schedule();
      p.flush();
      expect(saveMock).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(100);
      expect(saveMock).toHaveBeenCalledTimes(1);
      vi.useRealTimers();
    });

    it("flush is a no-op when nothing is pending", () => {
      const saveMock = vi.fn(() => true);
      const p = createPersisted({
        save: saveMock,
        debounceMs: 100,
      });
      // No schedule() call: no pending write, so flush must not fire the save.
      p.flush();
      expect(saveMock).not.toHaveBeenCalled();
    });

    it("flush is idempotent after the pending write fires", () => {
      const saveMock = vi.fn(() => true);
      const p = createPersisted({
        save: saveMock,
        debounceMs: 100,
      });
      p.schedule();
      p.flush();
      // Second flush after the pending write has fired: no new schedule, so
      // it must be a no-op rather than a second write.
      p.flush();
      expect(saveMock).toHaveBeenCalledTimes(1);
    });

    it("cancel drops a pending write", () => {
      vi.useFakeTimers();
      const saveMock = vi.fn(() => true);
      const p = createPersisted({
        save: saveMock,
        debounceMs: 100,
      });
      p.schedule();
      p.cancel();
      vi.advanceTimersByTime(200);
      expect(saveMock).not.toHaveBeenCalled();
      vi.useRealTimers();
    });

    it("cancel is a no-op with write-through", () => {
      const saveMock = vi.fn(() => true);
      const p = createPersisted({
        save: saveMock,
        debounceMs: 0,
      });
      p.schedule();
      p.cancel();
      expect(saveMock).toHaveBeenCalledTimes(1);
    });

    it("calls onFlushError when save throws during schedule", () => {
      const onFlushError = vi.fn();
      const p = createPersisted({
        save: () => {
          throw new Error("quota");
        },
        debounceMs: 0,
        onFlushError,
      });
      p.schedule();
      expect(onFlushError).toHaveBeenCalledWith(new Error("quota"));
    });

    it("calls onFlushError when save returns false", () => {
      // Storage.saveRecord returns false when the backend rejects the write (quota,
      // private mode). A caller that treats every `saveRecord()` return as success
      // would silently drop data.
      const onFlushError = vi.fn();
      const p = createPersisted({
        save: () => false,
        debounceMs: 0,
        onFlushError,
      });
      p.schedule();
      expect(onFlushError).toHaveBeenCalledTimes(1);
    });

    it("does not call onFlushError when save returns true", () => {
      const onFlushError = vi.fn();
      const p = createPersisted({
        save: () => true,
        debounceMs: 0,
        onFlushError,
      });
      p.schedule();
      expect(onFlushError).not.toHaveBeenCalled();
    });
  });
});
describe("versioned objects", () => {
  it("returns the payload when the stored version matches", () => {
    window.localStorage.setItem("obj", JSON.stringify({ version: 3, data: { a: 1 } }));
    expect(loadVersionedObject("obj", { version: 3 })).toEqual({ a: 1 });
  });

  it("migrates the payload of a different version and hands it the old number", () => {
    window.localStorage.setItem("obj", JSON.stringify({ version: 1, data: { a: 1 } }));
    const migrate = vi.fn((data: unknown, version: number | null) => ({
      ...(data as object),
      from: version,
    }));
    expect(loadVersionedObject("obj", { version: 3, migrate })).toEqual({
      a: 1,
      from: 1,
    });
    expect(migrate).toHaveBeenCalledWith({ a: 1 }, 1);
  });

  it("migrates a legacy flat object that carries no version", () => {
    window.localStorage.setItem("obj", JSON.stringify({ items: ["a"] }));
    const migrate = vi.fn((data: unknown, version: number | null) => ({
      items: (data as { items: string[] }).items,
      from: version,
    }));
    expect(loadVersionedObject("obj", { version: 2, migrate })).toEqual({
      items: ["a"],
      from: null,
    });
    expect(migrate).toHaveBeenCalledWith({ items: ["a"] }, null);
  });

  it("migrates a legacy flat record that stamps the current version on itself", () => {
    // Pre-envelope consumers wrote `{ version, ...fields }` with the version on
    // the payload. The reader still hands that shape to the migrator, so a
    // consumer does not need a second version reader to accept its own history.
    window.localStorage.setItem("obj", JSON.stringify({ version: 2, items: ["a"] }));
    const migrate = vi.fn((data: unknown, version: number | null) => ({
      items: (data as { items: string[] }).items,
      from: version,
    }));
    expect(loadVersionedObject("obj", { version: 2, migrate })).toEqual({
      items: ["a"],
      from: 2,
    });
    expect(migrate).toHaveBeenCalledWith({ version: 2, items: ["a"] }, 2);
  });

  it("discards a legacy flat record when there is no migrate", () => {
    window.localStorage.setItem("obj", JSON.stringify({ version: 2, items: ["a"] }));
    expect(loadVersionedObject("obj", { version: 2 })).toBeNull();
  });

  it("discards a record of a different version when there is no migrate", () => {
    window.localStorage.setItem("obj", JSON.stringify({ version: 1, data: { a: 1 } }));
    expect(loadVersionedObject("obj", { version: 2 })).toBeNull();
  });

  it("discards an unversioned record when there is no migrate", () => {
    window.localStorage.setItem("obj", JSON.stringify({ a: 1 }));
    expect(loadVersionedObject("obj", { version: 2 })).toBeNull();
  });

  it("discards the record when the migration refuses it", () => {
    window.localStorage.setItem("obj", JSON.stringify({ version: 1, data: { a: 1 } }));
    expect(loadVersionedObject("obj", { version: 2, migrate: () => null })).toBeNull();
  });

  it("returns null when the envelope has no data field", () => {
    window.localStorage.setItem("obj", JSON.stringify({ version: 2 }));
    expect(loadVersionedObject("obj", { version: 2 })).toBeNull();
  });

  it("returns null when the key is missing", () => {
    expect(loadVersionedObject("missing", { version: 1 })).toBeNull();
  });

  it("returns null for corrupted JSON", () => {
    window.localStorage.setItem("obj", "not json");
    expect(loadVersionedObject("obj", { version: 1 })).toBeNull();
    expect(console.warn).toHaveBeenCalled();
  });

  it("writes the versioned envelope", () => {
    expect(saveVersionedObject("obj", { data: { a: 1 }, version: 2 })).toBe(true);
    expect(JSON.parse(window.localStorage.getItem("obj")!)).toEqual({
      version: 2,
      data: { a: 1 },
    });
  });

  it("reports false when the backend rejects the write", () => {
    runWithSetItem(
      () => {
        throw new DOMException("quota", "QuotaExceededError");
      },
      () => {
        expect(saveVersionedObject("obj", { data: { a: 1 }, version: 2 })).toBe(false);
      },
    );
  });
});
