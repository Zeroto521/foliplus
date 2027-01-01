// Guard test for `script/build/read-input.mjs` — the shared input readers.
// Each case is a failure the old inline reads threw on before the caller's
// contract message could run: missing file, directory, permission error,
// malformed JSON. Valid input must come back byte-identical; `readJson` must
// also name which failure happened, because a missing dump and a malformed
// dump get different messages.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  InputError,
  isPlainObject,
  readJson,
  readJsonOrNull,
  readStdinJson,
  readTextOrNull,
} from "#script/build/read-input.mjs";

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

describe("readTextOrNull", () => {
  it("returns the file text unchanged", () => {
    const path = file("a.txt", "line 1\r\nline 2\n");
    expect(readTextOrNull(path)).toBe("line 1\r\nline 2\n");
  });

  it("returns null for a missing file", () => {
    expect(readTextOrNull(join(scratch(), "gone.txt"))).toBeNull();
  });

  it("returns null for a directory", () => {
    expect(readTextOrNull(scratch())).toBeNull();
  });

  it("returns null when the read throws for any reason", () => {
    // No error code is special-cased: every failure becomes the caller's
    // message, not just ENOENT.
    const denied = () => {
      throw Object.assign(new Error("permission denied"), { code: "EACCES" });
    };
    expect(readTextOrNull("ignored", denied)).toBeNull();
  });
});

describe("readJsonOrNull", () => {
  it("parses valid JSON", () => {
    const path = file("a.json", '{"b":2,"a":[1]}');
    expect(readJsonOrNull(path)).toEqual({ b: 2, a: [1] });
  });

  it("returns null for malformed JSON instead of throwing", () => {
    const path = file("bad.json", "{not json");
    expect(readJsonOrNull(path)).toBeNull();
  });

  it("returns null for a missing file", () => {
    expect(readJsonOrNull(join(scratch(), "gone.json"))).toBeNull();
  });

  it("returns null when the read throws", () => {
    const denied = () => {
      throw new Error("denied");
    };
    expect(readJsonOrNull("ignored", denied)).toBeNull();
  });
});

describe("readJson", () => {
  it("returns the text and the parsed value", () => {
    const path = file("a.json", '{"b":2,"a":[1]}');
    expect(readJson(path)).toEqual({
      text: '{"b":2,"a":[1]}',
      value: { b: 2, a: [1] },
    });
  });

  it("names a missing file instead of throwing", () => {
    const path = join(scratch(), "gone.json");
    expect(readJson(path)).toEqual({ error: `cannot read ${path}` });
  });

  it("names a directory instead of throwing", () => {
    expect(readJson(scratch())).toEqual({ error: `cannot read ${scratch()}` });
  });

  it("names a read that throws for any reason", () => {
    const denied = () => {
      throw Object.assign(new Error("permission denied"), { code: "EACCES" });
    };
    expect(readJson("ignored", denied)).toEqual({ error: "cannot read ignored" });
  });

  it("names malformed JSON separately from a missing file", () => {
    // The two sentences are what lets a caller say "cannot read X" or
    // "X is not valid JSON" without re-deriving the reason itself.
    const path = file("bad.json", "{not json");
    expect(readJson(path)).toEqual({ error: `${path} is not valid JSON` });
  });

  it("keeps a valid JSON null document out of the failure branch", () => {
    // `readJsonOrNull` folds "valid null" and "failed" together; the reason-keeping
    // reader must not, or a dump of `null` would be reported as malformed.
    expect(readJson(file("null.json", "null"))).toEqual({
      text: "null",
      value: null,
    });
  });
});

describe("InputError", () => {
  it("carries the contract sentence under a recognisable name", () => {
    const error = new InputError("cannot read gone.json");
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("InputError");
    expect(error.message).toBe("cannot read gone.json");
  });
});

describe("readStdinJson", () => {
  const stdin = (text: string) => (fd: number, encoding: string) => {
    expect(fd).toBe(0);
    expect(encoding).toBe("utf8");
    return text;
  };

  it("parses the piped text and keeps it for the fingerprint", () => {
    expect(readStdinJson(stdin('{"a":1}'))).toEqual({
      text: '{"a":1}',
      value: { a: 1 },
    });
  });

  it("names a malformed pipe instead of throwing", () => {
    // The CLIs advertise "default: stdin", so a bad pipe is an input failure
    // like any other — one sentence, never a SyntaxError.
    expect(readStdinJson(stdin("{bad"))).toEqual({
      error: "stdin is not valid JSON",
    });
  });

  it("names an empty pipe instead of throwing", () => {
    expect(readStdinJson(stdin(""))).toEqual({ error: "stdin is not valid JSON" });
  });

  it("names a pipe that cannot be read", () => {
    const broken = () => {
      throw new Error("EIO");
    };
    expect(readStdinJson(broken)).toEqual({ error: "cannot read stdin" });
  });

  it("uses the caller's label in the sentence", () => {
    expect(readStdinJson(stdin("{bad"), "the piped dump")).toEqual({
      error: "the piped dump is not valid JSON",
    });
  });
});

describe("isPlainObject", () => {
  it("accepts an object and rejects null, arrays and primitives", () => {
    expect(isPlainObject({})).toBe(true);
    expect(isPlainObject({ a: 1 })).toBe(true);
    expect(isPlainObject(null)).toBe(false);
    expect(isPlainObject([])).toBe(false);
    expect(isPlainObject(5)).toBe(false);
    expect(isPlainObject("x")).toBe(false);
  });
});
