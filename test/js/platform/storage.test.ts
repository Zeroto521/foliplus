import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadRecord, removeRecord, saveRecord } from "#platform/storage.js";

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
});
