// test/js/script/check/merge-fidelity.pin.test.ts
// test/js/script/check/merge-fidelity.pin.test.ts - allowlist mainBlob pins.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isExcusedByPin, loadAllowlistPins } from "#script/check/merge-fidelity.mjs";

const repoWith = (entries: unknown): string => {
  const repo = mkdtempSync(join(tmpdir(), "merge-fid-pin-"));
  writeFileSync(join(repo, "allow.json"), JSON.stringify(entries));
  return repo;
};

describe("allowlist mainBlob pins", () => {
  it("keeps only non-empty string pins, and a null pin as absent-at-main", () => {
    const repo = repoWith([
      { file: "F.txt", reason: "reviewed", mainBlob: "abc123" },
      { file: "E.txt", reason: "reviewed", mainBlob: "" },
      { file: "H.txt", reason: "reviewed" },
      { file: "D.txt", reason: "reviewed", mainBlob: null },
    ]);
    expect(loadAllowlistPins("allow.json", repo)).toEqual(
      new Map([
        ["F.txt", new Set(["abc123"])],
        ["E.txt", new Set()],
        ["H.txt", new Set()],
        ["D.txt", new Set([null])],
      ]),
    );
    expect(loadAllowlistPins(null, repo)).toEqual(new Map());
  });

  it("rejects a non-string pin", () => {
    const repo = repoWith([{ file: "F.txt", reason: "reviewed", mainBlob: 7 }]);
    expect(() => loadAllowlistPins("allow.json", repo)).toThrow(
      "merge-fidelity allowlist mainBlob must be a string",
    );
  });

  it("honors every recorded pin for one file, not only the last one", () => {
    // The checked-in allowlist is append-only history, so one file can carry
    // several reviewed pins. Keying a map by file kept only the last entry and
    // silently dropped exemptions a reviewer had already approved.
    const repo = repoWith([
      { file: "F.txt", reason: "first review", mainBlob: "aaa" },
      { file: "F.txt", reason: "second review", mainBlob: "bbb" },
    ]);
    const allowlist = loadAllowlistPins("allow.json", repo);
    expect(allowlist.get("F.txt")).toEqual(new Set(["aaa", "bbb"]));
    // Every reviewed pin still excuses; content nobody reviewed does not.
    expect(isExcusedByPin(allowlist, "F.txt", "aaa")).toBe(true);
    expect(isExcusedByPin(allowlist, "F.txt", "bbb")).toBe(true);
    expect(isExcusedByPin(allowlist, "F.txt", "ccc")).toBe(false);
  });

  it("never excuses a file the allowlist does not name", () => {
    const repo = repoWith([{ file: "F.txt", reason: "reviewed", mainBlob: "aaa" }]);
    expect(isExcusedByPin(loadAllowlistPins("allow.json", repo), "G.txt", "aaa")).toBe(
      false,
    );
  });

  it("excuses by name an entry that carries no pin", () => {
    // No pin means the entry only names the file; the CLI reports it separately
    // as an unpinned entry, so the scan must not turn it into a violation.
    const repo = repoWith([{ file: "F.txt", reason: "reviewed" }]);
    expect(isExcusedByPin(loadAllowlistPins("allow.json", repo), "F.txt", "any")).toBe(
      true,
    );
  });

  it("normalizes a Windows path on both sides of the lookup", () => {
    const repo = repoWith([
      { file: ".\\nested\\F.txt", reason: "reviewed", mainBlob: "aaa" },
    ]);
    const allowlist = loadAllowlistPins("allow.json", repo);
    expect(isExcusedByPin(allowlist, "nested\\F.txt", "aaa")).toBe(true);
    expect(isExcusedByPin(allowlist, "nested/F.txt", "aaa")).toBe(true);
  });
});
