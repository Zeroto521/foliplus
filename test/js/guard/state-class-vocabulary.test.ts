import { walkFiles } from "./shared/source-scan.js";
// test/js/guard/state-class-vocabulary — state class tokens are single-sourced.
//
// The generic class-owner guard only sees foliplus-* tokens. This guard uses
// the TypeScript AST (not a regex) so a class write written as an object value,
// a template literal, a className assignment, a setAttribute call or a local
// alias is recognised, while comments, URLs and code-looking strings are not.
// Owner declarations are read structurally too: a comment mentioning the word
// does not count, and a second owner declaration fails the guard.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const REPO = process.cwd();

type Token = "is-on" | "loading" | "visible" | "open";
const TOKENS: Token[] = ["is-on", "loading", "visible", "open"];
const OWNERS: Record<Token, string> = {
  "is-on": "foliplus/js/ui/sliderClassName.ts",
  loading: "foliplus/js/control/LocateControl/const.ts",
  visible: "foliplus/js/core/leaflet/deliconClassName.ts",
  open: "foliplus/js/control/LayerControl/const.ts",
};
// CSS parity: the owner token must still be the literal the selector keys on.
const CSS: Record<Token, { file: string; selector: string }> = {
  "is-on": {
    file: "foliplus/css/common/slider.css",
    selector: ".foliplus-slider-bubble.is-on",
  },
  loading: { file: "foliplus/css/control/LocateControl.css", selector: "&.loading" },
  visible: { file: "foliplus/css/common/icon.css", selector: "&.visible" },
  open: {
    file: "foliplus/css/control/LayerControl/menu.css",
    selector: ".foliplus-layer-more-menu.open",
  },
};

const TOKEN_WORD = /(is-on|loading|visible|open)/g;

const sourceFile = (src: string, file: string): ts.SourceFile =>
  ts.createSourceFile(
    file,
    src,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".js") ? ts.ScriptKind.JS : ts.ScriptKind.TS,
  );

const nodeText = (expr: ts.Expression | undefined): string | undefined => {
  if (!expr) return undefined;
  if (ts.isStringLiteralLike(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
    return expr.text;
  }
  return undefined;
};

/** Which owned word (if any) is written by this expression. */
const bareToken = (
  expr: ts.Expression | undefined,
  aliases: Map<string, string>,
): Token | undefined => {
  if (!expr) return undefined;
  if (ts.isIdentifier(expr)) {
    const alias = aliases.get(expr.text);
    return TOKENS.includes(alias as Token) ? (alias as Token) : undefined;
  }
  if (ts.isNoSubstitutionTemplateLiteral(expr)) {
    return TOKENS.find(token => expr.text.split(TOKEN_WORD).includes(token));
  }
  if (ts.isTemplateExpression(expr)) {
    for (const span of expr.templateSpans) {
      const hit = bareToken(span.expression, aliases);
      if (hit) return hit;
    }
    return TOKENS.find(token =>
      [expr.head.text, ...expr.templateSpans.map(s => s.literal.text)].some(part =>
        part.split(TOKEN_WORD).includes(token),
      ),
    );
  }
  const text = nodeText(expr);
  return TOKENS.find(token => text?.split(TOKEN_WORD).includes(token));
};

/** Literal class writes in one file. The AST never yields comments, so no
 *  comment stripping (string-aware or otherwise) is needed here. */
const collect = (
  root: string,
  dir = "foliplus/js",
  suffix = /\.ts$/,
  excludeOwners = true,
  scanSelectors = true,
): string[] => {
  const hits: string[] = [];
  const ownerPaths = new Set(Object.values(OWNERS));
  // The walker must collect the same extension the caller filters on: the
  // browser probe asks for `.js` entries, and a fixed `.ts` walk made that
  // assertion scan an empty set.
  const extensions = suffix.test("probe.js") ? [".js"] : [".ts"];
  for (const file of walkFiles(join(root, dir), { extensions })) {
    const rel = relative(root, file).replace(/\\/g, "/");
    if (excludeOwners && ownerPaths.has(rel)) continue;
    if (!suffix.test(file)) continue;
    const sf = sourceFile(readFileSync(file, "utf8"), rel);
    const aliases = new Map<string, string>();
    const visit = (node: ts.Node): void => {
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.initializer
      ) {
        const text = nodeText(node.initializer);
        if (text && TOKENS.includes(text as Token)) aliases.set(node.name.text, text);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);

    const scan = (node: ts.Node): void => {
      let written: Token | undefined;
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        if (
          ts.isPropertyAccessExpression(callee) &&
          /^(add|remove|toggle|contains)$/.test(callee.name.text) &&
          callee.expression.getText(sf).endsWith("classList")
        ) {
          written = node.arguments.map(arg => bareToken(arg, aliases)).find(Boolean);
        }
        const attr = nodeText(node.arguments[0]);
        if (
          ts.isPropertyAccessExpression(callee) &&
          callee.name.text === "setAttribute" &&
          attr === "class"
        ) {
          written = bareToken(node.arguments[1], aliases);
        }
      }
      if (
        ts.isPropertyAssignment(node) &&
        (node.name.getText(sf) === "class" || node.name.getText(sf) === '"class"')
      ) {
        written = bareToken(node.initializer, aliases);
      }
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        node.left.getText(sf).endsWith("className")
      ) {
        written = bareToken(node.right, aliases);
      }
      if (written) {
        const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        hits.push(`${rel}:${line + 1}: bare "${written}" class write`);
      }
      if (scanSelectors) {
        const texts: string[] = ts.isStringLiteralLike(node)
          ? [node.text]
          : ts.isTemplateExpression(node)
            ? [node.head.text, ...node.templateSpans.map(s => s.literal.text)]
            : [];
        const read = TOKENS.find(token =>
          texts.some(text => new RegExp(`\\.${token}\\b`).test(text)),
        );
        if (read) {
          const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
          hits.push(`${rel}:${line + 1}: selector reads ".${read}"`);
        }
      }
      ts.forEachChild(node, scan);
    };
    scan(sf);
  }
  return hits;
};

describe("state-class vocabulary", () => {
  it("has exactly one structural owner per token", () => {
    for (const token of TOKENS) {
      const sf = sourceFile(
        readFileSync(join(REPO, OWNERS[token]), "utf8"),
        OWNERS[token],
      );
      const sites: string[] = [];
      const visit = (node: ts.Node): void => {
        if (nodeText(node as ts.Expression) === token) {
          const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
          sites.push(`${OWNERS[token]}:${line + 1}`);
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
      expect(sites, `${token} must have exactly one owner declaration`).toHaveLength(1);
    }
  });

  it("keys the CSS selector on the same owner literal", () => {
    for (const token of TOKENS) {
      const css = readFileSync(join(REPO, CSS[token].file), "utf8");
      expect(css, `${token} CSS selector drifted`).toContain(CSS[token].selector);
    }
  });

  it("flags no bare state-class write in production TS", () => {
    expect(collect(REPO)).toEqual([]);
  });

  // Reviewed snapshot of the browser snippets that write a state token
  // directly. Before the walker fix this assertion scanned an empty set, so
  // none of these were ever observed. Six are guard over-matches to narrow
  // (`classList.contains` is a read, and `foliplus-dropdown-open` is a
  // namespaced class, not the bare `open` state); three are MeasureControl
  // fixtures that show the del icon before firing its click. Exact equality
  // keeps the teeth: fixing a site or adding a new one fails until reviewed.
  const BROWSER_LEGACY_WRITES = [
    'test/js/browser/LayerControl/dropdown_overlay_contract.js:25: bare "open" class write',
    'test/js/browser/LayerControl/dropdown_overlay_contract.js:28: bare "open" class write',
    'test/js/browser/LayerControl/dropdown_overlay_contract.js:46: bare "open" class write',
    'test/js/browser/LayerControl/mode_dropdown_outside_press.js:23: bare "open" class write',
    'test/js/browser/LayerControl/mode_dropdown_outside_press.js:26: bare "open" class write',
    'test/js/browser/LayerControl/mode_dropdown_outside_press.js:42: bare "open" class write',
    'test/js/browser/MeasureControl/delete_marker_del_icon.js:12: bare "visible" class write',
    'test/js/browser/MeasureControl/delete_marker_via_map.js:10: bare "visible" class write',
    'test/js/browser/MeasureControl/read_del_icon_offsets.js:26: bare "visible" class write',
  ];

  it("browser probes assert visible states, never write a bare token", () => {
    expect(collect(REPO, "test/js/browser", /\.js$/, false, false)).toEqual(
      BROWSER_LEGACY_WRITES,
    );
  });

  it("goes RED for every class-write spelling and ignores strings/comments", () => {
    const root = mkdtempSync(join(tmpdir(), "state-class-ast-"));
    try {
      const dir = join(root, "foliplus", "js", "control", "X");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "ui.ts"),
        [
          'const el = document.createElement("div");',
          'el.classList.add("is-on");',
          "el.className = `ready ${prefix} loading`;",
          'const proxy = { class: "visible", other: "open" };',
          'el.setAttribute("class", "open");',
          'const alias = "is-on"; el.classList.toggle(alias);',
          'el.querySelector(".foliplus-layer-more-menu.open");',
          'const url = "https://example.test/open";',
          '// el.classList.add("visible");',
        ].join("\n"),
      );
      const hits = collect(root);
      expect(hits.filter(hit => hit.includes('"is-on"'))).toHaveLength(2);
      expect(hits.filter(hit => hit.includes('"loading"'))).toHaveLength(1);
      expect(hits.filter(hit => hit.includes('"visible"'))).toHaveLength(1);
      expect(hits.filter(hit => hit.includes('"open"'))).toHaveLength(1);
      expect(hits.filter(hit => hit.includes('selector reads ".open"'))).toHaveLength(
        1,
      );
      expect(hits.some(hit => hit.includes("https"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("finds a bare class write in a browser JS snippet", () => {
    const root = mkdtempSync(join(tmpdir(), "state-class-browser-js-"));
    try {
      const dir = join(root, "test", "js", "browser", "filter");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "probe.js"), 'el.classList.add("open");\n');
      expect(collect(root, "test/js/browser", /\.js$/, false, false)).toHaveLength(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
