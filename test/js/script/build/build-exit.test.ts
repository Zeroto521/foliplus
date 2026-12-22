import { describe, expect, it } from "vitest";
import { childExitCode } from "#script/build/build-exit.mjs";

// `spawnSync` reports `status: null` when the child died from a signal
// (POSIX). `process.exit(null)` exits 0, so the build must map that status to
// an explicit failure instead of forwarding it.
describe("childExitCode", () => {
  it("keeps a clean child exit at zero", () => {
    expect(childExitCode({ status: 0, signal: null })).toBe(0);
  });

  it("maps a signal-killed child (status null) to a non-zero code", () => {
    // The signal is what the caller reports; the code must never be 0.
    expect(childExitCode({ status: null, signal: "SIGKILL" })).toBe(1);
  });

  it("preserves a numeric non-zero child code", () => {
    expect(childExitCode({ status: 2, signal: null })).toBe(2);
  });
});
