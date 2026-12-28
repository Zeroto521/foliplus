import { readFileSync } from "fs";
import { resolve } from "path";
import { globSync } from "tinyglobby";
import { describe, expect, it } from "vitest";

// One ARIA contract has one writer. Consumers must not set their own state
// attribute: the fold-arrow CSS reads aria-expanded, so a second writer is a
// second source of truth. This guard is global so a new consumer cannot drift.
const ROOT = resolve(".");
const ALLOWED: Record<string, readonly string[]> = {
  "aria-expanded": ["foliplus/js/ui/aria.ts", "foliplus/js/ui/listbox/optionRow.ts"],
  "aria-checked": ["foliplus/js/ui/checkbox.ts"],
  "aria-selected": ["foliplus/js/ui/listbox/optionRow.ts"],
  "aria-disabled": [
    "foliplus/js/control/LayerControl/ui/overlayPanel/filterBody.ts",
    "foliplus/js/control/LayerControl/ui/overlayPanel/menu.ts",
    "foliplus/js/control/LayerControl/ui/style/originalDetail.ts",
    "foliplus/js/control/LayerControl/ui/style/panelField.ts",
    "foliplus/js/ui/panel/reset.ts",
    "foliplus/js/ui/slider/index.ts",
  ],
};
const PATTERNS: Record<string, RegExp> = {
  "aria-expanded": /setAttribute\(\s*["']aria-expanded["']|["']aria-expanded["']\s*:/,
  "aria-checked": /setAttribute\(\s*["']aria-checked["']|["']aria-checked["']\s*:/,
  "aria-selected": /setAttribute\(\s*["']aria-selected["']|["']aria-selected["']\s*:/,
  "aria-disabled": /setAttribute\(\s*["']aria-disabled["']|["']aria-disabled["']\s*:/,
};

const sources = () =>
  Object.fromEntries(
    globSync({ cwd: ROOT, patterns: ["foliplus/js/**/*.ts"] })
      .sort()
      .map(rel => [rel, readFileSync(resolve(ROOT, rel), "utf8")]),
  );

/** ALLOWED entries that no longer write their attribute (stale exemption). */
const staleOwners = (
  files: Record<string, string>,
  allowed: Record<string, readonly string[]>,
  patterns: Record<string, RegExp>,
): string[] => {
  const stale: string[] = [];
  for (const [attr, owners] of Object.entries(allowed)) {
    const pattern = patterns[attr];
    if (!pattern) {
      stale.push(`${attr}: no pattern`);
      continue;
    }
    for (const owner of owners) {
      const src = files[owner];
      if (src === undefined || !pattern.test(src)) stale.push(`${attr}: ${owner}`);
    }
  }
  return stale;
};

const violations = (files: Record<string, string>): string[] => {
  const found = [];
  for (const [rel, src] of Object.entries(files)) {
    for (const [attr, allowed] of Object.entries(ALLOWED)) {
      if (allowed.includes(rel)) continue;
      if (PATTERNS[attr].test(src)) found.push(`${rel}: bare ${attr} write`);
    }
  }
  return found;
};

describe("ARIA contract writers stay single-sourced", () => {
  it("has no bare aria-disabled/expanded/selected/checked write outside the owners", () => {
    expect(violations(sources())).toEqual([]);
  });

  it("keeps every allowlist entry live and matched to a pattern", () => {
    expect(Object.keys(ALLOWED).sort()).toEqual(Object.keys(PATTERNS).sort());
    expect(staleOwners(sources(), ALLOWED, PATTERNS)).toEqual([]);
  });

  it("goes RED on a stale owner entry", () => {
    // A renamed/removed owner must not stay a silent permanent exemption.
    const allowed = {
      ...ALLOWED,
      "aria-expanded": [...ALLOWED["aria-expanded"], "foliplus/js/ui/nowhere.ts"],
    };
    expect(staleOwners(sources(), allowed, PATTERNS)).toEqual([
      "aria-expanded: foliplus/js/ui/nowhere.ts",
    ]);
  });

  it("goes RED on a second aria-expanded writer in a consumer", () => {
    const files = sources();
    const rel = "foliplus/js/control/LayerControl/ui/style/icon.ts";
    files[rel] += '\ntrigger.setAttribute("aria-expanded", "false");\n';
    expect(violations(files)).toContain(`${rel}: bare aria-expanded write`);
  });

  it("goes RED on a dom.el aria-expanded prop in a consumer", () => {
    const files = sources();
    const rel = "foliplus/js/control/LayerControl/ui/listPanel/list.ts";
    files[rel] += '\nconst x = { "aria-expanded": "true" };\n';
    expect(violations(files)).toContain(`${rel}: bare aria-expanded write`);
  });

  it("goes RED on a second aria-selected writer in a consumer", () => {
    const files = sources();
    const rel = "foliplus/js/control/LayerControl/ui/style/icon.ts";
    files[rel] += '\nrow.setAttribute("aria-selected", "true");\n';
    expect(violations(files)).toContain(`${rel}: bare aria-selected write`);
  });

  it("goes RED on a second aria-disabled writer in a consumer", () => {
    const files = sources();
    const rel = "foliplus/js/control/LayerControl/ui/overlayPanel/openSurface.ts";
    files[rel] += '\nconst x = { "aria-disabled": "true" };\n';
    expect(violations(files)).toContain(`${rel}: bare aria-disabled write`);
  });
});
