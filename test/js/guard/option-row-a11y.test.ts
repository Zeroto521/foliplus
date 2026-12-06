// test/js/guard/option-row-a11y — option ARIA paint has one owner.
//
// listCursor used to paint role/tabindex/aria-selected directly while the
// option-row builder painted the same contract from ui/optionRow.ts. A row
// could therefore end up with two owners disagreeing on selection. This guard
// keeps every option-row consumer routed through the shared helpers and
// fails if a bare write reappears in a consumer.
import { repoPath } from "#test/path.js";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string): string => readFileSync(repoPath(rel), "utf8");

const CONSUMERS = [
  "foliplus/js/core/interaction/listCursor.ts",
  "foliplus/js/ui/listbox.ts",
  "foliplus/js/control/SearchControl/logic/panel.ts",
];
const HELPER = "foliplus/js/ui/optionRow.ts";

const stripComments = (src: string): string =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\r\n]/g, " "))
    .replace(/\/\/[^\r\n]*/g, m => m.replace(/[^\r\n]/g, " "));

const rawWrites = (code: string): string[] => {
  const hits: string[] = [];
  for (const attr of ["aria-selected", "role", "tabindex"]) {
    // Match across line breaks: a write split as setAttribute(\n  "role", ...
    // is still a bare write. The old single-line substring check let exactly
    // that shape through in listbox.ts.
    const attributeWrite = new RegExp(`setAttribute\\(\\s*["']${attr}["']`);
    if (
      attributeWrite.test(code) ||
      (attr === "tabindex" && /\.tabIndex\s*=/.test(code))
    ) {
      hits.push(attr);
    }
  }
  return hits;
};

describe("option-row ARIA paint has one owner", () => {
  it("routes every consumer through the shared helper", () => {
    for (const rel of CONSUMERS) {
      expect(read(rel), `${rel}: missing shared option helper call`).toMatch(
        /applyOptionRowA11y\(|paintOptionRowContract\(|paintOptionRowSelected\(/,
      );
    }
  });

  it("has no bare option-contract write in any consumer", () => {
    for (const rel of CONSUMERS) {
      // Only the listbox ROOT role write is exempt; it is not an option-row
      // contract. Narrow the exemption to that exact statement so a second
      // role write in the option loop still fails this guard.
      const code = stripComments(read(rel)).replace(
        /this\.root\.setAttribute\("role", this\.listRole\);/g,
        "",
      );
      const hits = rawWrites(code);
      expect(
        hits,
        `${rel}: bare ${hits.join(", ")} — use ui/optionRow helpers`,
      ).toEqual([]);
    }
  });

  it("spells every option-contract attribute at the single helper", () => {
    const code = stripComments(read(HELPER));
    expect(rawWrites(code)).toEqual(["aria-selected", "role", "tabindex"]);
  });

  it("detects a reintroduced dual write", () => {
    // Death control: a consumer that repaints aria-selected by hand must be
    // caught even when the rest of its source still routes through the helper.
    const code = `${stripComments(read(CONSUMERS[1]))}\nrow.setAttribute(\n  "aria-selected",\n  "true",\n);\n`;
    expect(rawWrites(code)).toContain("aria-selected");
  });
});
