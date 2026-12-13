// test/js/guard/decision-records — the open-question table has one machine copy with a valid status and pointer.
//
// The design note is local-only, so CI cannot read it; this fixture is the tracked
// half. A row without a status or a pointer is a question nobody owns.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const RECORDS = resolve(process.cwd(), "test/js/guard/decisionRecords.json");

type DecisionRow = {
  readonly id: string;
  readonly status: string;
  readonly ref: string;
};
type DecisionTable = { readonly rows: readonly DecisionRow[] };

const STATUSES = ["open", "decided", "obsolete"] as const;

/** Shape rule for the machine copy; an open row must name who resolves it. */
const decisionProblems = (rows: readonly DecisionRow[]): string[] => {
  const problems: string[] = [];
  if (rows.length < 7) problems.push(`table has ${rows.length} rows (< 7)`);
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.id)) problems.push(`${row.id}: duplicate row`);
    seen.add(row.id);
    if (!/^10-\d+$/.test(row.id)) problems.push(`${row.id}: id is not 10-<n>`);
    if (!(STATUSES as readonly string[]).includes(row.status)) {
      problems.push(`${row.id}: unknown status ${row.status}`);
    }
    if (row.ref.trim().length < 10) problems.push(`${row.id}: pointer is too short`);
    if (row.status === "open" && !/owner [a-z]+/.test(row.ref)) {
      problems.push(`${row.id}: an open row names its owner`);
    }
  }
  return problems;
};

describe("decision records", () => {
  const table = JSON.parse(readFileSync(RECORDS, "utf8")) as DecisionTable;

  it("has one machine copy of every open-question row", () => {
    expect(decisionProblems(table.rows)).toEqual([]);
  });

  it("RED: an unknown status, a duplicate and a bare pointer are reported", () => {
    const broken = [
      { id: "10-1", status: "done", ref: "section 10 self ruling (reject)" },
      { id: "10-1", status: "open", ref: "short" },
    ];
    expect(decisionProblems(broken)).toEqual(
      expect.arrayContaining([
        "10-1: unknown status done",
        "10-1: duplicate row",
        "10-1: pointer is too short",
        "10-1: an open row names its owner",
      ]),
    );
  });
});
