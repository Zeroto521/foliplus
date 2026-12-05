// test/js/core/layer/command/extension — rejection codes are one vocabulary.
import { describe, expect, it } from "vitest";
import { EXTENSION_MAX_BYTES, extensionRejectionOf } from "#core/layer/index.js";

describe("extensionRejectionOf", () => {
  it("checks the plugin id for both writes", () => {
    expect(extensionRejectionOf("set", "bad", {})).toBe("plugin_id_invalid");
    expect(extensionRejectionOf("clear", "Acme.x")).toBe("plugin_id_invalid");
  });

  it("rejects a bad set value before apply", () => {
    expect(extensionRejectionOf("set", "acme.x")).toBe("invalid_value");
    expect(extensionRejectionOf("set", "acme.x", 1n)).toBe("invalid_value");
    expect(
      extensionRejectionOf("set", "acme.x", "x".repeat(EXTENSION_MAX_BYTES + 1)),
    ).toBe("over_quota");
  });

  it("accepts valid writes without inspecting the payload", () => {
    expect(extensionRejectionOf("set", "acme.x", { anything: [1, "two"] })).toBeNull();
    expect(extensionRejectionOf("clear", "acme.x")).toBeNull();
  });

  it("re-normalises once before accepting a value", () => {
    // The first stringify passes; the same rule in the doc normaliser rejects
    // a changing toJSON, so a rejected value can never reach apply.
    let calls = 0;
    const value = { toJSON: () => (++calls === 1 ? { ok: true } : undefined) };
    expect(extensionRejectionOf("set", "acme.x", value)).toBe("invalid_value");
  });
});
