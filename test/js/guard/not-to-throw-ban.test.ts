// test/js/guard/not-to-throw-ban.test.ts - not.toThrow is not a coverage claim.
//
// An assertion that only says "did not throw" proves the absence of one failure
// mode, not the presence of a behaviour: it passes for a no-op, a wrong early
// return and a swallowed error alike. The ban plan measured hundreds of them
// across the tree. This guard stops the number growing while the burn-down
// rewrites them:
//
//   1. File-level burn-down allowlist (not-to-throw.allowlist.json): every
//      listed file carries its measured ceiling. An unlisted file with an
//      occurrence is RED, a listed file above its ceiling is RED (a new one is
//      exactly what the ban forbids), and an entry with no occurrence left (or
//      whose file is gone) is RED.
//   2. Line-level exemption `// not-to-throw-ok: <reason>` on the SAME line, for
//      the legitimate negative cases (foreign input, teardown idempotence,
//      capability degradation). The reason must be real, and the enclosing test
//      block must keep at least one observable assertion - a reason comment may
//      not whitewash a block whose only assertion is not.toThrow.
//   3. `await expect(p).resolves.not.toThrow()` / `.rejects.not.toThrow()` is
//      always true (the value is awaited before toThrow sees it): RED with no
//      exemption, in every file.
//
// Maintain the allowlist by hand after a split or rename: one
// { file, count, reason } entry per test file that still uses the token, with
// count = its comment-stripped occurrences and a real reason. The guard fails
// on a missing reason, a stale entry (file gone or no occurrence left) and any
// count above the entry.
import { walkFiles } from "./shared/source-scan.js";
import { codeOnly } from "./shared/vocabulary-scan.js";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(".");
const TEST_ROOT = resolve(ROOT, "test/js");
/** The guard's own source spells the token in its rules and synthetic cases. */
const SELF = "test/js/guard/not-to-throw-ban.test.ts";
const ALLOWLIST_PATH = resolve(ROOT, "test/js/guard/not-to-throw.allowlist.json");

const TOKEN = /\bnot\s*\.\s*toThrow\s*\(/g;
const ALWAYS_TRUE = /\b(?:resolves|rejects)\s*\.\s*not\s*\.\s*toThrow\b/g;
const EXEMPT = /\/\/\s*not-to-throw-ok:\s*(.*)$/;
const PLACEHOLDER = /^(?:todo|fixme|ok|why|reason|\.\.\.)$/i;
const MIN_REASON = 10;

type AllowEntry = { file: string; count: number; reason: string };

const occurrences = (src: string): number => [...codeOnly(src).matchAll(TOKEN)].length;

/** 1-based lines that spell an always-true async form. */
const alwaysTrueLines = (code: string): number[] =>
  code
    .split("\n")
    .flatMap((line, i) => ([...line.matchAll(ALWAYS_TRUE)].length > 0 ? [i + 1] : []));

/** The lines of the test block enclosing 1-based line, or null. Heuristic: the
 *  nearest preceding it()/test() line, then brace matching on comment-stripped
 *  text. Documented residual: a brace inside a string literal can confuse it;
 *  an uncertain block is RED, never silently exempt. */
const enclosingBlock = (code: string, line: number): string[] | null => {
  const lines = code.split("\n");
  let start = -1;
  for (let i = line - 2; i >= 0; i--) {
    if (/^\s*(?:it|test)(?:\.each\([^)]*\))?\s*\(/.test(lines[i])) {
      start = i;
      break;
    }
  }
  if (start < 0) return null;
  let depth = 0;
  let opened = false;
  for (let i = start; i < lines.length; i++) {
    for (const ch of lines[i]) {
      if (ch === "{") {
        depth += 1;
        opened = true;
      } else if (ch === "}") {
        depth -= 1;
        if (opened && depth === 0) return lines.slice(start, i + 1);
      }
    }
  }
  return null;
};

/** Problems with the line-level exemptions of one file. */
const exemptionProblems = (file: string, src: string, code: string): string[] => {
  const raw = src.split(/\r?\n/);
  const coded = code.split("\n");
  const out: string[] = [];
  raw.forEach((line, i) => {
    const found = EXEMPT.exec(line);
    if (!found) return;
    const where = `${file}:${i + 1}`;
    const reason = found[1].trim();
    if (reason.length < MIN_REASON || PLACEHOLDER.test(reason)) {
      out.push(`${where}: exemption reason must say why (>= ${MIN_REASON} chars)`);
    }
    if ((coded[i] ?? "").match(TOKEN) === null) {
      out.push(`${where}: orphan exemption (no not.toThrow on this line)`);
      return;
    }
    const block = enclosingBlock(code, i + 1);
    if (block === null) {
      out.push(`${where}: exemption outside a test block`);
      return;
    }
    const text = block.join("\n");
    const expects = [...text.matchAll(/\bexpect\s*\(/g)].length;
    const nots = [...text.matchAll(TOKEN)].length;
    if (expects <= nots) {
      out.push(`${where}: exempted block asserts nothing beyond not.toThrow`);
    }
  });
  return out;
};

/** Every problem in the given file map. Pure so the cases below feed it
 *  synthetic sources through the same rules the real tree uses. */
const violations = (
  files: Readonly<Record<string, string>>,
  allowlist: readonly AllowEntry[],
): string[] => {
  const out: string[] = [];
  const entries = new Map<string, AllowEntry>();
  for (const entry of allowlist) {
    if (entries.has(entry.file)) out.push(`${entry.file}: duplicate allowlist entry`);
    if (entry.reason.trim() === "") {
      out.push(`${entry.file}: allowlist entry needs a reason`);
    }
    entries.set(entry.file, entry);
  }
  for (const entry of entries.values()) {
    if (files[entry.file] === undefined) {
      out.push(`${entry.file}: stale allowlist entry (file missing)`);
    }
  }
  for (const [file, src] of Object.entries(files)) {
    const code = codeOnly(src);
    const count = occurrences(src);
    const entry = entries.get(file);
    if (count > 0 && entry === undefined) {
      out.push(`${file}: not allowlisted (${count})`);
    } else if (entry !== undefined && count > entry.count) {
      out.push(`${file}: new occurrence (baseline ${entry.count}, now ${count})`);
    } else if (entry !== undefined && count === 0) {
      out.push(`${file}: stale allowlist entry (no occurrence left)`);
    }
    out.push(
      ...alwaysTrueLines(code).map(line => `${file}:${line}: always-true async form`),
    );
    out.push(...exemptionProblems(file, src, code));
  }
  return out;
};

const allowlistOf = (): AllowEntry[] =>
  JSON.parse(readFileSync(ALLOWLIST_PATH, "utf8")) as AllowEntry[];

const realFiles = (): Record<string, string> => {
  const files: Record<string, string> = {};
  for (const full of walkFiles(TEST_ROOT, { extensions: [".test.ts"] })) {
    const rel = relative(ROOT, full).split("\\").join("/");
    if (rel === SELF) continue;
    files[rel] = readFileSync(full, "utf8");
  }
  return files;
};

describe("not.toThrow is not a coverage claim", () => {
  it("scans a real tree, not an empty one", () => {
    const files = realFiles();
    expect(Object.keys(files).length).toBeGreaterThan(500);
    const total = Object.values(files).reduce((n, src) => n + occurrences(src), 0);
    expect(
      total,
      "the token set cannot be empty while the allowlist is live",
    ).toBeGreaterThan(0);
  });

  it("keeps every occurrence allowlisted at or below baseline, with no stale entry", () => {
    const problems = violations(realFiles(), allowlistOf()).filter(
      p => !p.includes("always-true async form"),
    );
    expect(problems, problems.join("\n")).toEqual([]);
  });

  it("never allows the always-true async form", () => {
    const problems = violations(realFiles(), allowlistOf()).filter(p =>
      p.includes("always-true async form"),
    );
    expect(problems, problems.join("\n")).toEqual([]);
  });
});

describe("the ban has teeth", () => {
  const file = "test/js/guard/probe.test.ts";
  const allow = (count: number): AllowEntry[] => [{ file, count, reason: "probe" }];
  const block = (body: string): string => `describe("x", () => {
  it("case", () => {
${body}
  });
});
`;

  it("an unlisted occurrence is RED", () => {
    expect(violations({ [file]: "expect(() => f()).not.toThrow();" }, [])).toEqual([
      `${file}: not allowlisted (1)`,
    ]);
  });

  it("an allowlisted file at baseline is GREEN", () => {
    expect(
      violations({ [file]: "expect(() => f()).not.toThrow();" }, allow(1)),
    ).toEqual([]);
  });

  it("a new occurrence above baseline is RED", () => {
    const src = "expect(() => f()).not.toThrow();\nexpect(() => g()).not.toThrow();";
    expect(violations({ [file]: src }, allow(1))).toEqual([
      `${file}: new occurrence (baseline 1, now 2)`,
    ]);
  });

  it("an entry with no occurrence left is stale RED", () => {
    expect(violations({ [file]: "const x = 1;" }, allow(1))).toEqual([
      `${file}: stale allowlist entry (no occurrence left)`,
    ]);
  });

  it("an entry naming a missing file is stale RED", () => {
    expect(violations({}, allow(1))).toEqual([
      `${file}: stale allowlist entry (file missing)`,
    ]);
  });

  it("a resolves form is RED even in an allowlisted file", () => {
    const src = "await expect(p).resolves.not.toThrow();";
    expect(violations({ [file]: src }, allow(1))).toContain(
      `${file}:1: always-true async form`,
    );
  });

  it("a rejects form is RED even with an exemption", () => {
    const src =
      "await expect(p).rejects.not.toThrow(); // not-to-throw-ok: teardown is idempotent\nexpect(p).toBe(1);";
    expect(violations({ [file]: src }, allow(2))).toContain(
      `${file}:1: always-true async form`,
    );
  });

  it("an exemption needs a real reason", () => {
    const src = block("expect(() => f()).not.toThrow(); // not-to-throw-ok: ok");
    expect(violations({ [file]: src }, allow(1))).toContain(
      `${file}:3: exemption reason must say why (>= 10 chars)`,
    );
  });

  it("an orphan exemption is RED", () => {
    const src = "// not-to-throw-ok: this comment has no assertion on its line";
    expect(violations({ [file]: src }, [])).toContain(
      `${file}:1: orphan exemption (no not.toThrow on this line)`,
    );
  });

  it("an exemption in a block with no other assertion is RED", () => {
    const src = block(
      "expect(() => f()).not.toThrow(); // not-to-throw-ok: foreign input is ignored",
    );
    expect(violations({ [file]: src }, allow(1))).toContain(
      `${file}:3: exempted block asserts nothing beyond not.toThrow`,
    );
  });

  it("an exemption in a block with a real assertion is GREEN", () => {
    const src = block(
      "expect(() => f()).not.toThrow(); // not-to-throw-ok: foreign input is ignored\nexpect(g()).toBe(1);",
    );
    expect(violations({ [file]: src }, allow(1))).toEqual([]);
  });

  it("a token inside a comment is not an occurrence", () => {
    expect(violations({ [file]: "// expect(() => f()).not.toThrow();" }, [])).toEqual(
      [],
    );
  });
});
