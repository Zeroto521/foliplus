// platform/log — namespaced diagnostics. Covers the `[<name>] ` shape shared by
// log lines and thrown messages, plus argument forwarding. Thrown values stay
// plain `new Error(...)` / `new TypeError(...)`, so instanceof/name/stack come
// from the runtime, not from here.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLogger } from "#platform/log.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("msg", () => {
  it("prefixes with a space separator", () => {
    expect(createLogger("MeasureControl").msg("point has no lng/lat")).toBe(
      "[MeasureControl] point has no lng/lat",
    );
  });

  it("keeps the prefix on quoted messages", () => {
    expect(
      createLogger("LayerRegistry").msg('read-only method "push" is blocked'),
    ).toBe('[LayerRegistry] read-only method "push" is blocked');
  });
});

describe("createLogger", () => {
  it("warn() prefixes with [<name>] and forwards args", () => {
    const warn = vi.fn();
    vi.stubGlobal("console", { warn });
    const err = new Error("boom");
    createLogger("MeasureControl").warn("export failed:", err);
    expect(warn).toHaveBeenCalledWith("[MeasureControl] export failed:", err);
  });

  it("error() prefixes with [<name>] and forwards args", () => {
    const error = vi.fn();
    vi.stubGlobal("console", { error });
    createLogger("foliplus").error("gcoord library failed to load", "GCJ02");
    expect(error).toHaveBeenCalledWith(
      "[foliplus] gcoord library failed to load",
      "GCJ02",
    );
  });

  it("warn() and error() share one bound prefix", () => {
    const warn = vi.fn();
    const error = vi.fn();
    vi.stubGlobal("console", { warn, error });
    const log = createLogger("LayerControl");
    log.warn("first");
    log.error("second");
    expect(warn).toHaveBeenCalledWith("[LayerControl] first");
    expect(error).toHaveBeenCalledWith("[LayerControl] second");
  });
});

describe("one shape, two deliveries", () => {
  it("a log line and a thrown message differ only in delivery", () => {
    const warn = vi.fn();
    vi.stubGlobal("console", { warn });
    const log = createLogger("LayerControl");
    log.warn("dropped stale ids");
    expect(warn).toHaveBeenCalledWith("[LayerControl] dropped stale ids");
    expect(log.msg("dropped stale ids")).toBe("[LayerControl] dropped stale ids");
  });
});

describe("unstubbed console", () => {
  // Every other case here stubs the console object, so the stub is what gets
  // exercised — not whether log() reaches the real one. These are the ones
  // that break if createLogger captured console.warn at module-import time
  // instead of resolving console on each call: the module would then hold
  // jsdom's console forever and never see a test-level replacement.
  it("warn() and error() resolve console per call, not at import time", () => {
    const warn = vi.fn();
    const error = vi.fn();
    vi.spyOn(console, "warn").mockImplementation(warn);
    vi.spyOn(console, "error").mockImplementation(error);
    const log = createLogger("MeasureControl");
    log.warn("line");
    log.error("line");
    expect(warn).toHaveBeenCalledWith("[MeasureControl] line");
    expect(error).toHaveBeenCalledWith("[MeasureControl] line");
  });

  it("forwards the error as a separate arg, preserving its class", () => {
    const warn = vi.fn();
    vi.spyOn(console, "warn").mockImplementation(warn);
    const err = new TypeError("boom");
    createLogger("foliplus").warn("CRS probe failed:", err);
    expect(warn.mock.calls[0][0]).toBe("[foliplus] CRS probe failed:");
    expect(warn.mock.calls[0][1]).toBe(err);
    expect(warn.mock.calls[0].length).toBe(2);
  });
});

describe("thunk names", () => {
  it("does not read the name when the logger is created", () => {
    const name = vi.fn(() => "LateControl");
    createLogger(name);
    expect(name).not.toHaveBeenCalled();
  });

  it("resolves on every output, so a name switch is followed", () => {
    let name = "FirstControl";
    const log = createLogger(() => name);
    expect(log.msg("one")).toBe("[FirstControl] one");
    name = "SecondControl";
    expect(log.msg("two")).toBe("[SecondControl] two");
  });

  it("resolves per console call and forwards the remaining args", () => {
    const warn = vi.fn();
    const error = vi.fn();
    const debug = vi.fn();
    vi.stubGlobal("console", { warn, error, debug });
    let name = "FirstControl";
    const log = createLogger(() => name);
    const detail = new Error("boom");
    log.warn("w", detail);
    name = "SecondControl";
    log.error("e");
    log.debug("d");
    expect(warn).toHaveBeenCalledWith("[FirstControl] w", detail);
    expect(error).toHaveBeenCalledWith("[SecondControl] e");
    expect(debug).toHaveBeenCalledWith("[SecondControl] d");
  });

  it("msg never calls the console", () => {
    const warn = vi.fn();
    vi.stubGlobal("console", { warn });
    const log = createLogger(() => "ThunkControl");
    expect(log.msg("plain")).toBe("[ThunkControl] plain");
    expect(warn).not.toHaveBeenCalled();
  });

  it("a throwing name source surfaces at output time, not at creation", () => {
    const warn = vi.fn();
    vi.stubGlobal("console", { warn });
    const log = createLogger(() => {
      throw new Error("name source failed");
    });
    expect(() => log.warn("x")).toThrow("name source failed");
    expect(warn).not.toHaveBeenCalled();
  });
});
