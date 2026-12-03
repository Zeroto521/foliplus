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

/** Strip comments before scanning: design notes may quote a retired selector. */
const stripComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, "");

const violations = (rawCss: string): string[] => {
  const css = stripComments(rawCss);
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
  for (const line of css.split("\n")) {
    const barePaint =
      /:hover/.test(line) &&
      /\.foliplus-row:hover|background|box-shadow|border-left-color|opacity|display|cursor|transform/.test(
        line,
      );
    const secondWake =
      /data-foliplus-rail-interaction|foliplus-is-focused-row/.test(line) &&
      /:has\(\s*\.foliplus-row-panel/.test(line);
    if (barePaint || secondWake) {
      found.push(`second rail paint path: ${line.trim()}`);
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

  it("goes RED on an unregistered data attribute", () => {
    const drifted = `${css}\n.foliplus-row[data-foliplus-rail-ghost] { display: none; }\n`;
    expect(violations(drifted)).toContain(
      "unknown rail attribute data-foliplus-rail-ghost",
    );
  });
});
