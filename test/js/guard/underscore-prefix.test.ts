// Own-code leading underscores are reserved for Leaflet's private API names.
// These four identifiers were renamed to semantic names; this guard keeps the
// old spellings from creeping back into production JS. It delegates to the one
// scanner in script/check/underscore-prefix-scan.mjs (also the CLI), so the
// forbidden list has a single source.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scan } from "#script/check/underscore-prefix-scan.mjs";

const ROOT = process.cwd();

describe("own-code underscore prefixes", () => {
  it("does not reintroduce the renamed own-code identifiers", () => {
    expect(scan(ROOT)).toEqual([]);
  });

  it("RED: a reintroduced identifier in a probe tree is reported", () => {
    const probe = mkdtempSync(join(tmpdir(), "underscore-prefix-"));
    try {
      const js = join(probe, "foliplus", "js");
      mkdirSync(js, { recursive: true });
      writeFileSync(join(js, "probe.ts"), "const _index = 1;\n");
      expect(scan(probe)).toEqual(["foliplus/js/probe.ts :: _index"]);
      writeFileSync(join(js, "probe.ts"), "const index = 1;\n");
      expect(scan(probe)).toEqual([]);
    } finally {
      rmSync(probe, { recursive: true, force: true });
    }
  });
});
