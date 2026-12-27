// test/js/runtime/index.test.ts — the shared runtime's mixed-build guard.
//
// The shared runtime is inlined once per map, but a page can still execute two
// builds of it (two foliplus versions rendered into one HTML). The first build
// initializes the global namespace; the second is a silent no-op today, which is
// exactly the mixed behavior the guard reports. These tests re-import the
// module with a different build-time __FOLIPLUS_VERSION__ and assert one
// warning per mismatch, none for a same-build reload, and the diagnostic hook.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type FoliplusGlobal = typeof window.foliplus;

const DEFAULT_SCHEMA = "bfee2929ffc9";

const loadRuntime = async (
  version: string,
  schema: string = DEFAULT_SCHEMA,
): Promise<void> => {
  vi.resetModules();
  vi.stubGlobal("__FOLIPLUS_VERSION__", version);
  vi.stubGlobal("__FOLIPLUS_SCHEMA__", schema);
  await import("#foliplus/runtime/index.js");
};

const resetNamespace = (): void => {
  delete (window as unknown as { foliplus?: FoliplusGlobal }).foliplus;
};

const installErrorHook = (onError: (event: string, error: unknown) => void): void => {
  // Merge onto any existing foliplus object (e.g. a page schema stamp) instead
  // of replacing it — the hook test asserts the schema guard still sees the
  // page fingerprint alongside the diagnostic hook.
  const w = window as unknown as {
    foliplus?: Record<string, unknown>;
  };
  w.foliplus = { ...(w.foliplus ?? {}), onError };
};

/** Stamp the page's schema fingerprint, as the shared header does. */
const installPageSchema = (fingerprint: string): void => {
  (window as unknown as { foliplus?: { contractFingerprint?: string } }).foliplus = {
    contractFingerprint: fingerprint,
  };
};

describe("runtime mixed-build guard", () => {
  beforeEach(() => {
    resetNamespace();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("initializes the namespace from the first build without warning", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await loadRuntime("1.0.0");
    expect(window.foliplus.version).toBe("1.0.0");
    expect(window.foliplus.runtimeFingerprint).toBe(DEFAULT_SCHEMA);
    expect(window.foliplus.isInitialized).toBe(true);
    expect(warn).not.toHaveBeenCalled();
  });

  it("warns once when an older build loads after a newer one", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await loadRuntime("2.0.0");
    await loadRuntime("1.0.0");
    // The first build stays authoritative — the guard reports, it does not
    // re-initialize shared modules against a second build.
    expect(window.foliplus.version).toBe("2.0.0");
    expect(warn).toHaveBeenCalledTimes(1);
    const message = String(warn.mock.calls[0][0]);
    expect(message).toContain("mixed foliplus builds");
    expect(message).toContain("1.0.0");
    expect(message).toContain("2.0.0");
  });

  it("warns once when a newer build loads after an older one", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await loadRuntime("1.0.0");
    await loadRuntime("2.0.0");
    expect(window.foliplus.version).toBe("1.0.0");
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("does not warn when the same build loads twice", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await loadRuntime("1.0.0");
    await loadRuntime("1.0.0");
    expect(warn).not.toHaveBeenCalled();
  });

  it("reports through the global diagnostic hook with event runtime", async () => {
    const onError = vi.fn();
    installErrorHook(onError);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await loadRuntime("2.0.0");
    await loadRuntime("1.0.0");
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0][0]).toBe("runtime");
    expect(onError.mock.calls[0][1]).toBeInstanceOf(Error);
    const error = onError.mock.calls[0][1] as Error;
    expect(error.message).toMatch(/^\[runtime\] mixed foliplus builds on one page: /);
  });

  it("a throwing diagnostic hook never takes the runtime down", async () => {
    const onError = vi.fn(() => {
      throw new Error("host hook boom");
    });
    installErrorHook(onError);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await loadRuntime("2.0.0");
    await loadRuntime("1.0.0");
    expect(onError).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe("runtime schema-generation guard", () => {
  beforeEach(() => {
    resetNamespace();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("does not warn when the page schema matches the bundle schema", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    installPageSchema(DEFAULT_SCHEMA);
    await loadRuntime("1.0.0", DEFAULT_SCHEMA);
    expect(warn).not.toHaveBeenCalled();
  });

  it("warns once and reports through onError when the schema generations differ", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const onError = vi.fn();
    installPageSchema("000000000000");
    installErrorHook(onError);
    await loadRuntime("1.0.0", DEFAULT_SCHEMA);
    expect(warn).toHaveBeenCalledTimes(1);
    const message = String(warn.mock.calls[0][0]);
    expect(message).toContain("schema generation mismatch");
    expect(message).toContain(DEFAULT_SCHEMA);
    expect(message).toContain("000000000000");
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0][0]).toBe("runtime");
    expect(onError.mock.calls[0][1]).toBeInstanceOf(Error);
    const error = onError.mock.calls[0][1] as Error;
    expect(error.message).toMatch(/^\[runtime\] schema generation mismatch: /);
    expect(message.match(/\[runtime\]/g)).toHaveLength(1);
  });

  it("sees the stamp when installed in the shared header order", async () => {
    // Production order: _build_shared_header writes a page-data script (stamp
    // included) BEFORE the bundle IIFE. test/python/script/build/test_asset.py
    // pins that order; this test keeps the JS seam on the same side of import.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    installPageSchema("000000000000");
    await loadRuntime("1.0.0", DEFAULT_SCHEMA);
    expect(window.foliplus.contractFingerprint).toBe("000000000000");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain("schema generation mismatch");
  });

  it("does not warn when the page header predates the schema stamp", async () => {
    // An older shared header never writes window.foliplus.contractFingerprint;
    // the check must stay silent (the value is optional) rather than treating
    // a missing stamp as a mismatch.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await loadRuntime("1.0.0", DEFAULT_SCHEMA);
    expect(warn).not.toHaveBeenCalled();
  });

  it("warns once per page even when the runtime reloads (idempotent init)", async () => {
    // The mismatch is reported only on first initialization — a reload keeps
    // foliplus.isInitialized true, so a second import must not re-warn.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    installPageSchema("000000000000");
    await loadRuntime("1.0.0", DEFAULT_SCHEMA);
    await loadRuntime("1.0.0", DEFAULT_SCHEMA);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
