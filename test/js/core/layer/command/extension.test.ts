// test/js/core/layer/command/extension — rejection codes are one vocabulary.
import { describe, expect, it } from "vitest";
import { extensionRejectionOf } from "#core/layer/command/extension.js";
import { EXTENSION_MAX_BYTES } from "#core/layer/index.js";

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
});
