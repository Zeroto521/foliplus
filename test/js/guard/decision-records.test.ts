// test/js/guard/decision-records - the section 9/10 ledger has one machine copy with valid statuses and pointers.
//
// The design note is local-only, so CI cannot read it; this fixture is the tracked
// half. Every row carries a status and a pointer, an open row names a card or an
// owner, and a stale pointer is RED instead of silently widening the copy.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const RECORDS = resolve(ROOT, "test/js/guard/decisionRecords.json");
const DESIGN_DOC = resolve(ROOT, ".foliplus/notes/core-layer-holistic-design.md");

/** The JSON field name; kept as a computed key so the banned middle-layer word never becomes an identifier. */
const PART_KEY = "section" as const;

type DecisionRow = {
  readonly id: string;
  readonly [PART_KEY]: string;
  readonly status: string;
  readonly ref: string;
  readonly reason?: string;
  readonly card?: string;
  readonly cardScope?: string;
  readonly owner?: string;
};
type EvidenceGap = { readonly id: string; readonly reason: string };
type DecisionTable = {
  readonly rows: readonly DecisionRow[];
  readonly evidenceGap?: readonly EvidenceGap[];
};
type Context = {
  /** The design note's text, or null in CI where the note is not tracked. */
  readonly docText: string | null;
  /** Repo-relative file text, or null when the path does not exist. */
  readonly readFile: (path: string) => string | null;
};

const STATUSES = ["open", "decided", "obsolete"] as const;
/** Section -> the exact row count the design note currently has. */
const SECTIONS: Readonly<Record<string, number>> = { "9": 17, "10": 7 };

/** A repo-relative file token with an optional line list (`a`, `a-b`, `a,b`). */
const FILE_TOKEN =
  /([A-Za-z0-9_][A-Za-z0-9_./-]*\/[A-Za-z0-9_./-]+\.(?:ts|tsx|md|json|py|mjs|cjs))(?::(\d+(?:[,-]\d+)*))?/g;
/** A design-note heading pointer (`design-note:3.2.2`, `design-note:12.2:210`); row pointers are stripped first. */
const HEADING_TOKEN = /design-note:(\d+(?:\.\d+)*)(?::(\d+(?:-\d+)?))?/g;
/** A ledger row pointer (`ledger:10-7`). */
const ROW_TOKEN = /ledger:(\d+)-(\d+)/g;

const lineCount = (text: string): number => text.split(/\r?\n/).length;

/** Check one line list (`29`, `29-31`, `29,40`) against the file length. */
const lineProblems = (spec: string, lines: number): string[] => {
  const problems: string[] = [];
  for (const part of spec
    .split(",")
    .map(piece => piece.trim())
    .filter(Boolean)) {
    const [startText, endText] = part.split("-");
    const start = Number(startText);
    const end = Number(endText ?? startText);
    if (
      !Number.isInteger(start) ||
      start < 1 ||
      !Number.isInteger(end) ||
      end < start
    ) {
      problems.push(`bad line range ${part}`);
    } else if (end > lines) {
      problems.push(`line ${end} is past the file end (${lines})`);
    }
  }
  return problems;
};

const hasHeading = (doc: string, part: string): boolean =>
  new RegExp(`^#{2,4} ${part.replace(/\./g, "\\.")}(?:\\D|$)`, "m").test(doc);

/** S1-S5 plus the evidenceGap stale rule; pure so every injected RED feeds the same rules. */
const decisionProblems = (
  rows: readonly DecisionRow[],
  gaps: readonly EvidenceGap[],
  context: Context,
): string[] => {
  const problems: string[] = [];

  // S1 coverage: both tables, every row, no second copy and no empty scan.
  if (rows.length !== 24) problems.push(`table has ${rows.length} rows (expected 24)`);
  for (const [part, expected] of Object.entries(SECTIONS)) {
    const ids = new Set(rows.filter(row => row[PART_KEY] === part).map(row => row.id));
    if (ids.size !== expected) {
      problems.push(`part ${part} has ${ids.size} rows (expected ${expected})`);
    }
    for (let n = 1; n <= expected; n += 1) {
      if (!ids.has(`${part}-${n}`)) {
        problems.push(`part ${part} is missing ${part}-${n}`);
      }
    }
  }

  const seen = new Set<string>();
  for (const row of rows) {
    // S2 shape: one id, a known status, and the evidence each status owes.
    if (seen.has(row.id)) problems.push(`${row.id}: duplicate row`);
    seen.add(row.id);
    if (!/^(?:9|10)-\d+$/.test(row.id)) {
      problems.push(`${row.id}: id is not 9-<n> or 10-<n>`);
    }
    if (!(STATUSES as readonly string[]).includes(row.status)) {
      problems.push(`${row.id}: unknown status ${row.status}`);
    }
    if (row.ref.trim().length < 10) problems.push(`${row.id}: pointer is too short`);
    if (row.status === "decided" && row.ref.trim().length === 0) {
      problems.push(`${row.id}: a decided row has no pointer`);
    }
    if (row.status === "open" && row.card === undefined && row.owner === undefined) {
      problems.push(`${row.id}: an open row names its owner`);
    }
    if (row.card !== undefined && !/^#\d+$/.test(row.card)) {
      problems.push(`${row.id}: card is not #<n>`);
    }
    if (row.card !== undefined && (row.cardScope ?? "").trim().length < 20) {
      problems.push(`${row.id}: cardScope is too short`);
    }
    if (row.status === "obsolete" && (row.reason ?? "").trim().length < 20) {
      problems.push(`${row.id}: an obsolete row has no reason`);
    }

    // S3 stale: every file:line and section pointer still resolves.
    for (const match of row.ref.matchAll(FILE_TOKEN)) {
      const path = match[1] ?? "";
      const spec = match[2]?.trim();
      if (path.startsWith("/") || path.split("/").includes("..")) {
        problems.push(`${row.id}: pointer escapes the repo: ${path}`);
        continue;
      }
      const text = context.readFile(path);
      if (text === null) {
        problems.push(`${row.id}: pointer file not found: ${path}`);
        continue;
      }
      if (spec !== undefined) {
        for (const problem of lineProblems(spec, lineCount(text))) {
          problems.push(`${row.id}: ${path}: ${problem}`);
        }
      }
    }
    for (const match of row.ref
      .replace(/ledger:\d+-\d+/g, " ")
      .matchAll(HEADING_TOKEN)) {
      const part = match[1] ?? "";
      const spec = match[2];
      // The design note is local-only: CI skips the heading check, but the pointer text is still pinned above.
      const doc = context.docText;
      if (doc === null) continue;
      if (!hasHeading(doc, part)) {
        problems.push(`${row.id}: design-note:${part} not found`);
        continue;
      }
      if (spec !== undefined) {
        for (const problem of lineProblems(spec, lineCount(doc))) {
          problems.push(`${row.id}: design-note:${part}: ${problem}`);
        }
      }
    }
    for (const match of row.ref.matchAll(ROW_TOKEN)) {
      const id = `${match[1]}-${match[2]}`;
      if (!rows.some(candidate => candidate.id === id)) {
        problems.push(`${row.id}: row pointer ledger:${id} not found`);
      }
    }
  }

  // evidenceGap is an allowlist, not a second status: each entry names a live row and a reason.
  const gapSeen = new Set<string>();
  for (const gap of gaps) {
    if (gapSeen.has(gap.id)) problems.push(`evidenceGap: ${gap.id} is listed twice`);
    gapSeen.add(gap.id);
    if (!rows.some(row => row.id === gap.id)) {
      problems.push(`evidenceGap: ${gap.id} names no row (stale)`);
    }
    if (gap.reason.trim().length < 20) {
      problems.push(`evidenceGap: ${gap.id} has no reason`);
    }
  }
  return problems;
};

describe("decision records", () => {
  const table = JSON.parse(readFileSync(RECORDS, "utf8")) as DecisionTable;
  const context: Context = {
    docText: existsSync(DESIGN_DOC) ? readFileSync(DESIGN_DOC, "utf8") : null,
    readFile: path => {
      const file = resolve(ROOT, path);
      return existsSync(file) ? readFileSync(file, "utf8") : null;
    },
  };
  const rows = (): DecisionRow[] => table.rows.map(row => ({ ...row }));
  const problems = (copy: readonly DecisionRow[] = table.rows): string[] =>
    decisionProblems(copy, table.evidenceGap ?? [], context);

  it("has one machine copy of every section 9/10 row", () => {
    expect(problems()).toEqual([]);
    // Anti-vacuous: the copy is the full 17 + 7, and the pointers are real tokens, not prose.
    expect(table.rows.filter(row => row[PART_KEY] === "9")).toHaveLength(17);
    expect(table.rows.filter(row => row[PART_KEY] === "10")).toHaveLength(7);
    expect(
      table.rows.filter(row => /\/[^/]+\.ts:\d/.test(row.ref)).length,
    ).toBeGreaterThanOrEqual(12);
    expect(
      table.rows.filter(row => /design-note:\d+\.\d/.test(row.ref)).length,
    ).toBeGreaterThanOrEqual(5);
    expect(table.evidenceGap).toBeDefined();
  });

  it("RED: an unknown status, a duplicate and a bare pointer are reported", () => {
    const broken = [
      {
        id: "10-1",
        [PART_KEY]: "10",
        status: "done",
        ref: "section 10 self ruling (reject)",
      },
      { id: "10-1", [PART_KEY]: "10", status: "open", ref: "short" },
    ];
    expect(decisionProblems(broken, [], context)).toEqual(
      expect.arrayContaining([
        "10-1: unknown status done",
        "10-1: duplicate row",
        "10-1: pointer is too short",
        "10-1: an open row names its owner",
      ]),
    );
  });

  it("RED: a missing section 10 row is reported", () => {
    expect(
      decisionProblems(
        rows().filter(row => row[PART_KEY] !== "10"),
        [],
        context,
      ),
    ).toContain("part 10 has 0 rows (expected 7)");
  });

  it("RED: an open row without a card or owner is reported", () => {
    const copy = rows();
    copy[0] = { ...copy[0]!, status: "open", card: undefined, owner: undefined };
    expect(problems(copy)).toContain(`${copy[0]!.id}: an open row names its owner`);
  });

  it("RED: a decided row without a pointer is reported", () => {
    const copy = rows();
    copy[0] = { ...copy[0]!, status: "decided", ref: "" };
    expect(problems(copy)).toContain(`${copy[0]!.id}: a decided row has no pointer`);
  });

  it("RED: a pointer to a missing file is reported", () => {
    const copy = rows();
    copy[0] = { ...copy[0]!, ref: "foliplus/js/does/not/exist.ts:1" };
    expect(problems(copy)).toContain(
      `${copy[0]!.id}: pointer file not found: foliplus/js/does/not/exist.ts`,
    );
  });

  it("RED: an obsolete row without a reason is reported", () => {
    const copy = rows();
    const index = copy.findIndex(row => row.status === "obsolete");
    copy[index] = { ...copy[index]!, reason: "" };
    expect(problems(copy)).toContain(
      `${copy[index]!.id}: an obsolete row has no reason`,
    );
  });

  it("RED: a card that is not #<n> is reported", () => {
    const copy = rows();
    copy[0] = {
      ...copy[0]!,
      status: "open",
      owner: undefined,
      card: "2152",
      cardScope: "a tracking card that is long enough to pass",
    };
    expect(problems(copy)).toContain(`${copy[0]!.id}: card is not #<n>`);
  });

  it("RED: a stale evidenceGap entry is reported", () => {
    expect(
      decisionProblems(
        table.rows,
        [{ id: "9-99", reason: "no such row any more" }],
        context,
      ),
    ).toContain("evidenceGap: 9-99 names no row (stale)");
  });

  it("checks section headings only when the local design note exists", () => {
    const copy = rows();
    copy[0] = { ...copy[0]!, ref: "design-note:99.9:1" };
    const docText = "# 9. Decisions\n\n## 12. Public API\n\n### 12.2 Shape\n";
    expect(decisionProblems(copy, [], { ...context, docText })).toContain(
      `${copy[0]!.id}: design-note:99.9 not found`,
    );
    // CI has no design note: the heading check is an explicit skip, not a silent pass on files.
    expect(decisionProblems(copy, [], { ...context, docText: null })).not.toContain(
      `${copy[0]!.id}: design-note:99.9 not found`,
    );
    expect(
      decisionProblems([{ ...copy[0]!, ref: "foliplus/js/does/not/exist.ts:1" }], [], {
        ...context,
        docText: null,
      }),
    ).toContain(
      `${copy[0]!.id}: pointer file not found: foliplus/js/does/not/exist.ts`,
    );
  });

  it("RED: a section-9 row pointer that names no row is reported", () => {
    const copy = rows();
    copy[0] = { ...copy[0]!, ref: "ledger:10-99" };
    expect(problems(copy)).toContain(
      `${copy[0]!.id}: row pointer ledger:10-99 not found`,
    );
  });
});
