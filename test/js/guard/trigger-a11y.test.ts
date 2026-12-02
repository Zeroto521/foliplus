// test/js/guard/trigger-a11y — the combobox-trigger ARIA contract has one owner.
//
// A trigger that opens a listbox must spell aria-haspopup/controls/owns in one
// place. dropdown, schemePicker and listbox used to write the same four
// attributes by hand, so the popup a trigger points at could drift from the
// list it actually opens. This guard keeps those three adapters routed through
// applyTriggerA11y and forbids a bare setAttribute spelling of the identity
// attributes outside the helper. The row contract (optionRow.ts) and the label
// attributes on each control are deliberately out of scope.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (rel: string): string => readFileSync(resolve(process.cwd(), rel), "utf8");

const ADAPTERS = [
  "foliplus/js/ui/dropdown.ts",
  "foliplus/js/ui/schemePicker.ts",
  "foliplus/js/ui/listbox.ts",
];
const HELPER = "foliplus/js/ui/optionRow.ts";
const IDENTITY_ATTRS = ["aria-haspopup", "aria-controls", "aria-owns"];

const stripComments = (src: string): string =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\r\n]/g, " "))
    .replace(/\/\/[^\r\n]*/g, m => m.replace(/[^\r\n]/g, " "));

describe("trigger ARIA single owner", () => {
  it("routes every adapter through applyTriggerA11y", () => {
    for (const rel of ADAPTERS) {
      expect(read(rel), `${rel}: missing applyTriggerA11y call`).toMatch(
        /applyTriggerA11y\(/,
      );
    }
  });

  it("has no bare setAttribute of an identity attribute in any adapter", () => {
    for (const rel of ADAPTERS) {
      const code = stripComments(read(rel));
      for (const attr of IDENTITY_ATTRS) {
        expect(
          code.includes(`setAttribute("${attr}"`) ||
            code.includes(`setAttribute('${attr}'`),
          `${rel}: bare setAttribute("${attr}") — use applyTriggerA11y`,
        ).toBe(false);
      }
    }
  });

  it("keeps all three identity attributes spelled only in the helper", () => {
    const code = stripComments(read(HELPER));
    for (const attr of IDENTITY_ATTRS) {
      expect(code, `${HELPER}: missing ${attr}`).toContain(attr);
    }
  });
});
