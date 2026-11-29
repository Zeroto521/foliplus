// The body-mount guard: user-visible floating layers must mount on the
// covering surface (platform/fullscreen.ts fullscreenSurface, or
// platform/floating.ts mountFloating), never on a bare document.body.
// Native fullscreen renders only the fullscreen element's subtree, and
// foliplus's pseudo-fullscreen covers the viewport with the opaque map, so
// a body-mounted overlay is invisible in either mode.
//
// Detection is AST-based: a call is a mount only when the receiver is the
// document.body property access; an object literal is a mount only when its
// parent property initializes from document.body. Comments and string/template
// literals cannot fabricate either shape. Exemptions come only from real
// single-line comments (leading/trailing ranges), with a reason at least 8
// characters long. A mount via a variable alias (`const host = document.body;`
// then `host.appendChild(...)`) is a KNOWN LIMITATION: the AST does not track
// bindings, so a reviewer reading the diff is the line of defence.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const REPO_ROOT = resolve(process.cwd());
const JS_ROOT = resolve(REPO_ROOT, "foliplus", "js");
const MIN_REASON_LENGTH = 8;

type Hit = { line: number; source: string };

const isDocumentBody = (node: ts.Expression): boolean =>
  ts.isPropertyAccessExpression(node) &&
  ts.isIdentifier(node.expression) &&
  node.expression.text === "document" &&
  node.name.text === "body";

const isBodyAppendCall = (node: ts.CallExpression): boolean => {
  const callee = node.expression;
  return (
    ts.isPropertyAccessExpression(callee) &&
    (callee.name.text === "appendChild" || callee.name.text === "append") &&
    isDocumentBody(callee.expression)
  );
};

/** True comment ranges only — never text inside a string or template literal. */
const exemptCommentLines = (source: string, file: ts.SourceFile): Set<number> => {
  const lines = new Set<number>();
  const lineStarts: number[] = [0];
  for (let i = 0; i < source.length; i++) {
    if (source.charCodeAt(i) === 10 /* \n */) lineStarts.push(i + 1);
  }
  const lineAt = (pos: number): number => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid]! <= pos) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
  const collect = (ranges: readonly ts.CommentRange[] | undefined): void => {
    for (const range of ranges ?? []) {
      if (range.kind !== ts.SyntaxKind.SingleLineCommentTrivia) continue;
      const text = source.slice(range.pos, range.end).trim();
      const match = /^\/\/\s*body-mount-exempt:[ \t]*(.+)$/.exec(text);
      if (match && (match[1] ?? "").trim().length >= MIN_REASON_LENGTH) {
        lines.add(lineAt(range.pos));
      }
    }
  };
  const visit = (node: ts.Node): void => {
    collect(ts.getLeadingCommentRanges(source, node.getFullStart()));
    collect(ts.getTrailingCommentRanges(source, node.getEnd()));
    ts.forEachChild(node, visit);
  };
  visit(file);
  return lines;
};

const scan = (lines: string[]): Hit[] => {
  const source = lines.join("\n");
  const file = ts.createSourceFile(
    "scan.ts",
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const lineAt = (pos: number): number => source.slice(0, pos).split(/\r?\n/).length;
  const exemptLines = exemptCommentLines(source, file);
  const hits: Hit[] = [];
  const add = (pos: number): void => {
    const line = lineAt(pos);
    if (exemptLines.has(line) || exemptLines.has(line - 1)) return;
    hits.push({ line, source: (lines[line - 1] ?? "").trim() });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && isBodyAppendCall(node)) add(node.getStart(file));
    if (ts.isObjectLiteralExpression(node)) {
      for (const prop of node.properties) {
        if (
          ts.isPropertyAssignment(prop) &&
          ((ts.isIdentifier(prop.name) && prop.name.text === "parent") ||
            (ts.isStringLiteral(prop.name) && prop.name.text === "parent")) &&
          isDocumentBody(prop.initializer)
        ) {
          add(prop.getStart(file));
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return hits;
};

const productionFiles = (dir: string, out: string[] = []): string[] => {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const stat = statSync(full);
    if (stat.isDirectory()) productionFiles(full, out);
    else if (name.endsWith(".ts")) out.push(full);
  }
  return out;
};

describe("body-mount guard", () => {
  it("every document.body mount in production carries a substantive exempt reason", () => {
    const offenders: string[] = [];
    for (const file of productionFiles(JS_ROOT)) {
      const raw = readFileSync(file, "utf8");
      if (!raw.includes("document.body")) continue;
      const sourceLines = raw.split(/\r?\n/);
      for (const hit of scan(sourceLines)) {
        const rel = relative(REPO_ROOT, file).replace(/\\/g, "/");
        offenders.push(`${rel}:${hit.line}  ${hit.source}`);
      }
    }
    const header = [
      "user-visible overlays must mount on the covering surface",
      "(platform/fullscreen fullscreenSurface, or platform/floating",
      "mountFloating); a bare document.body mount is invisible in native",
      "and pseudo fullscreen. Add a // body-mount-exempt: <reason> comment",
      `(reason must be at least ${MIN_REASON_LENGTH} chars) on the mount line`,
      "or the one above. Offending sites:",
    ].join("\n");
    expect(offenders, [header, ...offenders].join("\n")).toEqual([]);
  });

  it("a bare mount without the marker trips", () => {
    expect(scan(["document.body.appendChild(el);"])).toHaveLength(1);
  });

  it("a mount with a substantive reason does not trip", () => {
    expect(
      scan([
        "// body-mount-exempt: transient probe, removed same tick",
        "document.body.appendChild(el);",
      ]),
    ).toHaveLength(0);
  });

  it("an exempt marker with an empty reason does NOT exempt", () => {
    expect(
      scan(["// body-mount-exempt:", "document.body.appendChild(el);"]),
    ).toHaveLength(1);
  });

  it("an exempt marker with a too-short reason does NOT exempt", () => {
    expect(
      scan(["// body-mount-exempt: ok", "document.body.appendChild(el);"]),
    ).toHaveLength(1);
  });

  it("detects the optional-chaining shape", () => {
    expect(scan(["document.body?.appendChild(el);"])).toHaveLength(1);
  });

  it("detects the parent-prop shape with or without a trailing comma", () => {
    expect(scan(['dom.el("div", {', "  parent: document.body,", "});"])).toHaveLength(
      1,
    );
    expect(scan(['dom.el("div", { parent: document.body });'])).toHaveLength(1);
  });

  it("a non-body parent is not the subject", () => {
    expect(scan(["map.getContainer().appendChild(el);"])).toHaveLength(0);
    expect(scan(["panel.appendChild(el);"])).toHaveLength(0);
  });

  it("a mention inside a comment or string does not trip", () => {
    expect(
      scan(["// document.body.appendChild(el); example", "const x = 1;"]),
    ).toHaveLength(0);
    expect(
      scan(['const msg = "use document.body.appendChild(el) here";']),
    ).toHaveLength(0);
  });

  it("ignores mounts inside block comments and template literals", () => {
    expect(
      scan(["/*", "document.body.appendChild(el);", "*/", "const x = 1;"]),
    ).toHaveLength(0);
    expect(scan(["/* document.body.appendChild(el); */", "const x = 1;"])).toHaveLength(
      0,
    );
    expect(scan(["const t = `document.body.appendChild(el);`;"])).toHaveLength(0);
  });

  it("does not let a string or block comment forge an exemption", () => {
    expect(
      scan([
        'const note = "// body-mount-exempt: transient probe";',
        "document.body.appendChild(el);",
      ]),
    ).toHaveLength(1);
    expect(
      scan([
        "/* // body-mount-exempt: transient probe */",
        "document.body.appendChild(el);",
      ]),
    ).toHaveLength(1);
    expect(
      scan([
        "const t = `// body-mount-exempt: transient probe`;",
        "document.body.appendChild(el);",
      ]),
    ).toHaveLength(1);
  });

  it("keeps a real mount after a URL string containing //", () => {
    expect(
      scan(['const url = "https://example.test";', "document.body.appendChild(el);"]),
    ).toHaveLength(1);
  });
});
