// test/js/core/lifecycle/compatibility — component bundles must diagnose a different shared-runtime identity.
import { afterEach, describe, expect, it, vi } from "vitest";
import { assertCompatible } from "#core/lifecycle/index.js";

const expectedVersion = "2.0.0";
const expectedSchema = "bbbbbbbbbbbb";

const host = (version?: string, runtimeFingerprint?: string, onError = vi.fn()) => ({
  version,
  runtimeFingerprint,
  onError,
});

describe("assertCompatible", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("stays silent when the component matches the shared runtime", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const onError = vi.fn();
    assertCompatible(
      "MatchControl",
      expectedVersion,
      expectedSchema,
      host(expectedVersion, expectedSchema, onError),
    );
    expect(warn).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it("stays silent when an older shared runtime has no flat identity", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const onError = vi.fn();
    assertCompatible(
      "LegacyControl",
      expectedVersion,
      expectedSchema,
      host(undefined, undefined, onError),
    );
    expect(warn).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it("stays silent when either runtime field is not a string", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const onError = vi.fn();
    assertCompatible(
      "PartialControl",
      expectedVersion,
      expectedSchema,
      host(expectedVersion, undefined, onError),
    );
    assertCompatible(
      "PartialControl",
      expectedVersion,
      expectedSchema,
      host(undefined, expectedSchema, onError),
    );
    expect(warn).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it("reports a version mismatch through warn and the diagnostic hook", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const onError = vi.fn();
    assertCompatible(
      "VersionMismatchControl",
      expectedVersion,
      expectedSchema,
      host("1.0.0", expectedSchema, onError),
    );
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain("VersionMismatchControl");
    expect(String(warn.mock.calls[0][0])).toContain(expectedVersion);
    expect(String(warn.mock.calls[0][0])).toContain("1.0.0");
    expect(String(warn.mock.calls[0][0])).toContain("diagnostic only");
    expect(onError).toHaveBeenCalledWith("component", expect.any(Error));
    const error = onError.mock.calls[0][1] as Error;
    expect(error.message).toMatch(
      /^\[runtime\] mixed foliplus builds: VersionMismatchControl /,
    );
  });

  it("reports a schema mismatch even when the version matches", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const onError = vi.fn();
    assertCompatible(
      "SchemaMismatchControl",
      expectedVersion,
      expectedSchema,
      host(expectedVersion, "aaaaaaaaaaaa", onError),
    );
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain(expectedSchema);
    expect(String(warn.mock.calls[0][0])).toContain("aaaaaaaaaaaa");
    expect(onError).toHaveBeenCalledWith("component", expect.any(Error));
  });

  it("reports a default-host mismatch through window.foliplus", () => {
    const saved = window.foliplus;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const onError = vi.fn();
    try {
      window.foliplus = {
        version: expectedVersion,
        runtimeFingerprint: "aaaaaaaaaaaa",
        onError,
      } as unknown as typeof window.foliplus;
      assertCompatible("DefaultHostMismatchControl", expectedVersion, expectedSchema);
      assertCompatible("DefaultHostMismatchControl", expectedVersion, expectedSchema);
    } finally {
      window.foliplus = saved;
    }
    expect(warn).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain("aaaaaaaaaaaa");
  });

  it("reports a mismatching component name only once per page", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const onError = vi.fn();
    const runtime = host("1.0.0", "aaaaaaaaaaaa", onError);
    assertCompatible("RepeatedControl", expectedVersion, expectedSchema, runtime);
    assertCompatible("RepeatedControl", expectedVersion, expectedSchema, runtime);
    assertCompatible("OtherControl", expectedVersion, expectedSchema, runtime);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(onError).toHaveBeenCalledTimes(2);
  });

  it("never lets a throwing diagnostic hook take the component down", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const onError = vi.fn(() => {
      throw new Error("host hook boom");
    });
    expect(() =>
      assertCompatible(
        "ThrowingHookControl",
        expectedVersion,
        expectedSchema,
        host("1.0.0", "aaaaaaaaaaaa", onError),
      ),
    ).not.toThrow();
    expect(onError).toHaveBeenCalledTimes(1);
  });
});
