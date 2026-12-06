// test/js/guard/select-write-single-source — one home for programmatic select writes.
//
// A programmatic select write fires no change event, so ui/selectSync owns the
// value write, the optional placeholder class and the one bridged-dropdown
// refresh. This guard fails when a control hand-rolls that sequence again.
//
// The match is deliberately precise: receivers whose identifier contains
// "select" count, AND so does any identifier whose declaration or cast is
// statically typed as HTMLSelectElement — renaming a variable must not hide a
// select write. input.value (search prompts, colour/size inputs) and
// option.value (fresh <option> nodes) are still out of scope. The one helper
// write is an exact, reasoned exception below.
import { walkFiles } from "./shared/source-scan.js";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT0 = resolve(".");
const ROOTS = [resolve("foliplus/js/ui"), resolve("foliplus/js/control")];

/** Exact site + reason exceptions; a new one must name both and stay anchored. */
const ALLOWED: Record<string, string> = {
  "ui/listbox/selectSync.ts:22: el.value = value":
    "the one programmatic select write home (writeSelectValue)",
};

/**
 * Walked once: every assertion below scans the same two roots. The list is a
 * module-load snapshot, so a file removed between the walk and a later read
 * throws ENOENT. That race predates the snapshot (walk and reads were always
 * separate); it is not swallowed on purpose - a guard must fail loudly rather
 * than silently shrink its scan.
 */
const SOURCE_FILES = ROOTS.flatMap(dir => [...walkFiles(dir, { extensions: [".ts"] })]);

const REL = (file: string): string =>
  file.replace(/\\/g, "/").replace(/^.*foliplus\/js\//, "");

// The receiver may be exactly "select" or start with it ("selectInput"), so
// the prefix before "select" is optional. The assignment lookahead keeps
// equality checks (value === x) from being read as writes.
const RECEIVER = String.raw`(?:[A-Za-z_$][\w$]*)?[Ss]elect[\w$]*`;
const WRITE_RE = new RegExp(String.raw`\b(${RECEIVER})\s*\.\s*value\s*=(?!=)`, "g");
const CAST_RE =
  /\(\s*([A-Za-z_$][\w$]*)\s+as\s+HTMLSelectElement\s*\)\s*\.\s*value\s*=(?!=)/g;
const DISPATCH_RE = new RegExp(
  String.raw`\b(${RECEIVER})\s*\.\s*dispatchEvent\(\s*new Event\(\s*["']change["']`,
  "g",
);

const isSelectType = (sf: ts.SourceFile, type?: ts.TypeNode): boolean =>
  type !== undefined &&
  ts.isTypeReferenceNode(type) &&
  type.typeName.getText(sf) === "HTMLSelectElement";

/** Identifiers statically typed as a select — declarations, parameters and
 *  casts. This closes the rename loophole: the receiver's name is irrelevant
 *  once its DOM type is known. */
const typedSelectNames = (sf: ts.SourceFile): Set<string> => {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (
      (ts.isParameter(node) || ts.isVariableDeclaration(node)) &&
      ts.isIdentifier(node.name) &&
      isSelectType(sf, node.type)
    ) {
      names.add(node.name.text);
    }
    if (
      ts.isAsExpression(node) &&
      ts.isIdentifier(node.expression) &&
      isSelectType(sf, node.type)
    ) {
      names.add(node.expression.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return names;
};

/** AST hits for typed receivers that a name-based regex cannot see. */
const typedViolations = (text: string, rel: string): string[] => {
  // typedSelectNames matches only annotations whose text is exactly
  // HTMLSelectElement, so a file without that literal cannot produce a typed
  // hit. Parsing every file anyway was the guard's dominant cost.
  if (!text.includes("HTMLSelectElement")) return [];
  const sf = ts.createSourceFile(
    rel,
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const typed = typedSelectNames(sf);
  const hits: string[] = [];
  const siteOf = (node: ts.Node): string => {
    const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
    return `${rel}:${line}: ${sf.text.slice(node.getStart(sf), node.end).trim()}`;
  };
  const visit = (node: ts.Node): void => {
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(node.left) &&
      node.left.name.text === "value" &&
      ts.isIdentifier(node.left.expression) &&
      typed.has(node.left.expression.text)
    ) {
      hits.push(`direct value write — ${siteOf(node)}`);
    }
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "dispatchEvent" &&
      ts.isIdentifier(node.expression.expression) &&
      typed.has(node.expression.expression.text) &&
      node.arguments.some(
        arg => ts.isNewExpression(arg) && arg.expression.getText(sf) === "Event",
      )
    ) {
      hits.push(`hand-rolled change dispatch — ${siteOf(node)}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
};

const violationsIn = (text: string, rel: string): string[] => {
  const found = new Set<string>();
  const record = (label: string, site: string): void => {
    if (ALLOWED[site] === undefined) found.add(`${label} — ${site}`);
  };
  for (const [label, re] of [
    ["direct value write", WRITE_RE],
    ["cast value write", CAST_RE],
    ["hand-rolled change dispatch", DISPATCH_RE],
  ] as const) {
    for (const match of text.matchAll(re)) {
      const line = text.slice(0, match.index ?? 0).split("\n").length;
      record(label, `${rel}:${line}: ${match[0].trim()}`);
    }
  }
  for (const hit of typedViolations(text, rel)) {
    const split = hit.indexOf(" — ");
    record(hit.slice(0, split), hit.slice(split + 3));
  }
  return [...found];
};

const violations = (): string[] => {
  const hits: string[] = [];
  for (const file of SOURCE_FILES) {
    hits.push(...violationsIn(readFileSync(file, "utf8"), REL(file)));
  }
  return hits;
};

describe("programmatic select writes have one home", () => {
  it("names only real exception sites", () => {
    const files = new Set(SOURCE_FILES.map(REL));
    const stale = Object.keys(ALLOWED)
      .map(site => site.split(":")[0])
      .filter(file => !files.has(file));
    expect(stale, stale.join("; ")).toEqual([]);
    for (const site of Object.keys(ALLOWED)) {
      const match = site.match(/^(.+):(\d+): (.*)$/);
      expect(match, `unparsable allowlist anchor: ${site}`).not.toBeNull();
      if (match === null) continue;
      const [, file, lineNo, text] = match;
      const lines = readFileSync(join(ROOT0, "foliplus/js", file), "utf8").split("\n");
      expect(
        lines[Number(lineNo) - 1]?.trim().startsWith(text.trim()),
        `stale line anchor: ${site}`,
      ).toBe(true);
    }
  });

  it("has no direct select value write or hand-rolled change dispatch", () => {
    const hits = violations();
    expect(hits, hits.join("\n")).toEqual([]);
  });

  it("matches bare and prefix select receivers but not comparisons", () => {
    const src = [
      'select.value = "a";',
      'selectInput.value = "b";',
      'xSelect.value = "c";',
      'fieldSelect.value === "a";',
      "x.value === y;",
      'input.value = "prompt";',
      'option.value = "new";',
      'select.dispatchEvent(new Event("change"));',
      'selectInput.dispatchEvent(new Event("change"));',
    ].join("\n");
    const hits = violationsIn(src, "probe.ts");
    const joined = hits.join("\n");
    expect(joined).toContain("select.value =");
    expect(joined).toContain("selectInput.value =");
    expect(joined).toContain("xSelect.value =");
    expect(joined).toContain('select.dispatchEvent(new Event("change"');
    expect(joined).toContain('selectInput.dispatchEvent(new Event("change"');
    expect(hits.some(hit => hit.includes("==="))).toBe(false);
    expect(hits.some(hit => hit.includes("input.value"))).toBe(false);
    expect(hits.some(hit => hit.includes("option.value"))).toBe(false);

    const castHits = violationsIn(
      [
        "(x as HTMLSelectElement).value = y;",
        "(x as HTMLSelectElement).value === y;",
      ].join("\n"),
      "probe.ts",
    );
    expect(castHits.join("\n")).toContain("(x as HTMLSelectElement).value =");
    expect(castHits.some(hit => hit.includes("==="))).toBe(false);
  });

  it("catches a renamed receiver with a static HTMLSelectElement type", () => {
    const src = [
      'const el: HTMLSelectElement = document.querySelector("select")!;',
      'el.value = "x";',
      'el.dispatchEvent(new Event("change"));',
    ].join("\n");
    const hits = violationsIn(src, "probe.ts").join("\n");
    expect(hits).toContain("el.value =");
    expect(hits).toContain('el.dispatchEvent(new Event("change"))');
  });
  it("the shared write helper has no test-only emit branch", () => {
    const src = readFileSync(
      join(ROOT0, "foliplus/js/ui/listbox/selectSync.ts"),
      "utf8",
    );
    expect(
      src,
      "emit had no production consumer; user-like events belong to the owning control",
    ).not.toMatch(/\bemit\s*\??\s*:/);
    expect(src).not.toMatch(/dispatchEvent\(/);
  });
});
