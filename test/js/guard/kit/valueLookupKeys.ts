// test/js/guard/kit/valueLookupKeys — table-keyed lookup literals must spell keys from the table.
import ts from "typescript";

type ValueTableSet = {
  readonly table: { readonly name: string; readonly file: string };
  readonly values: ReadonlySet<string>;
};

/** One bare object key in a lookup typed by a value table is a second copy of
 *  a table value: `{ any: fn }` under `Record<LiveRule, F>` must be written
 *  `[LIVE_RULE.ANY]`. Returns the problem text, or null when the key is fine. */
const bareLookupKeyProblem = (
  node: ts.PropertyAssignment,
  checker: ts.TypeChecker,
  valueTableSets: readonly ValueTableSet[],
): string | null => {
  if (
    !(ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) ||
    !ts.isObjectLiteralExpression(node.parent)
  ) {
    return null;
  }
  const names = new Set(
    checker
      .getContextualType(node.parent)
      ?.getProperties()
      .map(p => p.name) ?? [],
  );
  const matching = valueTableSets.filter(
    ({ values }) => values.size === names.size && [...values].every(v => names.has(v)),
  );
  return matching.length === 0
    ? null
    : `object key "${node.name.text}" spells a bare literal for ${matching
        .map(({ table }) => `${table.name} (${table.file})`)
        .join(", ")}; write [TABLE.KEY]`;
};

export { bareLookupKeyProblem };
