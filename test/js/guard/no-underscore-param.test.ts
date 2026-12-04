// test/js/guard/no-underscore-param — named underscore-prefixed parameters never reappear in foliplus/js.
/**
 * Private-name migration (#1503) removed the `_` prefix from private names,
 * but `argsIgnorePattern: "^_"` in the ESLint config still lets an unused
 * parameter escape as `_x`. That escape is exactly how a stale, misleading
 * name survives: the reader cannot tell "deliberately unused" from "forgotten".
 * #1695 removed the last named ones; this guard pins the boundary so they
 * cannot come back.
 *
 * The distinction is deliberate:
 *   - NAMED placeholders (`_x`, `_scope`, `_layerId`) are FORBIDDEN — they carry
 *     a name that is never read, which is the misleading form.
 *   - BARE placeholders (`_`, and `__` when a second positional slot is needed)
 *     are LEGAL — they are the idiomatic "this position exists but has no name"
 *     marker for callbacks, especially where a later positional argument is
 *     the one actually used.
 *
 * Detection is AST-based: only a ts.Parameter with an Identifier name matching
 * /^_[A-Za-z]/ counts. A binding pattern, a call argument, a property name, a
 * comment and a string literal cannot fabricate a hit. The scan covers ONLY
 * foliplus/js — test/js mocks legitimately use underscore-prefixed parameters.
 *
 * ALLOWLIST is empty on purpose. It keeps the (file, line, reason) shape and a
 * stale check so a future exemption must be justified and cannot outlive its
 * line; adding one without a real reason is a review decision, not a free pass.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const REPO_ROOT = resolve(process.cwd());
const JS_ROOT = resolve(REPO_ROOT, "foliplus", "js");
const SKIP_DIR = new Set(["node_modules", "dist", "coverage", ".git"]);
const NAMED_RE = /^_[A-Za-z]/;
const MIN_REASON_LENGTH = 12;

type RawHit = { line: number; name: string; source: string };
type Hit = RawHit & { file: string };

interface AllowEntry {
  /** Path relative to the repo root, POSIX separators. */
  file: string;
  /** 1-based line of the parameter. */
  line: number;
  /** Why this named placeholder is legitimate. */
  reason: string;
}

/** Empty start: the migration removed every named placeholder. */
const ALLOWLIST: AllowEntry[] = [];

function walk(dir: string, out: string[]): string[] {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIR.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (name.endsWith(".ts")) out.push(p);
  }
  return out;
}

/** Scan one source string for named underscore-prefixed parameters.
 *  Bare `_` and `__` are intentionally NOT hits. */
export function scanNamedUnderscoreParams(source: string): RawHit[] {
  const file = ts.createSourceFile(
    "scan.ts",
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const lines = source.split(/\r?\n/);
  const hits: RawHit[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isParameter(node) &&
      ts.isIdentifier(node.name) &&
      NAMED_RE.test(node.name.text)
    ) {
      const lc = file.getLineAndCharacterOfPosition(node.name.getStart(file));
      hits.push({
        line: lc.line + 1,
        name: node.name.text,
        source: (lines[lc.line] ?? "").trim(),
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return hits;
}

const keyOf = (file: string, line: number): string => `${file}:${line}`;

/** Split raw hits into live violations and allowlisted ones; also report
 *  allowlist entries whose line no longer carries a matching parameter. */
export function applyAllowlist(
  hits: Hit[],
  allow: AllowEntry[],
): { violations: Hit[]; stale: string[] } {
  const hitKeys = new Set(hits.map(h => keyOf(h.file, h.line)));
  const allowedKeys = new Set(
    allow.map(e => keyOf(e.file, e.line)).filter(k => hitKeys.has(k)),
  );
  return {
    violations: hits.filter(h => !allowedKeys.has(keyOf(h.file, h.line))),
    stale: allow
      .filter(e => !hitKeys.has(keyOf(e.file, e.line)))
      .map(e => keyOf(e.file, e.line)),
  };
}

describe("named underscore-prefixed parameters", () => {
  const files = walk(JS_ROOT, []);
  const hits: Hit[] = [];
  for (const file of files) {
    const rel = relative(REPO_ROOT, file).replace(/\\/g, "/");
    const source = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
    for (const h of scanNamedUnderscoreParams(source)) hits.push({ file: rel, ...h });
  }
  const { violations, stale } = applyAllowlist(hits, ALLOWLIST);

  it("actually scans the production tree", () => {
    expect(files.length).toBeGreaterThan(300);
  });

  it("finds no named underscore-prefixed parameter in foliplus/js", () => {
    expect(violations).toEqual([]);
  });

  it("keeps every allowlist entry attached to a live hit with a real reason", () => {
    expect(stale).toEqual([]);
    for (const entry of ALLOWLIST) {
      expect(entry.reason.trim().length).toBeGreaterThanOrEqual(MIN_REASON_LENGTH);
    }
  });
});

describe("scan boundary (source-string fixtures)", () => {
  it("flags a named underscore-prefixed parameter", () => {
    expect(scanNamedUnderscoreParams("const probe = (_x: number) => _x;")).toEqual([
      { line: 1, name: "_x", source: "const probe = (_x: number) => _x;" },
    ]);
  });

  it("exempts a bare underscore positional placeholder", () => {
    expect(scanNamedUnderscoreParams("const ok = (_: number) => 0;")).toEqual([]);
    expect(scanNamedUnderscoreParams("const ok = (_, __, value) => value;")).toEqual(
      [],
    );
  });

  it("does not mistake a call argument, a comment or a string for a parameter", () => {
    expect(
      scanNamedUnderscoreParams(
        'fn(_x); // (_y: number) => _y\nconst s = "(_z: number) => _z";',
      ),
    ).toEqual([]);
  });

  it("flags named placeholders in method, default and generic-argument positions", () => {
    const src = [
      "class K { m(_scope: string, on: boolean): void {} }",
      "const d = (_value = 3) => _value;",
      "const g = <T>(_item: T): T => _item;",
    ].join("\n");
    expect(scanNamedUnderscoreParams(src).map(h => h.name)).toEqual([
      "_scope",
      "_value",
      "_item",
    ]);
  });

  it("reports an allowlist entry whose line no longer hits", () => {
    const hit: Hit = { file: "a.ts", line: 3, name: "_x", source: "" };
    expect(
      applyAllowlist([], [{ file: "a.ts", line: 3, reason: "was legitimate once" }]),
    ).toEqual({ violations: [], stale: ["a.ts:3"] });
    expect(
      applyAllowlist([hit], [{ file: "a.ts", line: 3, reason: "still legitimate" }]),
    ).toEqual({ violations: [], stale: [] });
    expect(applyAllowlist([hit], [])).toEqual({
      violations: [hit],
      stale: [],
    });
  });
});
