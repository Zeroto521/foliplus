#!/usr/bin/env node
// script/check/value-kind-literal — persisted value-kind literals come from VALUE_KIND, never a drifting string
/**
 * Guard: bare VALUE_KIND literal drift over the by-value style surface.
 *
 * The by-value config kind is a persisted vocabulary: `kind: "numeric"` /
 * `kind: "category"` select the ramp arms and are stored in the record, so
 * they must never be spelled at a call site in a way that can drift from
 * VALUE_KIND (core/value/valueKind.ts). A typo at a call site would silently
 * misread or miswrite a persisted record.
 *
 * Scope: production `foliplus/js/**\*.ts` ONLY (tests simulate persisted
 * records with literals and are excluded). The guard detects the kind
 * literals only where they are a RUNTIME value:
 *   - object property assignment `{ kind: "numeric" }`
 *   - comparison `x.kind === "category"` / `x.kind !== "numeric"`
 *   - nullish fallback `x.kind ?? "numeric"`
 *   - switch case `case "numeric"` on a `.kind` discriminator
 * Type positions (`kind: "category"` in a `type` union — the ValueConfig
 * discriminated-union contract) are NOT runtime values and are ignored.
 *
 * Exclusions (separate vocabularies, not VALUE_KIND):
 *   - `filterFeature.ts` FieldKind (`"numeric" | "string" | "boolean"`) —
 *     a FILTER field vocabulary, not the by-value ramp kind.
 *   - FILL_MODE / ICON_KIND values — style-mode / icon-kind vocabularies.
 *     These are NOT excluded by a code path: the guard's literal set is only
 *     { 'numeric', 'category' } (VALUE_KIND), so FILL_MODE values
 *     ('solid' / 'value' / 'original') are a DIFFERENT literal set the guard
 *     never scans. When FILL_MODE is renamed to STYLE_MODE, decide
 *     separately whether the style-mode vocabulary also needs a drift guard;
 *     if it does, that is a new literal set to scan (or a second guard), not
 *     the removal of an existing exclusion. Do not claim a FILL_MODE
 *     exclusion exists here that the code does not implement.
 *
 * Whitelist: `core/value/valueKind.ts` itself (it DEFINES the constant).
 *
 * Usage: `node script/check/value-kind-literal.mjs [root]`
 *   Prints each violation as `file:line: text` and exits 1 when any are found.
 */
import { isEntry } from "../args.mjs";
import { repoRoot, resolveScanRoot } from "../build/build-path.mjs";
import { report } from "./report.mjs";
import { SKIP_DIR, collectSources } from "./source-scan.mjs";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const walk = (dir, out = []) =>
  collectSources(dir, { suffixes: [".ts"], skipDirs: SKIP_DIR, out });

/** The two ramp-arm kind literals that belong to VALUE_KIND. */
const KIND_LITERALS = new Set(["numeric", "category"]);

/** Files with a DIFFERENT kind vocabulary (never VALUE_KIND drift). */
const EXCLUDE_FILES = new Set(["foliplus/js/core/layer/resolve/filterFeature.ts"]);

/** Files that may legitimately hold the literals (they define the constant). */
const WHITELIST_FILES = new Set(["foliplus/js/core/value/valueKind.ts"]);

/** Walk a directory and return source files (`.ts`), skipping build dirs. */
/** Is `node` a property/element access on a `.kind` member? */
const isKindAccess = node => {
  if (ts.isPropertyAccessExpression(node)) return node.name.text === "kind";
  if (ts.isElementAccessExpression(node)) {
    const a = node.argumentExpression;
    return !!a && ts.isStringLiteral(a) && a.text === "kind";
  }
  return false;
};

/**
 * Find bare VALUE_KIND literals in the production source tree.
 * @param root repo root; production is scanned under `<root>/foliplus/js`.
 * @returns [{file, line, text, context}] — `file` is repo-relative.
 */
const findBareValueKindLiterals = (root = repoRoot(import.meta.url)) => {
  const targets = walk(path.join(root, "foliplus", "js"));
  const hits = [];
  for (const file of targets) {
    const rel = path.relative(root, file).split(path.sep).join("/");
    if (EXCLUDE_FILES.has(rel) || WHITELIST_FILES.has(rel)) continue;
    const content = fs.readFileSync(file, "utf8");
    const sf = ts.createSourceFile(
      rel,
      content,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    );

    const visit = node => {
      if (ts.isStringLiteral(node) && KIND_LITERALS.has(node.text)) {
        const p = node.parent;
        // Type positions (the ValueConfig discriminated-union contract) are
        // not runtime values.
        if (p && p.kind === ts.SyntaxKind.LiteralType) return;
        // Object property: { kind: "numeric" }
        if (
          p &&
          ts.isPropertyAssignment(p) &&
          ts.isIdentifier(p.name) &&
          p.name.text === "kind"
        ) {
          hits.push({
            file: rel,
            line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
            text: node.text,
            context: "property",
          });
          return;
        }
        // Comparison / nullish: x.kind === "category" | x.kind ?? "numeric"
        const OP_KINDS = new Set([
          ts.SyntaxKind.EqualsEqualsEqualsToken,
          ts.SyntaxKind.ExclamationEqualsEqualsToken,
          ts.SyntaxKind.EqualsEqualsToken,
          ts.SyntaxKind.ExclamationEqualsToken,
          ts.SyntaxKind.QuestionQuestionToken,
        ]);
        if (p && ts.isBinaryExpression(p) && OP_KINDS.has(p.operatorToken.kind)) {
          const other = p.left === node ? p.right : p.left;
          if (isKindAccess(other)) {
            hits.push({
              file: rel,
              line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
              text: node.text,
              context: "binary",
            });
            return;
          }
        }
        // Switch case: switch (x.kind) { case "numeric": ... }
        if (p && ts.isCaseClause(p) && p.expression === node) {
          hits.push({
            file: rel,
            line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
            text: node.text,
            context: "case",
          });
          return;
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return hits;
};

/** CLI entry — only when executed directly, never when a test imports this. */
const main = (root = repoRoot(import.meta.url)) => {
  const hits = findBareValueKindLiterals(root);
  return report("value-kind-literal", hits, {
    format: h =>
      `${h.file}:${h.line}: bare "${h.text}" kind literal — use VALUE_KIND.${h.text.toUpperCase()}`,
  });
};

const runCli = (argv, entry, selfUrl = fileURLToPath(import.meta.url)) => {
  if (isEntry(pathToFileURL(selfUrl).href, entry)) {
    process.exitCode = main(resolveScanRoot(argv[0], import.meta.url));
  }
};
runCli(process.argv.slice(2), process.argv[1]);

export { findBareValueKindLiterals, main, runCli, walk };
