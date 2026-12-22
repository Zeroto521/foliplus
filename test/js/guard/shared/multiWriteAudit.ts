// test/js/guard/shared/multiWriteAudit - validates the declaration table against
// the discovered storages: count-exact rows, a real funnel, a checked revision,
// and reasons specific enough to name what they are talking about.
import { enclosing } from "./derivedCaches.js";
import type { StorageDeclaration } from "./multiWriteDeclarations.js";
import { storageKey } from "./multiWriteStorage.js";
import type { StorageRecord } from "./multiWriteStorage.js";
import ts from "typescript";

const escapeRegExp = (text: string): string =>
  text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const mentions = (reason: string, name: string): boolean =>
  new RegExp(`(^|[^A-Za-z0-9_$])${escapeRegExp(name)}([^A-Za-z0-9_$]|$)`).test(reason);

/** Comparison operators a revision gate can use. */
const COMPARISONS = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.LessThanToken,
  ts.SyntaxKind.LessThanEqualsToken,
  ts.SyntaxKind.GreaterThanToken,
  ts.SyntaxKind.GreaterThanEqualsToken,
]);

/** Enclosing functions of every comparison that mentions `revision`. */
const revisionChecks = (file: string, source: string, revision: string): string[] => {
  const sf = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const owners: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isBinaryExpression(node) &&
      COMPARISONS.has(node.operatorToken.kind) &&
      (node.left.getText(sf).includes(revision) ||
        node.right.getText(sf).includes(revision))
    ) {
      owners.push(enclosing(node, sf));
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return owners;
};

const MIN_REASON = 40;

/** Declaration audit for one scanned tree. Pure, so the injection tests run the
 *  same predicate as the real assertion. */
const storageDeclarationProblems = (
  records: readonly StorageRecord[],
  sources: Readonly<Record<string, string>>,
  declarations: readonly StorageDeclaration[],
): string[] => {
  const problems: string[] = [];
  const byKey = new Map<string, StorageRecord>();
  for (const record of records) {
    byKey.set(storageKey(record), record);
  }
  const declared = new Set<string>();
  for (const declaration of declarations) {
    const key = storageKey(declaration);
    if (declared.has(key)) {
      problems.push(`${key}: duplicate declaration`);
      continue;
    }
    declared.add(key);
    const record = byKey.get(key);
    if (!record) {
      problems.push(`${key}: stale declaration - no write found for this storage`);
      continue;
    }
    if (record.ambiguous) {
      problems.push(
        `${key}: storage label resolves to two declarations; qualify one of them`,
      );
    }
    const disposition = declaration.disposition;
    const hit = record.producers.length >= 2;
    const names = [
      ...record.writers.filter(
        writer => writer !== "constructor" && writer !== "(top-level)",
      ),
      ...(disposition.kind === "funnel" ? disposition.funnels : []),
      ...(disposition.kind === "revision" ? disposition.checkedIn : []),
    ];
    if (disposition.reason.trim().length < MIN_REASON) {
      problems.push(`${key}: reason is shorter than ${MIN_REASON} characters`);
    } else if (!names.some(name => mentions(disposition.reason, name))) {
      problems.push(
        `${key}: reason names none of its writers (${names.join(", ")}); a classification label is not a reason`,
      );
    }
    const unnamed = record.producers.filter(
      producer => !mentions(disposition.reason, producer),
    );
    if (unnamed.length > 0) {
      problems.push(
        `${key}: reason does not name every producer (missing: ${unnamed.join(", ")}) - a new write path needs an audit, not an old reason`,
      );
    }
    if (disposition.kind === "exempt" && !hit) {
      problems.push(`${key}: stale exemption - the storage is not multi-write`);
    }
    if (disposition.kind === "funnel") {
      if (disposition.funnels.length !== 1) {
        problems.push(`${key}: a funnel disposition declares exactly one funnel`);
      }
      for (const funnel of disposition.funnels) {
        if (!record.writers.includes(funnel)) {
          problems.push(`${key}: declared funnel ${funnel} no longer writes it`);
        }
      }
      for (const write of record.writes) {
        if (write.writer === "constructor" || write.writer === "(top-level)") {
          continue;
        }
        if (!disposition.funnels.includes(write.writer)) {
          problems.push(
            `${key}:${write.line} ${write.writer} writes outside the declared funnel (${disposition.funnels.join(", ")})`,
          );
        }
      }
    }
    if (disposition.kind === "revision") {
      if (disposition.checkedIn.length === 0) {
        problems.push(`${key}: a revision disposition declares at least one reader`);
      }
      const source = sources[declaration.file] ?? "";
      const checks = revisionChecks(declaration.file, source, disposition.revision);
      for (const reader of disposition.checkedIn) {
        const count = checks.filter(owner => owner === reader).length;
        if (count !== 1) {
          problems.push(
            `${key}: revision ${disposition.revision} is checked ${count} times in ${reader}, expected exactly 1`,
          );
        }
      }
      const stray = checks.filter(owner => !disposition.checkedIn.includes(owner));
      if (stray.length > 0) {
        problems.push(
          `${key}: revision ${disposition.revision} is also checked in ${stray.join(", ")}; declare every reader`,
        );
      }
      const uses = source.match(new RegExp(escapeRegExp(disposition.revision), "g"));
      if ((uses ?? []).length < 2) {
        problems.push(
          `${key}: revision ${disposition.revision} is never written or re-read - the gate is not a counter`,
        );
      }
    }
  }
  for (const record of records) {
    if (record.producers.length < 2) continue;
    if (declared.has(storageKey(record))) continue;
    problems.push(
      `${storageKey(record)}: undeclared multi-write storage (writers: ${record.producers.join(", ")}) - declare a funnel, a revision gate or an exemption with a reason`,
    );
  }
  return problems;
};

/** Every multi-write storage in the scanned surface, with the disposition that
 *  keeps it consistent. An exemption must explain why its writers cannot
 *  contradict each other; a row marked "convergence pending" is a known
 *  A-level instance whose refactor is a separate change, never a licence to
 *  add a third writer. */

export { storageDeclarationProblems };
