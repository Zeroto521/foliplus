// test/js/guard/asbuilt-claims — the design's as-built claims are executable.
//
// The holistic design records which old mechanisms are gone (stage F) in prose,
// and that document is a local .foliplus file: it is gitignored, so a guard
// cannot read it and CI never sees it. This table is the executable half of
// those claims: one row per claim, each row a symbol set that must not appear
// in production code. A claim that stops being true fails here instead of
// silently ageing in a document.
//
// Only currently-true claims are rows. A claim the design still makes but the
// code contradicts is a document drift to fix in the design, not a row to
// weaken here: a zero-hit row has no allowlist.
//
// Scope: production TypeScript under foliplus/js, comments stripped first, so a
// prose mention is not a hit (the raw surface exists only for the @deprecated
// annotation, which is a comment by nature). The scan must be non-vacuous, every
// row needs a teeth sample proving its pattern can match, ids must be unique,
// and a synthetic hit must be reported for every row.
import { stripComments, walkProductionTs } from "./shared/source-scan.js";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/** One as-built claim: a fact the design records, expressed as a symbol set
 *  production code must not contain. `surface` is "code" for normal symbols
 *  (comments stripped) and "raw" for a marker that only lives in comments by
 *  nature. `teeth` is a snippet the pattern MUST match, so a dead regex fails
 *  the table check instead of passing it. */
type Claim = {
  id: string;
  statement: string;
  pattern: RegExp;
  surface: "code" | "raw";
  teeth: string;
};

const JS_ROOT = join(process.cwd(), "foliplus", "js");

/** A file that must be in the scan, so an empty or mis-rooted walk fails. */
const KNOWN_FILE = "control/LayerControl/controller.ts";

/** The executable half of the design's as-built record. Ids trace back to the
 *  2026-12-10 audit rows; a claim that becomes false is fixed in the design,
 *  never by deleting its row silently. */
const CLAIMS: readonly Claim[] = [
  {
    id: "ASBUILT-2",
    statement: "the v2 layout view is gone",
    pattern: /layoutV2|v2Layout|V2_LAYOUT|MirrorView|mirrorView/,
    surface: "code",
    teeth: "const view = layoutV2;",
  },
  {
    id: "ASBUILT-3",
    statement: "the LayerOrder class is gone",
    pattern: /\bLayerOrder\b/,
    surface: "code",
    teeth: "const order = new LayerOrder();",
  },
  {
    id: "ASBUILT-4",
    statement: "the rerankRoots write-back channel is gone",
    pattern: /\brerankRoots\b/,
    surface: "code",
    teeth: "rerankRoots(registry, doc);",
  },
  {
    id: "ASBUILT-5",
    statement: "the groupByFolder registry projection is gone",
    pattern: /\bgroupByFolder\b/,
    surface: "code",
    teeth: "const groups = groupByFolder(registry);",
  },
  {
    id: "ASBUILT-6",
    statement: "the folderLayout residue is gone",
    pattern: /\bfolderLayout\b/,
    surface: "code",
    teeth: "folderLayout.blocks;",
  },
  {
    id: "ASBUILT-7",
    statement: "the arrangement model is gone",
    pattern: /\barrangement\b/i,
    surface: "code",
    teeth: "const blocks = arrangement.blocks;",
  },
  {
    id: "ASBUILT-10",
    statement:
      "the void LAYER_VIEW_CHANGE channel is gone (only LAYER_VIEW_CHANGED remains)",
    pattern: /LAYER_VIEW_CHANGE(?!D)/,
    surface: "code",
    teeth: "EVENTS.LAYER_VIEW_CHANGE,",
  },
  {
    id: "ASBUILT-11",
    statement: "no deprecated channel is kept",
    pattern: /@deprecated/,
    surface: "raw",
    teeth: "/** @deprecated use setVisible */",
  },
];

const readTree = (): Map<string, string> => {
  const files = new Map<string, string>();
  for (const file of walkProductionTs(JS_ROOT)) {
    files.set(
      relative(JS_ROOT, file).replace(/\\/g, "/"),
      readFileSync(file, "utf8").replace(/\r\n/g, "\n"),
    );
  }
  return files;
};

const globalPattern = (pattern: RegExp): RegExp =>
  new RegExp(
    pattern.source,
    pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`,
  );

/** Every occurrence of every claim in the given tree; empty is the passing
 *  answer. The tree is injected so a synthetic source can prove the check. */
const violations = (
  claims: readonly Claim[],
  files: ReadonlyMap<string, string>,
): string[] => {
  const found: string[] = [];
  for (const claim of claims) {
    const pattern = globalPattern(claim.pattern);
    for (const [file, source] of files) {
      const text = claim.surface === "raw" ? source : stripComments(source);
      for (const match of text.matchAll(pattern)) {
        const line = text.slice(0, match.index ?? 0).split("\n").length;
        found.push(`${claim.id} (${claim.statement}) at ${file}:${line}: ${match[0]}`);
      }
    }
  }
  return found;
};

/** Ids must be unique and every row must be provable by its teeth sample: a
 *  row whose pattern matches nothing is a dead check, not a passing one. */
const tableProblems = (claims: readonly Claim[]): string[] => {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const claim of claims) {
    if (seen.has(claim.id)) problems.push(`duplicate claim id: ${claim.id}`);
    seen.add(claim.id);
    if (claim.statement.trim() === "") problems.push(`${claim.id}: empty statement`);
    if (!globalPattern(claim.pattern).test(claim.teeth)) {
      problems.push(`${claim.id}: teeth sample does not match the pattern`);
    }
  }
  return problems;
};

describe("as-built claims", () => {
  const files = readTree();

  it("scans a non-vacuous production tree", () => {
    expect(files.size).toBeGreaterThan(200);
    expect(files.has(KNOWN_FILE)).toBe(true);
  });

  it("has one well-formed row per claim", () => {
    expect(CLAIMS).toHaveLength(8);
    expect(tableProblems(CLAIMS)).toEqual([]);
  });

  it("keeps every as-built claim zero-hit in production code", () => {
    expect(violations(CLAIMS, files)).toEqual([]);
  });

  it("rejects a duplicate id and a dead pattern", () => {
    const [first] = CLAIMS;
    expect(
      tableProblems([...CLAIMS, first]).some(p => p.startsWith("duplicate claim id")),
    ).toBe(true);
    expect(
      tableProblems([{ ...first, teeth: "nothing here" }]).some(p =>
        p.includes("teeth sample"),
      ),
    ).toBe(true);
  });

  it("catches a synthetic hit for every claim", () => {
    for (const claim of CLAIMS) {
      expect(
        violations([claim], new Map([["synthetic.ts", claim.teeth]])).length,
        claim.id,
      ).toBeGreaterThan(0);
      expect(
        violations([claim], new Map([["synthetic.ts", "const clean = true;"]])),
      ).toEqual([]);
    }
  });

  it("does not count a comment mention as a claim violation", () => {
    const claim = CLAIMS.find(candidate => candidate.surface === "code")!;
    expect(
      violations([claim], new Map([["synthetic.ts", `// ${claim.teeth}`]])),
    ).toEqual([]);
  });

  it("counts an @deprecated annotation on the raw surface", () => {
    const claim = CLAIMS.find(candidate => candidate.surface === "raw")!;
    expect(violations([claim], new Map([["synthetic.ts", claim.teeth]]))).toHaveLength(
      1,
    );
  });
});
