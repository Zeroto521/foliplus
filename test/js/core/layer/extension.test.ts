// test/js/core/layer/extension — plugin namespace validation and pure doc writes.
import { describe, expect, it, vi } from "vitest";
import {
  EXTENSION_MAX_BYTES,
  type JsonValue,
  clearExtension,
  isExtensionId,
  isOrderDoc,
  normalizeExtensionValue,
  sanitizeExtensionMap,
  sanitizeOrderDoc,
  setExtension,
} from "#core/layer/index.js";

type TestDoc = { nodes: object; extensions?: Record<string, JsonValue> };

const doc = (extensions?: Record<string, JsonValue>): TestDoc => ({
  nodes: {},
  ...(extensions ? { extensions } : {}),
});

describe("extension namespace", () => {
  it("accepts only reverse-domain plugin ids", () => {
    expect(isExtensionId("acme.timeline")).toBe(true);
    expect(isExtensionId("acme.timeline-x")).toBe(true);
    for (const bad of ["nodot", "Acme.timeline", "acme..x", "acme.x/y", 42]) {
      expect(isExtensionId(bad)).toBe(false);
    }
  });

  it("round-trips JSON values and refuses non-serialisable or over-quota ones", () => {
    const value = { moment: 12, tags: ["a", null], nested: { ok: true } };
    expect(normalizeExtensionValue(value)).toEqual(value);
    expect(normalizeExtensionValue(0)).toBe(0);
    expect(normalizeExtensionValue(undefined)).toBeNull();
    expect(normalizeExtensionValue(() => 1)).toBeNull();
    expect(normalizeExtensionValue(1n)).toBeNull();
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(normalizeExtensionValue(cyclic)).toBeNull();
    expect(normalizeExtensionValue("x".repeat(EXTENSION_MAX_BYTES + 1))).toBeNull();
  });

  it("writes one plugin slot without touching siblings or top-level keys", () => {
    const sibling = { keep: "me" };
    const current = doc({ "acme.other": sibling });
    const next = setExtension(current, "acme.timeline", { moment: 1 });
    expect(Object.keys(next).sort()).toEqual(["extensions", "nodes"]);
    expect(next.extensions?.["acme.other"]).toBe(sibling);
    expect(next.extensions?.["acme.timeline"]).toEqual({ moment: 1 });
    expect(current.extensions?.["acme.timeline"]).toBeUndefined();
    const cleared = clearExtension(next, "acme.timeline");
    expect(cleared.extensions).toEqual({ "acme.other": sibling });
    expect(clearExtension(cleared, "absent")).toBe(cleared);
  });

  it("refuses a non-object extension map without touching siblings", () => {
    const warn = vi.fn();
    expect(sanitizeExtensionMap(undefined, warn)).toBeUndefined();
    expect(sanitizeExtensionMap([], warn)).toBeUndefined();
    expect(sanitizeExtensionMap(42, warn)).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
  });

  it("writes a fresh slot and no-ops on an unserialisable value", () => {
    const fresh = doc();
    expect(setExtension(fresh, "acme.x", { moment: 2 }).extensions).toEqual({
      "acme.x": { moment: 2 },
    });
    expect(fresh.extensions).toBeUndefined();
    const withSibling = doc({ "acme.other": { keep: true } });
    expect(setExtension(withSibling, "acme.x", undefined as unknown as JsonValue)).toBe(
      withSibling,
    );
  });

  it("drops one poisoned entry without losing its siblings", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const clean = { moment: 1 };
    const out = sanitizeExtensionMap(
      {
        "acme.timeline": clean,
        badkey: { x: 1 },
        "acme.over": "x".repeat(EXTENSION_MAX_BYTES + 1),
      },
      (message, ...args) => warn(message, ...args),
    );
    expect(out).toEqual({ "acme.timeline": clean });
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[0][0]).toContain("badkey");
    expect(warn.mock.calls[1][0]).toContain("acme.over");
    warn.mockRestore();
  });

  it("keeps the order when one saved plugin entry is poisoned", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const current = {
      nodes: { "layer:a": { kind: "layer", parent: null, rank: "a0" } },
      extensions: { "acme.timeline": { moment: 3 }, badkey: 1 },
    };
    expect(isOrderDoc(current)).toBe(true);
    const fixed = sanitizeOrderDoc(current)!;
    expect(fixed.nodes).toEqual(current.nodes);
    expect(fixed.extensions).toEqual({ "acme.timeline": { moment: 3 } });
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it("rejects a non-object extensions map but not a missing one", () => {
    expect(isOrderDoc({ nodes: {} })).toBe(true);
    expect(isOrderDoc({ nodes: {}, extensions: [] })).toBe(false);
    expect(sanitizeOrderDoc({ nodes: {}, extensions: null })).toBeNull();
  });
});
