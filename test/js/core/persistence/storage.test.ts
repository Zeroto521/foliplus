// test/js/core/persistence/storage — the production StoragePort adapter.
//
// The kernel never touches localStorage itself; this port is the one seam and
// its only logic is forwarding each call to the platform helper with the
// record's component name (falling back to "persistence" when the caller has
// none). The tests pin that forwarding in both directions: the value lands
// under the record's key, and the component name reaches the platform warning.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { platformStorage } from "#core/persistence/storage.js";

/** Replace one Storage.prototype method for the duration of `fn`; jsdom's
 *  localStorage traps descriptor rewrites, so the prototype is the seam. */
const withStorageMethod = (
  name: "setItem" | "removeItem",
  value: () => never,
  fn: () => void,
): void => {
  const descriptor = Object.getOwnPropertyDescriptor(Storage.prototype, name)!;
  Object.defineProperty(Storage.prototype, name, { configurable: true, value });
  try {
    fn();
  } finally {
    Object.defineProperty(Storage.prototype, name, descriptor);
  }
};

describe("platformStorage", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reads a missing key as null and a stored envelope as its parsed value", () => {
    expect(platformStorage.read("foliplus_probe_map")).toBeNull();
    window.localStorage.setItem(
      "foliplus_probe_map",
      JSON.stringify({ version: 1, data: { nw: { lat: 1 } } }),
    );
    expect(platformStorage.read("foliplus_probe_map")).toEqual({
      version: 1,
      data: { nw: { lat: 1 } },
    });
  });

  it("writes under the record's key and removes it again", () => {
    expect(platformStorage.write("foliplus_probe_map", { version: 1 })).toBe(true);
    expect(JSON.parse(window.localStorage.getItem("foliplus_probe_map")!)).toEqual({
      version: 1,
    });
    expect(platformStorage.remove("foliplus_probe_map")).toBe(true);
    expect(window.localStorage.getItem("foliplus_probe_map")).toBeNull();
    // Nothing left to delete: the platform helper reports false, not an error.
    expect(platformStorage.remove("foliplus_probe_map")).toBe(false);
  });

  it("names the component in a write rejection, or 'persistence' without one", () => {
    withStorageMethod(
      "setItem",
      () => {
        throw new DOMException("quota", "QuotaExceededError");
      },
      () => {
        expect(platformStorage.write("named_key", { a: 1 }, "ExportControl")).toBe(
          false,
        );
        expect(console.warn).toHaveBeenCalledWith(
          expect.stringMatching(/^\[ExportControl\]/),
          expect.anything(),
        );
        expect(platformStorage.write("default_key", { a: 1 })).toBe(false);
        expect(console.warn).toHaveBeenCalledWith(
          expect.stringMatching(/^\[persistence\]/),
          expect.anything(),
        );
      },
    );
  });

  it("names the component in a remove rejection, or 'persistence' without one", () => {
    withStorageMethod(
      "removeItem",
      () => {
        throw new DOMException("blocked", "SecurityError");
      },
      () => {
        window.localStorage.setItem("gone", "x");
        expect(platformStorage.remove("gone", "SearchControl")).toBe(false);
        expect(console.warn).toHaveBeenCalledWith(
          expect.stringMatching(/^\[SearchControl\]/),
          expect.anything(),
        );
        expect(platformStorage.remove("gone")).toBe(false);
        expect(console.warn).toHaveBeenCalledWith(
          expect.stringMatching(/^\[persistence\]/),
          expect.anything(),
        );
      },
    );
  });
});
