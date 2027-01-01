// test/js/script/build/prettier-config.test.ts
// The one Prettier config resolution every emitter formats its output with.
import { describe, expect, it, vi } from "vitest";
import { PRETTIER_OPTIONS } from "#script/build/prettier-config.mjs";

describe("PRETTIER_OPTIONS", () => {
  it("resolves the repo config from package.json", () => {
    // A file path, not a directory: for a directory resolveConfig() searches
    // from that directory's parent, which once found a sibling checkout's
    // config locally and nothing in CI.
    const config = PRETTIER_OPTIONS;
    expect(Object.keys(config).length).toBeGreaterThan(0);
    expect(Array.isArray(config.plugins)).toBe(true);
    expect(Array.isArray(config.importOrder)).toBe(true);
  });

  it("falls back to {} when resolveConfig returns null", async () => {
    vi.doMock("prettier", () => ({
      resolveConfig: vi.fn().mockResolvedValue(null),
      format: vi.fn().mockResolvedValue("formatted"),
    }));
    vi.resetModules();
    try {
      const mod = await import("#script/build/prettier-config.mjs");
      expect(mod.PRETTIER_OPTIONS).toEqual({});
    } finally {
      vi.doUnmock("prettier");
      vi.resetModules();
    }
  });
});
