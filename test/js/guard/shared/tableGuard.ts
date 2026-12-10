// test/js/guard/shared/tableGuard - one structural validator for the design-note obligation tables.
//
// The section 8 invariants, the presence transition table and the API version
// rules all repeat the same shape: a closed id set, one row per id, an optional
// status axis, a reason for anything not terminal, and owner references that
// must exist. Each table used to hand-write that shape; this module owns it
// once. Row semantics stay with each table - this validator answers "is the
// table complete and self-consistent", never "is the transition correct".

/** The shape every obligation table repeats. Row is unconstrained except for
 *  the id the table must resolve through idOf. */
type TableSpec<Row> = {
  /** Human name used in every message, e.g. "section 8 invariants". */
  readonly name: string;
  /** The closed key set the table must cover exactly once. */
  readonly ids: readonly string[];
  readonly rows: readonly Row[];
  readonly idOf: (row: Row) => string;
  /** The status axis, when the table has one. Pair with statusOf. */
  readonly statuses?: readonly string[];
  readonly statusOf?: (row: Row) => string | undefined;
  /** A row that is not terminal must explain itself. Pair with reasonOf. */
  readonly requiresReason?: (row: Row) => boolean;
  readonly reasonOf?: (row: Row) => string | undefined;
  /** References that must resolve (guard stems, owner symbols...). Pair with refExists. */
  readonly refsOf?: (row: Row) => readonly string[];
  readonly refExists?: (ref: string) => boolean;
};

/** Every structural problem of one table, as human-readable messages. Empty is
 *  green. The paired fields are checked first: a rule without its reader is a
 *  spec bug, not a silently skipped check. */
const tableProblems = <Row>(spec: TableSpec<Row>): string[] => {
  const problems: string[] = [];
  if (spec.ids.length === 0 || spec.rows.length === 0) {
    return [`${spec.name}: empty table is never green`];
  }
  if (new Set(spec.ids).size !== spec.ids.length) {
    problems.push(`${spec.name}: duplicate declared id`);
  }
  if (spec.statuses !== undefined && spec.statusOf === undefined) {
    problems.push(`${spec.name}: statuses without statusOf`);
  }
  if (spec.requiresReason !== undefined && spec.reasonOf === undefined) {
    problems.push(`${spec.name}: requiresReason without reasonOf`);
  }
  if (spec.refsOf !== undefined && spec.refExists === undefined) {
    problems.push(`${spec.name}: refsOf without refExists`);
  }
  const byId = new Map<string, Row[]>();
  for (const row of spec.rows) {
    const id = spec.idOf(row);
    const found = byId.get(id) ?? [];
    found.push(row);
    byId.set(id, found);
  }
  const declared = new Set(spec.ids);
  for (const id of spec.ids) {
    const found = byId.get(id) ?? [];
    if (found.length !== 1) {
      problems.push(`${spec.name}: ${id} expected once, found ${found.length}`);
    }
  }
  for (const [id, found] of byId) {
    if (!declared.has(id)) problems.push(`${spec.name}: ${id} is not a declared id`);
    for (const row of found) {
      const status = spec.statusOf?.(row);
      if (
        status !== undefined &&
        spec.statuses !== undefined &&
        !spec.statuses.includes(status)
      ) {
        problems.push(`${spec.name}: ${id} unknown status ${status}`);
      }
      if (
        spec.requiresReason?.(row) === true &&
        (spec.reasonOf?.(row) ?? "").trim().length === 0
      ) {
        problems.push(`${spec.name}: ${id} needs a reason`);
      }
      for (const ref of spec.refsOf?.(row) ?? []) {
        if (spec.refExists?.(ref) === false) {
          problems.push(`${spec.name}: ${id} references missing ${ref}`);
        }
      }
    }
  }
  return problems;
};

export { tableProblems };
export type { TableSpec };
