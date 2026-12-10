// test/js/guard/shared/tableGuard.test.ts - the obligation-table validator's rules, each driven by an in-memory bad copy.
//
// Every case calls the same pure function with a different broken spec: no
// filesystem, no mocks, no temporary directory. The positive control is first
// so a regression that makes the validator always red is caught too.
import { type TableSpec, tableProblems } from "./tableGuard.js";
import { describe, expect, it } from "vitest";

type Row = {
  readonly id: string;
  readonly status?: string;
  readonly reason?: string;
  readonly guards?: readonly string[];
};

const spec = (rows: Row[], extra: Partial<TableSpec<Row>> = {}): TableSpec<Row> => ({
  name: "probe table",
  ids: ["a", "b"],
  rows,
  idOf: row => row.id,
  ...extra,
});

describe("tableProblems", () => {
  it("accepts a complete table (positive control)", () => {
    expect(tableProblems(spec([{ id: "a" }, { id: "b" }]))).toEqual([]);
  });

  it("RED-S1: rejects a missing row", () => {
    expect(tableProblems(spec([{ id: "a" }]))).toContain(
      "probe table: b expected once, found 0",
    );
  });

  it("RED-S2: rejects a duplicated row", () => {
    expect(tableProblems(spec([{ id: "a" }, { id: "a" }, { id: "b" }]))).toContain(
      "probe table: a expected once, found 2",
    );
  });

  it("RED-S3: rejects an undeclared row id", () => {
    expect(tableProblems(spec([{ id: "a" }, { id: "b" }, { id: "x" }]))).toContain(
      "probe table: x is not a declared id",
    );
  });

  it("RED-S4: rejects an unknown status", () => {
    const rows = [{ id: "a", status: "weird" }, { id: "b" }];
    expect(
      tableProblems(spec(rows, { statuses: ["ok"], statusOf: row => row.status })),
    ).toContain("probe table: a unknown status weird");
  });

  it("RED-S5: rejects a non-terminal row without a reason", () => {
    expect(
      tableProblems(
        spec([{ id: "a" }, { id: "b" }], {
          requiresReason: row => row.id === "a",
          reasonOf: row => row.reason,
        }),
      ),
    ).toContain("probe table: a needs a reason");
  });

  it("RED-S6: rejects a reference that does not exist", () => {
    const rows = [{ id: "a", guards: ["gone"] }, { id: "b" }];
    expect(
      tableProblems(
        spec(rows, {
          refsOf: row => row.guards ?? [],
          refExists: ref => ref === "present",
        }),
      ),
    ).toContain("probe table: a references missing gone");
  });

  it("RED-S7: rejects an empty table", () => {
    expect(
      tableProblems<Row>({
        name: "probe table",
        ids: [],
        rows: [],
        idOf: row => row.id,
      }),
    ).toContain("probe table: empty table is never green");
  });

  it("RED-S8: rejects a duplicated declared id", () => {
    expect(
      tableProblems(spec([{ id: "a" }, { id: "b" }], { ids: ["a", "a", "b"] })),
    ).toContain("probe table: duplicate declared id");
  });

  it("rejects a spec that pairs a rule with no reader", () => {
    expect(
      tableProblems(
        spec([{ id: "a" }, { id: "b" }], { refsOf: row => row.guards ?? [] }),
      ),
    ).toContain("probe table: refsOf without refExists");
  });
});
