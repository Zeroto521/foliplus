// Guard test for `script/build/read-input.mjs` — the shared "read or null"
// readers. Each case is a failure the old inline reads threw on before the
// caller's contract message could run: missing file, directory, permission
// error, malformed JSON. Valid input must come back byte-identical.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readJsonOr, readTextOr } from "#script/build/read-input.mjs";

let dir = "";
const scratch = (): string => {
  if (!dir) dir = mkdtempSync(join(tmpdir(), "read-input-"));
  return dir;
};
const file = (name: string, content: string): string => {
  const path = join(scratch(), name);
  writeFileSync(path, content);
  return path;
};

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});

describe("readTextOr", () => {
  it("returns the file text unchanged", () => {
    const path = file("a.txt", "line 1\r\nline 2\n");
    expect(readTextOr(path)).toBe("line 1\r\nline 2\n");
  });

  it("returns null for a missing file", () => {
    expect(readTextOr(join(scratch(), "gone.txt"))).toBeNull();
  });

  it("returns null for a directory", () => {
    expect(readTextOr(scratch())).toBeNull();
  });

  it("returns null when the read throws for any reason", () => {
    // No error code is special-cased: every failure becomes the caller's
    // message, not just ENOENT.
    const denied = () => {
      throw Object.assign(new Error("permission denied"), { code: "EACCES" });
    };
    expect(readTextOr("ignored", denied)).toBeNull();
  });
});

describe("readJsonOr", () => {
  it("parses valid JSON", () => {
    const path = file("a.json", '{"b":2,"a":[1]}');
    expect(readJsonOr(path)).toEqual({ b: 2, a: [1] });
  });

  it("returns null for malformed JSON instead of throwing", () => {
    const path = file("bad.json", "{not json");
    expect(readJsonOr(path)).toBeNull();
  });

  it("returns null for a missing file", () => {
    expect(readJsonOr(join(scratch(), "gone.json"))).toBeNull();
  });

  it("returns null when the read throws", () => {
    const denied = () => {
      throw new Error("denied");
    };
    expect(readJsonOr("ignored", denied)).toBeNull();
  });
});
