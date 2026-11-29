// test/js/core/lifecycle/compatibility — component bundles must reject a different shared-runtime identity.
import { afterEach, describe, expect, it, vi } from "vitest";
import { type BuildIdentity, assertCompatible } from "#core/lifecycle/compatibility.js";

const identity: BuildIdentity = { version: "2.0.0", schema: "bbbbbbbbbbbb" };

const host = (buildIdentity?: BuildIdentity, onError = vi.fn()) => ({
  buildIdentity,
  onError,
});

describe("assertCompatible", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("stays silent when the component matches the shared runtime", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const onError = vi.fn();
    assertCompatible("ScaleControl", identity, host(identity, onError));
    expect(warn).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it("stays silent when an older shared runtime has no identity", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const onError = vi.fn();
    assertCompatible("ScaleControl", identity, host(undefined, onError));
    expect(warn).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it("reports a version mismatch through warn and the diagnostic hook", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const onError = vi.fn();
    assertCompatible(
      "ScaleControl",
      identity,
      host({ version: "1.0.0", schema: identity.schema }, onError),
    );
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain("ScaleControl");
    expect(String(warn.mock.calls[0][0])).toContain("2.0.0");
    expect(String(warn.mock.calls[0][0])).toContain("1.0.0");
    expect(onError).toHaveBeenCalledWith("component", expect.any(Error));
  });

  it("reports a schema mismatch even when the version matches", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const onError = vi.fn();
    assertCompatible(
      "ScaleControl",
      identity,
      host({ version: identity.version, schema: "aaaaaaaaaaaa" }, onError),
    );
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain("bbbbbbbbbbbb");
    expect(String(warn.mock.calls[0][0])).toContain("aaaaaaaaaaaa");
    expect(onError).toHaveBeenCalledWith("component", expect.any(Error));
  });

  it("never lets a throwing diagnostic hook take the component down", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const onError = vi.fn(() => {
      throw new Error("host hook boom");
    });
    expect(() =>
      assertCompatible(
        "ScaleControl",
        identity,
        host({ version: "1.0.0", schema: "aaaaaaaaaaaa" }, onError),
      ),
    ).not.toThrow();
    expect(onError).toHaveBeenCalledTimes(1);
  });
});
