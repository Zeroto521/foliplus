// test/js/guard/decision-records.test.ts - the section 9/10 decision ledger keeps a status its pointers can verify.
//
// .foliplus/ (the design note's home) is not tracked, so CI cannot read the
// prose table. This tracked machine copy pins every row's status and pointer;
// the guard closes it in both directions: coverage of the 24 rows, a closed
// three-state vocabulary, resolvable pointers and real card shapes. Card
// CONTENT cannot be checked offline - cardScope records why a card covers a
// row for the reviewer instead.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const RECORDS = "test/js/guard/shared/decisionRecords.json";

type Status = "decided" | "open" | "obsolete";
interface DecisionRecord {
  readonly id: string;
  readonly section: "9" | "10";
  readonly status: Status;
  readonly pointer?: string;
  readonly card?: string;
  readonly cardScope?: string;
  readonly owner?: string;
  readonly reason?: string;
  readonly note?: string;
}

const STATUSES: readonly Status[] = ["decided", "open", "obsolete"];
/** A pointer is a verifiable shape: a file:line or a card. */
const POINTER = /^(?:[\w./-]+\.(?:ts|py|md|json):\d+|#\d+)$/;
const CARD = /^#\d+$/;
const MIN_REASON = 20;

const recordsOf = (file = RECORDS): DecisionRecord[] =>
  JSON.parse(readFileSync(resolve(ROOT, file), "utf8")) as DecisionRecord[];

/** S1: the machine copy covers exactly the prose rows (17 + 7), once each. */
const coverageProblems = (records: readonly DecisionRecord[]): string[] => {
  const problems: string[] = [];
  for (const [section, count] of [
    ["9", 17],
    ["10", 7],
  ] as const) {
    const rows = records.filter(record => record.section === section);
    if (rows.length !== count) {
      problems.push(`section ${section}: expected ${count} rows, found ${rows.length}`);
    }
    const ids = new Set(rows.map(record => record.id));
    if (ids.size !== rows.length) problems.push(`section ${section}: duplicate id`);
    for (let n = 1; n <= count; n += 1) {
      if (!ids.has(`${section}-${n}`)) {
        problems.push(`section ${section}: missing row ${n}`);
      }
    }
  }
  return problems;
};

/** S2: the closed three-state vocabulary and the obligation of each state. */
const shapeProblems = (records: readonly DecisionRecord[]): string[] => {
  const problems: string[] = [];
  for (const record of records) {
    if (!STATUSES.includes(record.status)) {
      problems.push(`${record.id}: unknown status ${record.status}`);
      continue;
    }
    if (record.status === "decided" && record.pointer === undefined) {
      problems.push(`${record.id}: decided without a pointer`);
    }
    if (
      record.status === "open" &&
      record.card === undefined &&
      record.owner === undefined
    ) {
      problems.push(`${record.id}: open without a card or owner`);
    }
    if (
      record.status === "obsolete" &&
      (record.reason ?? "").trim().length < MIN_REASON
    ) {
      problems.push(`${record.id}: obsolete without a reason`);
    }
    if (record.card !== undefined) {
      if (!CARD.test(record.card)) {
        problems.push(`${record.id}: card must be a GitHub id`);
      }
      if ((record.cardScope ?? "").trim().length < MIN_REASON) {
        problems.push(`${record.id}: card without a cardScope`);
      }
    }
    if (record.pointer !== undefined && !POINTER.test(record.pointer)) {
      problems.push(`${record.id}: unverifiable pointer ${record.pointer}`);
    }
  }
  return problems;
};

/** S3: every file:line pointer resolves. Card pointers are shape-checked by S2;
 *  card CONTENT needs the network and is out of scope for an offline guard. */
const pointerProblems = (records: readonly DecisionRecord[]): string[] => {
  const problems: string[] = [];
  const lineCountOf = (rel: string): number | null => {
    if (!existsSync(resolve(ROOT, rel))) return null;
    return readFileSync(resolve(ROOT, rel), "utf8").split(/\r?\n/).length;
  };
  for (const record of records) {
    const pointer = record.pointer;
    if (pointer === undefined) continue;
    const fileLine = /^(.+):(\d+)$/.exec(pointer);
    if (!fileLine) continue;
    const lines = lineCountOf(fileLine[1]);
    if (lines === null) {
      problems.push(`${record.id}: pointer file missing ${fileLine[1]}`);
    } else if (Number(fileLine[2]) > lines) {
      problems.push(`${record.id}: pointer line ${fileLine[2]} past ${lines}`);
    }
  }
  return problems;
};

describe("decision records", () => {
  const records = recordsOf();

  it("covers the prose rows exactly once each", () => {
    expect(records.length).toBe(24);
    expect(coverageProblems(records)).toEqual([]);
  });

  it("keeps the three-state vocabulary honest", () => {
    expect(shapeProblems(records)).toEqual([]);
  });

  it("resolves every file pointer", () => {
    // Anti-vacuous: most rows point at a file:line, so this cannot pass on an
    // empty pointer set.
    expect(
      records.filter(record => record.pointer?.includes(":")).length,
    ).toBeGreaterThan(10);
    expect(pointerProblems(records)).toEqual([]);
  });

  it("turns RED on a duplicate id and a missing row", () => {
    expect(coverageProblems([...records, records[0]])).toContainEqual(
      expect.stringContaining("duplicate id"),
    );
    expect(
      coverageProblems(records.filter(record => record.id !== "10-3")),
    ).toContainEqual(expect.stringContaining("section 10: expected 7 rows, found 6"));
  });

  it("turns RED on an open row without a card or owner and a decided row without a pointer", () => {
    expect(shapeProblems([{ id: "x", section: "10", status: "open" }])).toContainEqual(
      expect.stringContaining("open without"),
    );
    expect(
      shapeProblems([{ id: "x", section: "9", status: "decided" }]),
    ).toContainEqual(expect.stringContaining("decided without"));
  });

  it("turns RED on an obsolete row without a reason and a card without scope", () => {
    expect(
      shapeProblems([{ id: "x", section: "10", status: "obsolete" }]),
    ).toContainEqual(expect.stringContaining("obsolete without"));
    expect(
      shapeProblems([{ id: "x", section: "10", status: "open", card: "#1" }]),
    ).toContainEqual(expect.stringContaining("card without a cardScope"));
    expect(
      shapeProblems([
        {
          id: "x",
          section: "10",
          status: "open",
          card: "nope",
          cardScope: "a real scope reason here",
        },
      ]),
    ).toContainEqual(expect.stringContaining("GitHub id"));
  });

  it("turns RED on a missing pointer file and a pointer line past the file end", () => {
    expect(
      pointerProblems([
        { id: "x", section: "9", status: "decided", pointer: "foliplus/js/gone.ts:1" },
      ]),
    ).toContainEqual(expect.stringContaining("pointer file missing"));
    expect(
      pointerProblems([
        { id: "y", section: "9", status: "decided", pointer: "package.json:99999" },
      ]),
    ).toContainEqual(expect.stringContaining("past"));
  });
});
