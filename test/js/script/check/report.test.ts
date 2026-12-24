// test/js/script/check/report.test.ts — the shared guard verdict.
//
// The policy is the subject: details are the caller's text, the count summary
// is the reporter's, and the exit code is 0 only for an empty result. Every
// migrated guard relies on those three facts.
import { describe, expect, it, vi } from "vitest";
import { report } from "#script/check/report.mjs";

describe("report", () => {
  it("prints nothing and returns 0 for an empty result", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(report("guard", [])).toBe(0);
      expect(log).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
      error.mockRestore();
    }
  });

  it("prints one detail line per violation and one summary", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(report("guard", ["a.ts:1", "b.ts:2"])).toBe(1);
      expect(log.mock.calls).toEqual([["a.ts:1"], ["b.ts:2"]]);
      expect(error.mock.calls).toEqual([["guard: 2 violation(s)"]]);
    } finally {
      log.mockRestore();
      error.mockRestore();
    }
  });

  it("lets the caller format details and choose their stream", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const hits = [{ file: "a.ts", line: 3 }];
      expect(
        report("guard", hits, {
          format: hit => `${hit.file}:${hit.line}`,
          write: line => console.error(line),
        }),
      ).toBe(1);
      expect(log).not.toHaveBeenCalled();
      // The summary is always the reporter's, after the details.
      expect(error.mock.calls).toEqual([["a.ts:3"], ["guard: 1 violation(s)"]]);
    } finally {
      log.mockRestore();
      error.mockRestore();
    }
  });
});
