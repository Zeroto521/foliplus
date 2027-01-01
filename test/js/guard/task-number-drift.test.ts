import { walkFiles } from "./kit/sourceScan.js";
import { readFileSync } from "fs";
import { basename, relative, resolve } from "path";
import { describe, expect, it } from "vitest";

// Drift guard: internal identifiers must never leak into source, tests,
// comments or documentation. These families are internal-only:
//
//   - `task-NN` / `card-N`: task-board and card ids. A PR or issue reference
//     is spelled "#1234" (no prefix) and is fine; a bare dash-number id is not.
//   - a bare PR number: `PR <n>` or `pr-<n>`. The repository convention is
//     "#1785", so only those prefixed forms are scanned; a context-free number
//     is never treated as a PR id (it would flag line numbers and counts).
//   - `§N.N`: clause numbers of design/spec notes that live outside this
//     repository. A reader here cannot follow them, so the sentence has to
//     stand on its own instead.
//   - a citation of a markdown file that this repository does not contain: a
//     design note kept beside the checkout is invisible to everyone else, so
//     the comment has to carry the reasoning itself.
//   - a roadmap stage/phase id (numeric spellings only): numbering that belongs
//     to a plan outside this repository. Interaction step phases (a two-click
//     circle, a marker's first placement) are not roadmap ids and stay natural
//     language in their own tests.
//   - an internal planning code: a batch or option label from a plan that is not
//     in this repository (a stage letter with digits, a hyphenated option name).
//     Only multi-character forms are scanned: one letter and one digit is
//     ordinary here (H3 hexbin cells, a fixture layer `B1`, Unicode `C0/C1`), so
//     those stay natural language. Review numbering (a priority id, a batch
//     letter) is deliberately not scanned: no owner has ruled on it. The option
//     label is ordinary English too ("the option label is ..."), so a genuine prose hit
//     is escaped by an exact allowlist entry - that is what the table is for,
//     and the cost is accepted rather than narrowing the family to nothing.
//
// The scan covers foliplus/, test/, script/ and doc/, including JSON
// allowlists: an internal id in a card field is just as unreadable to a
// reader as one in source. The expensive per-line pass is entered only when
// a file really carries one of the marker shapes.
// Allowed exceptions are exact path + exact line + exact matched phrase, never
// a path fragment, so a differently named probe file cannot inherit one.
const REPO_ROOT = resolve(".");
const ROADMAP_ID_PATTERN = "\\b(?:stage|phase)[-\\s]\\d+\\b";
const ROADMAP_ID_RE = new RegExp(ROADMAP_ID_PATTERN, "i");
// Spelled so this file's own source does not match (the guard scans itself):
// a character class, an optional-space and a plus keep the pattern text away
// from the codes it matches.
const PLANNING_CODE_PATTERN =
  "\\b(?:I10[a]|B2[abc]|B4[ab]|M2-\\s?C|RED-\\s?S|Option\\s+A)\\b";
const PLANNING_CODE_RE = new RegExp(PLANNING_CODE_PATTERN);
const INTERNAL_RES: { name: string; re: RegExp }[] = [
  { name: "task-NN", re: /task-\d+/ },
  { name: "card-N", re: /\bcard-\d+\b/ },
  { name: "§N.N", re: /§\s*\d/ },
  { name: "roadmap stage/phase id", re: ROADMAP_ID_RE },
  // A PR id only when the prefix makes it unambiguous; "#1785" stays the
  // sanctioned spelling and a bare number is never a hit.
  { name: "bare PR number", re: /\b(?:PR|pr)(?:\s+|-)(?!\#)\d+\b/ },
  { name: "planning code", re: PLANNING_CODE_RE },
];
type RoadmapExemption = { line: number; phrase: string };

/** Six interaction-step comments, each pinned by exact path, line and text. */
const ROADMAP_PHASE_ALLOWED: Record<string, readonly RoadmapExemption[]> = {
  "foliplus/js/control/MeasureControl/mode/circle.ts": [
    { line: 229, phrase: "phase".concat(" 1") },
  ],
  "test/js/control/MeasureControl/mode/circle.test.ts": [
    { line: 73, phrase: "Phase".concat(" 0") },
    { line: 76, phrase: "Phase".concat(" 1") },
    { line: 294, phrase: "phase".concat("-0") },
  ],
  "test/js/control/MeasureControl/mode/marker.test.ts": [
    { line: 764, phrase: "Phase".concat(" 0") },
    { line: 767, phrase: "Phase".concat(" 1") },
  ],
};
const isRoadmapExempt = (rel: string, lineNo: number, matched: string): boolean =>
  (ROADMAP_PHASE_ALLOWED[rel] ?? []).some(
    e => e.line === lineNo && e.phrase.toLowerCase() === matched.toLowerCase(),
  );

type InternalExemption = {
  name: string;
  line: number;
  phrase: string;
  reason: string;
};

/** Exact path + line + matched phrase + reason, never a path fragment. A stale
 *  entry is itself a hit, so a later rewrite of the line forces its removal.
 *  Empty today: the one historical card id was rewritten out of its note. The
 *  mechanism is still exercised by the synthetic probes below, so the next
 *  entry inherits a tested stale check. */
const INTERNAL_ID_ALLOWED: Record<string, readonly InternalExemption[]> = {};

const isInternalExempt = (
  rel: string,
  lineNo: number,
  name: string,
  matched: string,
  allowed: Record<string, readonly InternalExemption[]> = INTERNAL_ID_ALLOWED,
): boolean =>
  (allowed[rel] ?? []).some(
    e =>
      e.name === name &&
      e.line === lineNo &&
      e.phrase.toLowerCase() === matched.toLowerCase(),
  );

const staleExemptionHits = (
  rel: string,
  lines: string[],
  allowed: Record<string, readonly InternalExemption[]> = INTERNAL_ID_ALLOWED,
): string[] =>
  (allowed[rel] ?? []).flatMap(e =>
    (lines[e.line - 1] ?? "").includes(e.phrase)
      ? []
      : [`${rel}: stale internal-id exemption at line ${e.line} (${e.name})`],
  );

/** Exemptions whose file is no longer walked (deleted or renamed). The per-line
 *  check never sees such a file, so the path set is checked separately. */
const unvisitedExemptionHits = (
  visited: Set<string>,
  allowed: Record<string, readonly InternalExemption[]> = INTERNAL_ID_ALLOWED,
): string[] =>
  Object.keys(allowed)
    .filter(rel => !visited.has(rel))
    .map(rel => `${rel}: stale internal-id exemption (file not found)`);

/** One family over one file's lines. Shared by the real scan and the RED/GREEN
 *  probes so the probes exercise the exact code the guard runs. */
const familyHits = (
  rel: string,
  lines: string[],
  name: string,
  re: RegExp,
): string[] => {
  const all = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
  const hits: string[] = [];
  for (const [i, line] of lines.entries()) {
    for (const m of line.matchAll(all)) {
      if (name === "roadmap stage/phase id" && isRoadmapExempt(rel, i + 1, m[0])) {
        continue;
      }
      if (isInternalExempt(rel, i + 1, name, m[0])) continue;
      hits.push(`${rel}:${i + 1}: ${name} matched "${m[0]}"`);
    }
  }
  return hits;
};
const MD_CITE_RE = /\b([A-Za-z0-9_.-]+\.md)\b/;
const COMMENT_RE = /(^|\s)(\/\/|\*|\/\*|#|"""|''')/;
const ALLOWED: string[] = [];
const SOURCE_EXT = new Set([
  ".ts",
  ".tsx",
  ".py",
  ".js",
  ".mjs",
  ".cjs",
  ".rst",
  ".json",
]);
const SKIP_DIR = new Set([
  "node_modules",
  "dist",
  ".venv",
  ".git",
  "coverage",
  ".agents",
  "__pycache__",
  // Scratch space (notes / tmp / design packets) and sandbox-generated pytest
  // caches: untracked, not source. The walker also cannot read some of them in
  // a sandboxed checkout.
  ".foliplus",
  ".pytest_cache",
]);

/** Every markdown file this repository actually contains, by basename. A
 *  citation of anything else is a pointer to a checkout-local note. */
function repoMarkdown(): Set<string> {
  const files = [...walkFiles(REPO_ROOT, { skip: SKIP_DIR, extensions: [".md"] })];
  return new Set(files.map(f => basename(f)));
}

/** The tree the scan covers. Returned once so the main test can also assert
 *  that the walk found a real repository instead of an empty directory. */
const scannedFiles = (): string[] => [
  ...walkFiles(resolve(REPO_ROOT, "foliplus"), {
    skip: SKIP_DIR,
    extensions: [...SOURCE_EXT],
  }),
  ...walkFiles(resolve(REPO_ROOT, "test"), {
    skip: SKIP_DIR,
    extensions: [...SOURCE_EXT],
  }),
  ...walkFiles(resolve(REPO_ROOT, "script"), {
    skip: SKIP_DIR,
    extensions: [...SOURCE_EXT],
  }),
  ...walkFiles(resolve(REPO_ROOT, "doc"), {
    skip: SKIP_DIR,
    extensions: [...SOURCE_EXT],
  }),
];

/** One file's hits: the fast path first, then every family. The planning-code
 *  probe goes through this function, so dropping its marker from the fast path
 *  is RED instead of invisible to a familyHits-only probe. */
const fileHits = (rel: string, text: string, md: Set<string>): string[] => {
  const lines = text.split("\n");
  const hits: string[] = [];
  // An exemption must still describe the line it was written for; a stale
  // line number is a drift of its own and must not stay invisible.
  for (const e of ROADMAP_PHASE_ALLOWED[rel] ?? []) {
    if (!(lines[e.line - 1] ?? "").includes(e.phrase)) {
      hits.push(`${rel}: stale roadmap exemption at line ${e.line}`);
    }
  }
  hits.push(...staleExemptionHits(rel, lines));
  // Fast path: none of the markers means no citation and no internal id,
  // so skip the per-line pass entirely.
  if (
    !text.includes("task-") &&
    !text.includes("card-") &&
    !text.includes("§") &&
    !text.includes(".md") &&
    !ROADMAP_ID_RE.test(text) &&
    !PLANNING_CODE_RE.test(text) &&
    !/\b(?:PR|pr)[\s-]/.test(text)
  ) {
    return hits;
  }
  for (const { name, re } of INTERNAL_RES) {
    hits.push(...familyHits(rel, lines, name, re));
  }
  // Foreign-markdown citations are a source-comment rule. RST uses a
  // different directive syntax and its prose citations are handled by the
  // docs build, so this half stays scoped to code comments.
  if (!rel.endsWith(".rst")) {
    for (const [i, line] of lines.entries()) {
      if (!COMMENT_RE.test(line)) continue;
      const m = line.match(MD_CITE_RE);
      if (!m || md.has(m[1])) continue;
      // A CLI example such as --report=out.md names a file the command
      // writes, not a document it cites.
      const before = line.slice(0, m.index ?? 0).trimEnd();
      if (before.endsWith("=")) continue;
      hits.push(`${rel}:${i + 1}: cites untracked markdown "${m[1]}"`);
    }
  }
  return hits;
};

/** The whole scan. `injected` runs through the same per-file pass as a walked
 *  file: a test can prove the fast path without writing into the tree while the
 *  other repo-wide guards are reading it in parallel. */
const scanTree = (
  injected: Record<string, string> = {},
): { walked: number; hits: string[] } => {
  const files = scannedFiles();
  const md = repoMarkdown();
  const hits: string[] = [];
  const visited = new Set<string>();
  for (const file of files) {
    const rel = relative(REPO_ROOT, file).replace(/\\/g, "/");
    visited.add(rel);
    if (ALLOWED.includes(rel)) continue;
    hits.push(...fileHits(rel, readFileSync(file, "utf-8"), md));
  }
  for (const [rel, text] of Object.entries(injected)) {
    visited.add(rel);
    hits.push(...fileHits(rel, text, md));
  }
  hits.push(...unvisitedExemptionHits(visited));
  return { walked: files.length, hits };
};

describe("internal identifiers stay out of source", () => {
  it("finds no internal task, card, PR, clause, stage, planning code or foreign markdown citation", () => {
    const { walked, hits } = scanTree();
    // Anti-vacuous: a walk that finds nothing (wrong cwd, broken glob) would
    // otherwise pass this test with an empty hit list.
    expect(walked).toBeGreaterThan(300);
    expect(hits).toEqual([]);
  }, 60_000);

  it("scans an injected file through the same per-file pass", () => {
    const { walked, hits } = scanTree({
      "probe.ts": `// task${"-7"} did the split`,
    });
    expect(walked).toBeGreaterThan(300);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.join("\n")).toContain("probe.ts");
  });

  it("recognises numeric roadmap ids while leaving step phases to exact files", () => {
    const re = INTERNAL_RES.find(r => r.name === "roadmap stage/phase id")!.re;
    expect(re.test("stage".concat("-2 transient home"))).toBe(true);
    expect(re.test("stage".concat(" 3 wires the protocol"))).toBe(true);
    expect(re.test("phase".concat("-2 direction"))).toBe(true);
    expect(re.test("Phase".concat(" 0 - no center yet"))).toBe(true);
    expect(re.test("stage and phase are ordinary words")).toBe(false);

    const circle = "test/js/control/MeasureControl/mode/circle.test.ts";
    expect(isRoadmapExempt(circle, 73, "Phase".concat(" 0"))).toBe(true);
    expect(isRoadmapExempt(circle.concat(".probe.ts"), 73, "Phase".concat(" 0"))).toBe(
      false,
    );
    expect(isRoadmapExempt(circle, 74, "Phase".concat(" 0"))).toBe(false);
    expect(isRoadmapExempt(circle, 73, "Phase".concat(" 99"))).toBe(false);
    expect(SOURCE_EXT.has(".rst")).toBe(true);
    expect(ROADMAP_PHASE_ALLOWED[circle]).toHaveLength(3);
  });

  it("recognises card ids and only prefixed bare PR numbers", () => {
    const lines = (s: string): string[] => s.split("\n");
    const family = (name: string): { name: string; re: RegExp } =>
      INTERNAL_RES.find(r => r.name === name)!;

    const card = family("card-N");
    expect(
      familyHits("probe.ts", lines("const x = card-" + "42;"), card.name, card.re),
    ).toHaveLength(1);
    expect(
      familyHits("probe.ts", lines("const x = discard-" + "42;"), card.name, card.re),
    ).toEqual([]);

    const pr = family("bare PR number");
    expect(
      familyHits("probe.ts", lines("see PR" + " 1785"), pr.name, pr.re),
    ).toHaveLength(1);
    expect(
      familyHits("probe.ts", lines("see pr" + "-1785"), pr.name, pr.re),
    ).toHaveLength(1);
    expect(familyHits("probe.ts", lines("see PR #1785"), pr.name, pr.re)).toEqual([]);
    expect(familyHits("probe.ts", lines("the count is 1785"), pr.name, pr.re)).toEqual(
      [],
    );
  });

  it("recognises multi-character planning codes and leaves ordinary tokens alone", () => {
    const md = repoMarkdown();
    // The same per-file pass the tree scan uses, fast path included: a marker
    // dropped from the prefilter is RED here, not invisible.
    const hits = (text: string): string[] => fileHits("probe.ts", text, md);
    // Synthesised, so this file does not carry the literal it bans.
    const red = [
      "I10" + "a",
      "B2" + "a",
      "B4" + "b",
      "M2" + "-C",
      "RED" + "-S",
      "Option" + " A",
      "task" + "-7",
    ];
    for (const code of red) {
      expect(hits(`// ${code} did the split`), code).toHaveLength(1);
    }
    // The same line without the code is green.
    expect(hits("// the split did it")).toEqual([]);
    // One letter and one digit is ordinary here, so those families stay out of
    // the guard: fixture ids, H3 hexbin, Unicode blocks, SVG path data and a
    // city-name fixture.
    for (const plain of [
      'const id = "B1";',
      "H3 hexbin cell",
      "C0/C1 separators",
      "S2 fixture",
      '<path d="M3 9 V3 H9 M15 3 H21"/>',
      'await geocode(map, "UniqueCity C3", "en");',
    ]) {
      expect(hits(plain), plain).toEqual([]);
    }
  });

  it("an internal-id exemption is exact and must not go stale", () => {
    const rel = "probe/notes.ts";
    const allowed: Record<string, readonly InternalExemption[]> = {
      [rel]: [{ name: "card-N", line: 2, phrase: "card-" + "30", reason: "probe" }],
    };
    expect(isInternalExempt(rel, 2, "card-N", "card-" + "30", allowed)).toBe(true);
    expect(isInternalExempt(rel, 3, "card-N", "card-" + "30", allowed)).toBe(false);
    expect(isInternalExempt(rel, 2, "card-N", "card-" + "31", allowed)).toBe(false);
    expect(staleExemptionHits(rel, ["x", "x"], allowed)).toHaveLength(1);
    expect(staleExemptionHits(rel, ["x", "bench card-" + "30"], allowed)).toEqual([]);
    // A deleted or renamed file is stale even though its lines are never read.
    expect(unvisitedExemptionHits(new Set(["kept/file.ts"]), allowed)).toEqual([
      `${rel}: stale internal-id exemption (file not found)`,
    ]);
    expect(unvisitedExemptionHits(new Set([rel]), allowed)).toEqual([]);
    // The live table is empty and must stay stale-free by construction.
    expect(staleExemptionHits("any/file.ts", ["x"])).toEqual([]);
  });
});
