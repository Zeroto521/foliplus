// test/js/script/check/merge-fidelity.pin.test.ts
// test/js/script/check/merge-fidelity.pin.test.ts - allowlist mainBlob pins.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadAllowlistPins } from "#script/check/merge-fidelity.mjs";

const repoWith = (entries: unknown): string => {
  const repo = mkdtempSync(join(tmpdir(), "merge-fid-pin-"));
  writeFileSync(join(repo, "allow.json"), JSON.stringify(entries));
  return repo;
};

describe("allowlist mainBlob pins", () => {
  it("keeps only non-empty string pins", () => {
    const repo = repoWith([
      { file: "F.txt", reason: "reviewed", mainBlob: "abc123" },
      { file: "E.txt", reason: "reviewed", mainBlob: "" },
      { file: "H.txt", reason: "reviewed" },
      { file: "D.txt", reason: "reviewed", mainBlob: null },
    ]);
    expect(loadAllowlistPins("allow.json", repo)).toEqual(
      new Map([
        ["F.txt", "abc123"],
        ["D.txt", null],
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
});
