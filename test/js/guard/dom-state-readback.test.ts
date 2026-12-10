// test/js/guard/dom-state-readback -- persisted UI intent is read from its owner,
// not from the DOM. A class on an element is a RENDERED projection: reading it
// back to decide persisted state (folded / expanded / selected) makes the
// projection a second source of truth -- it can be painted by another
// component, lag one frame, or vanish in a refactor while the state owner still
// says otherwise. Physical facts (HIDDEN = "not rendered") stay allowed with a
// reason. Scope: the domain layer is the boundary that must not read intent
// back; widget-transient reads stay inside ui/.
import { stripComments, walkProductionTs } from "./shared/source-scan.js";
import { codeOnly } from "./shared/vocabulary-scan.js";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const JS_ROOT = join(process.cwd(), "foliplus/js");
const DOMAIN = "control/LayerControl/domain/";

/** file -> the class constants it may read and why. */
const ALLOWED: Record<string, { reads: readonly string[]; reason: string }> = {
  "control/LayerControl/domain/orchestration.ts": {
    reads: ["HIDDEN"],
    reason:
      "HIDDEN is the rendered truth (on the map and painted), not a persisted intent",
  },
  "control/LayerControl/domain/visibility.ts": {
    reads: ["HIDDEN"],
    reason:
      "the container factor reads HIDDEN as the rendered face; fold state must come from the fold store",
  },
};

/** file -> the class expressions read back from the DOM in the domain.
 *  Every spelling a future author could reach for is a read: the dotted call
 *  with an identifier or a string literal, the bracket form, and className. */
const readbackSites = (sources: Map<string, string>): Map<string, string[]> => {
  const out = new Map<string, string[]>();
  for (const [file, src] of sources) {
    if (!file.startsWith(DOMAIN)) continue;
    const code = codeOnly(src);
    const raw = stripComments(src);
    const hits = [
      ...[...code.matchAll(/classList\.contains\(\s*([A-Za-z0-9_.$]+)/g)].map(
        match => match[1],
      ),
      ...[...raw.matchAll(/classList\.contains\(\s*["'`]([^"'`]+)["'`]/g)].map(
        match => match[1],
      ),
      ...[...raw.matchAll(/classList\[\s*["']contains["']\s*\]\(/g)].map(
        () => "classList[contains]",
      ),
      ...[...raw.matchAll(/className\b(?!\s*=)/g)].map(() => "className"),
      ...[...raw.matchAll(/\.dataset\.([A-Za-z0-9_]+)/g)].map(
        match => `dataset.${match[1]}`,
      ),
      ...[...raw.matchAll(/\.getAttribute\(\s*["']([^"']+)["']/g)].map(
        match => `getAttribute(${match[1]})`,
      ),
    ];
    if (hits.length > 0) out.set(file, hits);
  }
  return out;
};

const productionSources = (): Map<string, string> => {
  const out = new Map<string, string>();
  for (const file of walkProductionTs(JS_ROOT)) {
    out.set(relative(JS_ROOT, file).split("\\").join("/"), readFileSync(file, "utf8"));
  }
  return out;
};

/** Reads outside their allowlisted class set. */
const unallowedReads = (
  sites: Map<string, string[]>,
  allowed: Record<string, { reads: readonly string[]; reason: string }>,
): string[] => {
  const out: string[] = [];
  for (const [file, reads] of sites) {
    const row = allowed[file];
    for (const read of reads) {
      if (!row || !row.reads.some(name => read.endsWith(name))) {
        out.push(`${file}: reads ${read} back from the DOM`);
      }
    }
  }
  return out;
};

/** Allowlist entries that no longer hit (stale exemption). */
const staleEntries = (
  sites: Map<string, string[]>,
  allowed: Record<string, { reads: readonly string[]; reason: string }>,
): string[] =>
  Object.keys(allowed).filter(file => (sites.get(file) ?? []).length === 0);

describe("DOM state readback stays at physical facts", () => {
  const sources = productionSources();
  const sites = readbackSites(sources);

  it("scans the real domain tree", () => {
    expect(sources.size).toBeGreaterThan(300);
    expect([...sources.keys()].some(file => file.startsWith(DOMAIN))).toBe(true);
  });

  it("reads no persisted intent back from the DOM", () => {
    expect(unallowedReads(sites, ALLOWED)).toEqual([]);
  });

  it("keeps no stale allowlist entry", () => {
    expect(staleEntries(sites, ALLOWED)).toEqual([]);
    for (const row of Object.values(ALLOWED)) {
      expect(row.reason.length).toBeGreaterThan(20);
    }
  });

  it("turns RED on every other readback spelling", () => {
    const file = "control/LayerControl/domain/fake.ts";
    for (const source of [
      'const folded = el.classList.contains("folded");',
      'const folded = el.classList["contains"](FOLDED);',
      "const folded = el.className.includes('folded');",
      "const folded = el.dataset.folded;",
      'const folded = el.getAttribute("class");',
    ]) {
      const injected = new Map(sources);
      injected.set(file, source);
      expect(unallowedReads(readbackSites(injected), ALLOWED).length).toBeGreaterThan(
        0,
      );
    }
  });

  it("turns RED on a fold-state readback", () => {
    const injected = new Map(sources);
    const file = "control/LayerControl/domain/fake.ts";
    injected.set(file, "const folded = el.classList.contains(CONST.CLASSES.FOLDED);");
    expect(unallowedReads(readbackSites(injected), ALLOWED)).toEqual([
      `${file}: reads CONST.CLASSES.FOLDED back from the DOM`,
    ]);
  });
});
