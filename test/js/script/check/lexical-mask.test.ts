// test/js/script/check/lexical-mask — one lexical masker for every tooling guard
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { maskNonCode, maskSource, stripComments } from "#script/check/lexical-mask.mjs";

/** Length and every line-terminator position survive masking. */
const expectSkeleton = (src: string, out: string): void => {
  expect(out).toHaveLength(src.length);
  for (let i = 0; i < src.length; i += 1) {
    if (src[i] === "\n" || src[i] === "\r") {
      expect(out[i], `line terminator at index ${i}`).toBe(src[i]);
    }
  }
};

const CORPUS: [string, string][] = [
  [
    "line + block comments",
    "const a = 1; // note\n/* block\n   still */\nconst b = 2;\n",
  ],
  ["CRLF comments", "const a = 1;\r\n// note\r\nconst b = 2;\r\n"],
  ["quoted strings", "const a = \"x // y\"; const b = 'z /* q */';\n"],
  ["escaped CRLF in a string", 'const s = "a\\\r\nb"; const x = 1;\n'],
  ["unclosed string", 'const s = "oops\nconst x = 1;\n'],
  ["nested template", "const t = `a ${`b ${c}`} d`;\nconst x = 1;\n"],
  ["regex with quotes", "const r = /['\"]/g; const x = 1;\n"],
  ["regex character class", "const r = /[//]/; const x = 1;\n"],
  ["unclosed regex", "const r = /abc\nconst x = 1;\n"],
  ["unclosed block comment", "const a = 1; /* open\nconst b = 2;\n"],
  ["unclosed template", "const t = `abc\nconst x = 1;\n"],
];

/** The only file allowed to spell a masker implementation. */
const MASKER_OWNER = "lexical-mask.mjs";
const LOCAL_MASKER_ALLOWED: Record<string, number> = {};

/** Every .mjs under `script/check`, keyed by its path relative to that dir. */
const collectCheckSources = (
  dir: string,
  prefix = "",
  out: Record<string, string> = {},
): Record<string, string> => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) collectCheckSources(full, rel, out);
    else if (entry.name.endsWith(".mjs")) out[rel] = readFileSync(full, "utf8");
  }
  return out;
};

/** Every check script that still declares its own masker, or an allowance
 *  that no longer matches the file it was written for. */
const localMaskerProblems = (
  sources: Record<string, string>,
  allowedByPath: Record<string, number> = LOCAL_MASKER_ALLOWED,
): string[] => {
  const problems: string[] = [];
  const definition =
    /^\s*(?:export\s+)?(?:(?:const|let|var)\s+|(?:async\s+)?function(?:\s*\*\s*|\s+))(stripComments|maskStrings|maskCode|maskNonCode|maskSource|stripLineComment|blankBlockComments)\b/m;
  for (const [name, src] of Object.entries(sources)) {
    if (name === MASKER_OWNER) continue;
    const match = definition.exec(src);
    const line = match ? src.slice(0, match.index).split("\n").length : 0;
    const allowed = allowedByPath[name];
    if (line === 0) {
      if (allowed !== undefined) problems.push(`${name}: stale masker allowance`);
      continue;
    }
    if (allowed === undefined) problems.push(`${name}: local masker at line ${line}`);
    else if (allowed !== line) {
      problems.push(`${name}: masker moved from ${allowed} to ${line}`);
    }
  }
  return problems.sort();
};

describe("maskSource invariants", () => {
  for (const [label, src] of CORPUS) {
    it(`preserves length and line terminators: ${label}`, () => {
      expectSkeleton(src, stripComments(src));
      expectSkeleton(src, maskNonCode(src));
      expectSkeleton(src, maskSource(src, { strings: true }));
    });
  }
});

describe("stripComments", () => {
  it("blanks comments but keeps string, template and regex content", () => {
    const src = [
      'const u = "http://x"; // tail',
      "const t = `http://y`;",
      "const r = /[//]/;",
      "",
    ].join("\n");
    const out = stripComments(src);
    expect(out).toContain('"http://x"');
    expect(out).toContain("`http://y`");
    expect(out).toContain("/[//]/");
    expect(out).not.toContain("tail");
  });

  it("does not treat a // inside a regex class as a comment", () => {
    const src = "const r = /[//]/; const x = 1;\n";
    expect(stripComments(src)).toBe(src);
  });

  it("hides code inside an unterminated block comment", () => {
    const src = "const a = 1; /* open\nconst b = 2;\n";
    const out = stripComments(src);
    expect(out).toContain("const a = 1;");
    expect(out).not.toContain("const b = 2;");
    expect(out).toHaveLength(src.length);
  });
});

describe("one masker definition", () => {
  it("keeps every check script on the shared implementation", () => {
    const sources = collectCheckSources(resolve("script/check"));
    expect(Object.keys(sources).length).toBeGreaterThan(10);
    expect(localMaskerProblems(sources)).toEqual([]);
  });

  it("RED: reports a new local masker and a stale allowance", () => {
    expect(localMaskerProblems({ "probe.mjs": "const maskStrings = s => s;" })).toEqual(
      ["probe.mjs: local masker at line 1"],
    );
    expect(
      localMaskerProblems({ "nested/probe.mjs": "let maskCode = s => s;" }),
    ).toEqual(["nested/probe.mjs: local masker at line 1"]);
    expect(
      localMaskerProblems({ "probe.mjs": "function maskNonCode(s) { return s; }" }),
    ).toEqual(["probe.mjs: local masker at line 1"]);
    expect(
      localMaskerProblems({
        "probe.mjs": "async function maskSource(s) { return s; }",
      }),
    ).toEqual(["probe.mjs: local masker at line 1"]);
    expect(
      localMaskerProblems({ "probe.mjs": "function maskUser(s) { return s; }" }),
    ).toEqual([]);
    expect(
      localMaskerProblems({ "probe.mjs": "// no masker" }, { "probe.mjs": 4 }),
    ).toEqual(["probe.mjs: stale masker allowance"]);
    expect(
      localMaskerProblems(
        { "probe.mjs": "// a\n// b\nconst maskCode = s => s;" },
        { "probe.mjs": 4 },
      ),
    ).toEqual(["probe.mjs: masker moved from 4 to 3"]);
  });
});

describe("maskNonCode", () => {
  it("blanks quoted string content but keeps the delimiters", () => {
    const out = maskNonCode('const a = "SECRET";\n');
    expect(out).not.toContain("SECRET");
    expect(out).toContain('"');
  });

  it("keeps template expression code while blanking template text", () => {
    const src = "const t = `text ${KEEP + { x: 1 }} tail`; const y = 2;\n";
    const out = maskNonCode(src);
    expect(out).toContain("KEEP");
    expect(out).toContain("x: 1");
    expect(out).toContain("const y = 2;");
    expect(out).not.toContain("text");
    expect(out).not.toContain("tail");
  });

  it("blanks a regex body and flags but keeps its delimiters", () => {
    expect(maskNonCode("const r = /x/g;")).toBe("const r = / / ;");
  });

  it("does not mistake a quote inside a regex for a string", () => {
    const out = maskNonCode("const r = /['\"]/; const x = 1;\n");
    expect(out).toContain("const x = 1;");
  });

  it("handles a slash inside a character class", () => {
    const out = maskNonCode("const r = /[/]/; const x = 1;\n");
    expect(out).toContain("const x = 1;");
  });

  it("closes a JS character class at the first ] (including [] and [^])", () => {
    for (const literal of ["/[^]/", "/[]/", "/[^]a]/", "/[]/g", "/[]a]/"]) {
      const out = maskNonCode(`const r = ${literal}; const x = 1;\n`);
      expect(out, literal).toContain("const x = 1;");
    }
  });

  it("handles an escaped slash inside a regex", () => {
    const out = maskNonCode("const r = /a\\/b/; const x = 1;\n");
    expect(out).toContain("const x = 1;");
  });

  it("treats division and postfix operators as code, not a regex", () => {
    for (const src of [
      "const z = a / b / c;\n",
      "let z = a++ / 2;\n",
      "let z = a-- / 2;\n",
    ]) {
      expect(maskNonCode(src)).toBe(src);
    }
  });

  it("recognises a regex after a control header", () => {
    const out = maskNonCode("if (ok) /['\"]/.test(s);\nconst x = 1;\n");
    expect(out).toContain("const x = 1;");
  });

  it("recovers from an unterminated string or regex at the newline", () => {
    for (const src of [
      'const s = "oops\nconst x = 1;\n',
      "const r = /abc\nconst x = 1;\n",
    ]) {
      expect(maskNonCode(src)).toContain("const x = 1;");
    }
  });

  it("keeps an escaped CRLF and the code after the closing quote", () => {
    const src = 'const s = "a\\\r\nb"; const x = 1;\n';
    const out = maskNonCode(src);
    expectSkeleton(src, out);
    expect(out).toContain("const x = 1;");
  });

  it("preserves length for a trailing escape in string, template or regex", () => {
    for (const head of ['const s = "abc', "const t = `abc", "const r = /abc"]) {
      const src = `${head}\\`;
      expectSkeleton(src, maskNonCode(src));
      expectSkeleton(src, stripComments(src));
    }
  });
});
