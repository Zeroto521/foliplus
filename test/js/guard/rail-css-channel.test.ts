// test/js/guard/rail-css-channel — rail painting reads reducer attributes only, never a second CSS state path.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const VOCAB = resolve(
  ROOT,
  "foliplus/js/control/LayerControl/ui/listPanel/railVocabulary.ts",
);
const CSS = resolve(ROOT, "foliplus/css/control/LayerControl/row.css");

/** Read a `const NAME = { KEY: "value" } as const;` block as its value set. */
const blockValues = (src: string, name: string): string[] => {
  const block = src.match(new RegExp(`const ${name} = \\{([\\s\\S]*?)\\} as const;`));
  expect(block, `railVocabulary.ts has no ${name} table`).not.toBeNull();
  return [...(block?.[1] ?? "").matchAll(/:\s*"([^"]+)"/g)].map(m => m[1]);
};

const vocabulary = () => {
  const src = readFileSync(VOCAB, "utf8");
  return {
    attributes: new Set(blockValues(src, "RAIL_ATTRIBUTE")),
    allowedValues: new Set([
      ...blockValues(src, "RAIL_INTERACTION"),
      ...blockValues(src, "RAIL_FOLD"),
      ...blockValues(src, "RAIL_OCCUPANT"),
      ...blockValues(src, "RAIL_DROP_STATE"),
      ...blockValues(src, "RAIL_PUSH"),
      "true", // boolean rail flags (raised/foldable/draggable)
    ]),
  };
};

/** Strip CSS comments before scanning: design notes may quote a retired
 *  selector. CSS has no line comments, so the shared JS/TS stripper (which
 *  blanks `//`) would corrupt unquoted `url(http://...)` - this stays CSS-only
 *  on purpose. */
const stripCssComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, "");

/** Pair each selector with its own declaration block, including nested rules.
 *  A line-based scan misses a multi-line selector whose paint sits on the next
 *  line — exactly the second-path drift this guard exists to stop. */
const ruleBlocks = (rawCss: string): { selector: string; body: string }[] => {
  const css = stripCssComments(rawCss);
  const blocks: { selector: string; body: string }[] = [];
  let depth = 0;
  let selectorStart = 0;
  let openAt = -1;
  for (let i = 0; i < css.length; i += 1) {
    if (css[i] === "{") {
      if (depth === 0) openAt = i;
      depth += 1;
    } else if (css[i] === "}") {
      depth -= 1;
      if (depth === 0 && openAt >= 0) {
        const selector = css.slice(selectorStart, openAt).trim();
        const body = css.slice(openAt + 1, i);
        blocks.push({ selector, body });
        blocks.push(...ruleBlocks(body));
        selectorStart = i + 1;
        openAt = -1;
      }
    }
  }
  return blocks;
};

const violations = (rawCss: string): string[] => {
  const css = stripCssComments(rawCss);
  const { attributes, allowedValues } = vocabulary();
  const found: string[] = [];
  for (const m of css.matchAll(/data-foliplus-[a-z-]+(?:="([^"]*)")?/g)) {
    const token = m[0].split("=")[0];
    if (!attributes.has(token)) found.push(`unknown rail attribute ${token}`);
    const value = m[1];
    if (value !== undefined && !allowedValues.has(value)) {
      found.push(`unregistered value ${token}="${value}"`);
    }
  }
  // A rail recipe may name only the reducer attribute or the one sanctioned JS
  // class. A bare :hover or :has(.foliplus-row-panel) would be a second wake path.
  for (const { selector, body } of ruleBlocks(css)) {
    const directBody = body.replace(/\{[^{}]*\}/g, "");
    const barePaint =
      /:hover/.test(selector) &&
      /\.foliplus-(?:row|layer-item)/.test(selector) &&
      /background|box-shadow|border-left-color|opacity|display|cursor|transform/.test(
        directBody,
      );
    const secondWake =
      /data-foliplus-rail-interaction|foliplus-is-focused-row/.test(selector) &&
      /:has\(\s*\.foliplus-row-panel/.test(selector);
    if (barePaint || secondWake) {
      found.push(`second rail paint path: ${selector.replace(/\s+/g, " ").trim()}`);
    }
  }
  return found;
};

describe("rail CSS channel", () => {
  const css = readFileSync(CSS, "utf8");

  it("uses only vocabulary attributes and values", () => {
    expect(violations(css)).toEqual([]);
  });

  it("goes RED on a misspelled interaction value", () => {
    const drifted = css.replace(
      'data-foliplus-rail-interaction="hover"',
      'data-foliplus-rail-interaction="hoverd"',
    );
    expect(drifted).not.toBe(css);
    expect(violations(drifted)).toContain(
      'unregistered value data-foliplus-rail-interaction="hoverd"',
    );
  });

  it("goes RED when a bare :hover wakes the rail recipe again", () => {
    const drifted = `${css}\n.foliplus-row:hover { background: red; }\n`;
    expect(violations(drifted).some(v => v.startsWith("second rail paint path"))).toBe(
      true,
    );
  });

  it("goes RED when a multi-line hover selector wakes the rail recipe", () => {
    const drifted = `${css}\n.foliplus-layer-item:hover,\n.foliplus-layer-item[data-foliplus-rail-interaction="rest"] {\n  background: red;\n}\n`;
    expect(violations(drifted).some(v => v.startsWith("second rail paint path"))).toBe(
      true,
    );
  });

  it("goes RED on an unregistered data attribute", () => {
    const drifted = `${css}\n.foliplus-row[data-foliplus-rail-ghost] { display: none; }\n`;
    expect(violations(drifted)).toContain(
      "unknown rail attribute data-foliplus-rail-ghost",
    );
  });
});
