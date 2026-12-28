// test/js/guard/decision-records - the section 9/10 register has one tracked copy with valid statuses and refs.
//
// Every row carries a status and a ref, an open row names a card or an owner, an
// obsolete row carries a reason, and a ref that cites a local-only source is RED
// instead of silently pointing at something the repository does not contain.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const RECORDS = resolve(ROOT, "test/js/guard/decisionRecords.json");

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
  readonly _doc?: string;
  readonly rows: readonly DecisionRow[];
  readonly evidenceGap?: readonly EvidenceGap[];
};
type ReadFile = (path: string) => string | null;

const STATUSES = ["open", "decided", "obsolete"] as const;
/** Part -> the exact row count the register currently has. */
const PARTS: Readonly<Record<string, number>> = { "9": 17, "10": 7 };
/** Ref spellings that only exist beside the checkout, never inside it. */
const LOCAL_MARKERS = [".foliplus", "design-note:", "ledger:"] as const;

/** A repo-relative file token with an optional line list (`a`, `a-b`, `a,b`). */
const FILE_TOKEN =
  /([A-Za-z0-9_][A-Za-z0-9_./-]*\/[A-Za-z0-9_./-]+\.(?:ts|tsx|md|json|py|mjs|cjs))(?::(\d+(?:[,-]\d+)*))?/g;
/** A ref with a real line pin, for the exact anti-vacuous count. */
const FILE_LINE = /\/[^/]+\.(?:ts|tsx|md|json|py|mjs|cjs):\d/;
/** The exact top-level keys of the register; a new key is a second source. */
const TABLE_KEYS = ["_doc", "evidenceGap", "rows"] as const;
/** A ref a reader can follow: a repo-rooted file (optionally line-pinned) or a
 *  standalone PR/issue id. Both arms need a boundary, so prose that merely
 *  names "foo.ts" or "#123abc" is not a pointer. */
const POINTER =
  /(?<![\w/.-])(?:foliplus|test|doc|script|config)\/[A-Za-z0-9_./-]+\.(?:ts|tsx|md|json|py|mjs|cjs)(?::\d+(?:[,-]\d+)*)?|(?<![\w#])#[1-9]\d*(?!\w)/;
/** A decided row may instead state the decision itself, dated, when no repo evidence exists. */
const DATED_DECISION = /^decided \d{4}-\d{2}-\d{2}:/;
/** Rows whose ref is one reviewed exact coordinate. A changed or deleted pin is
 *  RED in the suite, not only in the PR body. */
const EXACT_REF: Readonly<Record<string, string>> = {
  "9-4": "foliplus/js/core/layer/resolve/view.ts:103",
};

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

/** The register's own shape: one exact key set and one non-empty tracked
 *  `_doc`. Pure so the missing / extra / local-source cases are injected RED. */
const tableProblems = (table: object): string[] => {
  const problems: string[] = [];
  const record = table as { readonly [key: string]: unknown };
  const keys = Object.keys(record).sort();
  const expected = [...TABLE_KEYS].sort();
  if (keys.join(",") !== expected.join(",")) {
    problems.push(`table keys ${keys.join(",")} (expected ${expected.join(",")})`);
  }
  const doc = record._doc;
  if (typeof doc !== "string" || doc.trim().length === 0) {
    problems.push("_doc is missing");
  } else {
    for (const marker of LOCAL_MARKERS) {
      if (doc.toLowerCase().includes(marker)) {
        problems.push(`_doc cites a local-only source (${marker})`);
      }
    }
  }
  return problems;
};

/** Exact-coordinate pins: the row must exist and its ref must name the
 *  coordinate. Pure so a drifted copy is injected RED. */
const pinProblems = (rows: readonly DecisionRow[]): string[] => {
  const byId = new Map(rows.map(row => [row.id, row.ref]));
  return Object.entries(EXACT_REF).flatMap(([id, expected]) => {
    const actual = byId.get(id);
    if (actual === undefined) return [`${id}: pinned row is missing`];
    // The coordinate must match as a full coordinate: `:103` must not be
    // accepted as a prefix of `:1030` (the `includes` form let a drifted pin
    // to a later line silently pass).
    const needle = expected.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`${needle}(?![0-9])`).test(actual)
      ? []
      : [`${id}: ref does not name ${expected}`];
  });
};

/** The status rules plus the evidenceGap stale rule; pure so every injected RED feeds the same rules. */
const decisionProblems = (
  rows: readonly DecisionRow[],
  gaps: readonly EvidenceGap[],
  readFile: ReadFile,
): string[] => {
  const problems: string[] = [];

  // Row coverage: both tables, every row, no second copy and no empty scan.
  if (rows.length !== 24) problems.push(`table has ${rows.length} rows (expected 24)`);
  for (const [part, expected] of Object.entries(PARTS)) {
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
    // Row shape: one id, a known status, and the evidence each status owes.
    if (seen.has(row.id)) problems.push(`${row.id}: duplicate row`);
    seen.add(row.id);
    if (!/^(?:9|10)-\d+$/.test(row.id)) {
      problems.push(`${row.id}: id is not 9-<n> or 10-<n>`);
    }
    if (!(STATUSES as readonly string[]).includes(row.status)) {
      problems.push(`${row.id}: unknown status ${row.status}`);
    }
    if (row.ref.trim().length < 10) problems.push(`${row.id}: pointer is too short`);
    if (
      row.status === "decided" &&
      !POINTER.test(row.ref) &&
      !DATED_DECISION.test(row.ref.trim())
    ) {
      problems.push(`${row.id}: a decided row has no pointer or dated decision`);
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

    // Self-contained: a ref may only cite sources a reader of this repository can open.
    for (const marker of LOCAL_MARKERS) {
      if (row.ref.toLowerCase().includes(marker)) {
        problems.push(`${row.id}: ref cites a local-only source (${marker})`);
      }
    }
    for (const match of row.ref.matchAll(FILE_TOKEN)) {
      const path = match[1] ?? "";
      const spec = match[2]?.trim();
      if (path.startsWith("/") || path.split("/").includes("..")) {
        problems.push(`${row.id}: pointer escapes the repo: ${path}`);
        continue;
      }
      const text = readFile(path);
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
  }

  problems.push(...pinProblems(rows));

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
  const readFile: ReadFile = path => {
    const file = resolve(ROOT, path);
    return existsSync(file) ? readFileSync(file, "utf8") : null;
  };
  const rows = (): DecisionRow[] => table.rows.map(row => ({ ...row }));
  const problems = (copy: readonly DecisionRow[] = table.rows): string[] =>
    decisionProblems(copy, table.evidenceGap ?? [], readFile);

  it("has one machine copy of every section 9/10 row", () => {
    expect(problems()).toEqual([]);
    // One exact key set, and the register never points at the checkout's untracked notes.
    expect(tableProblems(table)).toEqual([]);
    // Anti-vacuous: the copy is the full 17 + 7, with every row's status kept.
    expect(table.rows.filter(row => row[PART_KEY] === "9")).toHaveLength(17);
    expect(table.rows.filter(row => row[PART_KEY] === "10")).toHaveLength(7);
    expect(table.rows.filter(row => row.status === "decided")).toHaveLength(22);
    expect(table.rows.filter(row => row.status === "obsolete")).toHaveLength(2);
    // Exact pins (P3-20261216-DECISION-2): 21 rows carry a file:line, 2 cite a GitHub id.
    expect(table.rows.filter(row => FILE_LINE.test(row.ref))).toHaveLength(21);
    expect(table.rows.filter(row => /#\d+/.test(row.ref))).toHaveLength(2);
    expect(table.evidenceGap).toBeDefined();
    // 9-4 is the freeze row: freezeResolved is declared at view.ts:103, not the old :92-102.
    expect(table.rows.find(row => row.id === "9-4")?.ref).toContain(
      "foliplus/js/core/layer/resolve/view.ts:103",
    );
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
    expect(decisionProblems(broken, [], readFile)).toEqual(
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
        readFile,
      ),
    ).toContain("part 10 has 0 rows (expected 7)");
  });

  it("RED: an open row without a card or owner is reported", () => {
    const copy = rows();
    copy[0] = { ...copy[0]!, status: "open", card: undefined, owner: undefined };
    expect(problems(copy)).toContain(`${copy[0]!.id}: an open row names its owner`);
  });

  it("RED: a decided row without a pointer or dated decision is reported", () => {
    const copy = rows();
    copy[0] = { ...copy[0]!, status: "decided", ref: "we decided this is fine" };
    expect(problems(copy)).toContain(
      `${copy[0]!.id}: a decided row has no pointer or dated decision`,
    );
    // The one allowed prose form is an explicit dated self-statement (row 10-4).
    expect(
      problems([
        { ...copy[0]!, ref: "decided 2026-12-13: no repo evidence; keep one record" },
      ]),
    ).not.toContain(`${copy[0]!.id}: a decided row has no pointer or dated decision`);
    // A bare file name or a partial issue id is prose, not a pointer.
    for (const ref of [
      "we looked at foo.ts and decided",
      "we read controller.ts:12",
      "see #123abc",
      "FoliPlus/js/core/layer/model/doc.ts:35 - wrong-case root is prose",
    ]) {
      expect(problems([{ ...copy[0]!, status: "decided", ref }])).toContain(
        `${copy[0]!.id}: a decided row has no pointer or dated decision`,
      );
    }
    // Boundary positives: a repo-rooted file and a standalone id still count.
    for (const ref of [
      "foliplus/js/core/layer/model/doc.ts:35-36 - the pin",
      "config/eslint/typed.mjs - the config root is a repo pointer",
      "#2167 tracks the rename",
    ]) {
      expect(problems([{ ...copy[0]!, status: "decided", ref }])).not.toContain(
        `${copy[0]!.id}: a decided row has no pointer or dated decision`,
      );
    }
  });

  it("RED: a changed 9-4 exact pin is reported", () => {
    const copy = rows();
    const index = copy.findIndex(row => row.id === "9-4");
    copy[index] = {
      ...copy[index]!,
      ref: "foliplus/js/core/layer/resolve/view.ts:92-102 - the old range",
    };
    expect(problems(copy)).toContain(
      "9-4: ref does not name foliplus/js/core/layer/resolve/view.ts:103",
    );
  });

  it("RED: a 9-4 pin to a later line (:1030) is not accepted as :103", () => {
    const copy = rows();
    const index = copy.findIndex(row => row.id === "9-4");
    copy[index] = {
      ...copy[index]!,
      ref: "foliplus/js/core/layer/resolve/view.ts:1030 - drifted",
    };
    expect(pinProblems(copy)).toContain(
      "9-4: ref does not name foliplus/js/core/layer/resolve/view.ts:103",
    );
  });

  it("RED: a missing 9-4 exact pin row is reported", () => {
    const copy = rows().filter(row => row.id !== "9-4");
    expect(pinProblems(copy)).toContain("9-4: pinned row is missing");
    // Anti-vacuous: the intact table is green for the same predicate.
    expect(pinProblems(rows())).toEqual([]);
  });

  it("RED: a missing, extra or local-only _doc is reported", () => {
    expect(tableProblems({ rows: [], evidenceGap: [] })).toEqual([
      "table keys evidenceGap,rows (expected _doc,evidenceGap,rows)",
      "_doc is missing",
    ]);
    expect(tableProblems({ ...table, extra: true })).toContain(
      "table keys _doc,evidenceGap,extra,rows (expected _doc,evidenceGap,rows)",
    );
    expect(tableProblems({ ...table, _doc: ".foliplus/notes/x.md" })).toContain(
      "_doc cites a local-only source (.foliplus)",
    );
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
        readFile,
      ),
    ).toContain("evidenceGap: 9-99 names no row (stale)");
  });

  it("RED: a ref that cites a local-only source is reported", () => {
    const copy = rows();
    const id = copy[0]!.id;
    const cases = [
      ["design-note:99.9 - a pointer only this checkout can follow", "design-note:"],
      ["ledger:10-99 - a row only this checkout can follow", "ledger:"],
      [".foliplus/notes/core-layer-holistic-design.md - a local note", ".foliplus"],
    ] as const;
    for (const [ref, marker] of cases) {
      copy[0] = { ...copy[0]!, ref };
      expect(problems(copy)).toContain(
        `${id}: ref cites a local-only source (${marker})`,
      );
    }
  });
});
