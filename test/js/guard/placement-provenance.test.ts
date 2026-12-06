// test/js/guard/placement-provenance — placement provenance is one vocabulary.
//
// The stage F deletion checklist for core/layer names three placement
// sources — author, declared, intent — owned by PLACEMENT_SOURCE in
// core/layer/model/doc.ts.
// Every old spelling (userSetIds / userVia / restored* as a placement source)
// was burned down in #1626/#1631. This guard reads the constant as the single
// source of truth and rejects bare legacy words in executable code: a copied
// literal would reintroduce a fourth provenance the persisted doc cannot
// repair. Comments are stripped (prose names "restored" naturally); the
// STYLE_PROVENANCE.USER constant and domain event kind are different
// vocabularies and stay allowlisted.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const LAYER = resolve(ROOT, "foliplus/js/core/layer");
const DOC = resolve(LAYER, "model/doc.ts");

/** Strip comments while preserving line numbers, so a hit names a real line. */
const codeOnly = (src: string): string =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\r\n]/g, " "))
    .replace(/\/\/[^\r\n]*/g, "");

const walk = (dir: string): string[] => {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...walk(path));
    else if (name.endsWith(".ts")) out.push(path);
  }
  return out;
};

/** The three legal values come from the constant, never a hand-typed list. */
const valuesOf = (src: string): string[] => {
  const block = src.match(/const PLACEMENT_SOURCE = \{([\s\S]*?)\} as const/)?.[1];
  if (!block) return [];
  return [...block.matchAll(/"([a-z]+)"/g)].map(m => m[1]);
};

/** Bare legacy spellings in code: quoted values and camelCase identifiers.
 *  A legal value quoted anywhere is ALSO a violation (only the constant may
 *  spell it): that is what keeps readers deriving from PLACEMENT_SOURCE. */
const legacyPattern =
  /(?:["'](?:user|userSetIds|userVia|restored|declaration)[A-Za-z]*["'])|(?:\b(?:user[A-Z][A-Za-z]*|restored[A-Za-z]*)\b)/g;

// No file needs an exemption right now. Every entry added here must still
// match legacyPattern (the stale test below is RED otherwise) and carry its
// reason: a different vocabulary, never a second placement source.
const ALLOW = new Set<string>();

const scan = (src: string, file: string): string[] => {
  const out: string[] = [];
  const rel = relative(ROOT, file).replace(/\\/g, "/");
  if (ALLOW.has(rel)) return out;
  codeOnly(src)
    .split("\n")
    .forEach((line, i) => {
      for (const m of line.matchAll(legacyPattern)) {
        out.push(`${rel}:${i + 1}: ${m[0]}`);
      }
    });
  return out;
};

/** Allowlist entries that no longer justify themselves: a missing file or a
 *  file with no legacy match left. */
const staleAllowlist = (allow: ReadonlySet<string>): string[] =>
  [...allow].filter(rel => {
    let src: string;
    try {
      src = readFileSync(resolve(ROOT, rel), "utf8");
    } catch {
      return true;
    }
    return [...codeOnly(src).matchAll(legacyPattern)].length === 0;
  });

const violations = (): string[] => {
  const vocabulary = valuesOf(readFileSync(DOC, "utf8"));
  if (
    JSON.stringify([...vocabulary].sort()) !==
    JSON.stringify(["author", "declared", "intent"])
  ) {
    return [`PLACEMENT_SOURCE vocabulary drift: ${JSON.stringify(vocabulary)}`];
  }
  return walk(LAYER).flatMap(file => scan(readFileSync(file, "utf8"), file));
};

describe("placement provenance single source", () => {
  it("keeps the author/declared/intent vocabulary and no legacy placement word", () => {
    expect(violations()).toEqual([]);
  });

  it("keeps every allowlist entry live (stale path is RED)", () => {
    expect(staleAllowlist(ALLOW)).toEqual([]);
    // In-test probe: the production allowlist is empty, so the assertion above
    // is vacuous on its own. A real file with no legacy match and a deleted
    // path must both be reported stale - that is the RED a stale entry hits.
    expect(staleAllowlist(new Set(["foliplus/js/core/layer/model/doc.ts"]))).toEqual([
      "foliplus/js/core/layer/model/doc.ts",
    ]);
    expect(staleAllowlist(new Set(["foliplus/js/does-not-exist.ts"]))).toEqual([
      "foliplus/js/does-not-exist.ts",
    ]);
  });

  // Three RED self-tests: a bare user value, a second source word, and the
  // normal zero-violation baseline (checked above) prove the scanner bites.
  it("a bare user placement value is RED", () => {
    expect(scan('  kind: "user",\n', resolve(LAYER, "probe.ts"))).toEqual([
      'foliplus/js/core/layer/probe.ts:1: "user"',
    ]);
  });

  it("a second placement source word is RED", () => {
    const probe =
      'const PLACEMENT_SOURCE = { AUTHOR: "author", DECLARED: "declared", INTENT: "intent", RESTORED: "restored" } as const;';
    expect(valuesOf(probe)).toContain("restored");
    expect(scan('  source: "restored",\n', resolve(LAYER, "probe.ts"))).toEqual([
      'foliplus/js/core/layer/probe.ts:1: "restored"',
    ]);
  });

  it("a legacy camelCase placement identifier is RED", () => {
    expect(
      scan("  const userSetIds = new Set();\n", resolve(LAYER, "probe.ts")),
    ).toEqual(["foliplus/js/core/layer/probe.ts:1: userSetIds"]);
    expect(scan("  const userVia = source;\n", resolve(LAYER, "probe.ts"))).toEqual([
      "foliplus/js/core/layer/probe.ts:1: userVia",
    ]);
  });
});
