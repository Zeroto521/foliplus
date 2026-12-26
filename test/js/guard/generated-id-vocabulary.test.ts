// test/js/guard/generated-id-vocabulary — generated DOM id prefixes derive from their owner vocabulary.
// A prefix spelled as a literal inside nextListId can drift from the class name
// the stylesheet and browser probes use; this guard pins both the derivation
// expression and the owner constant, so neither half can move alone.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();

type Site = {
  /** Module that mints the id. */
  rel: string;
  /** Owner expression the id prefix must derive from. */
  expr: string;
  /** Owner module (may be the minting module when it declares the constant). */
  owner: string;
  /** Exact owner declaration the guard pins. */
  ownerValue: string;
};

const SITES: readonly Site[] = [
  {
    rel: "foliplus/js/ui/listbox/dropdown.ts",
    expr: "DROPDOWN_CLASS.LIST",
    owner: "foliplus/js/ui/className/dropdownClassName.ts",
    ownerValue: 'LIST: "foliplus-dropdown-list"',
  },
  {
    rel: "foliplus/js/ui/listbox/listbox.ts",
    expr: "LISTBOX_ID_PREFIX",
    owner: "foliplus/js/ui/listbox/listbox.ts",
    ownerValue: 'LISTBOX_ID_PREFIX = "foliplus-listbox"',
  },
];

/** The template body of `nextListId` (backtick = \u0060 so this file itself
 *  needs no template literal). */
const derivedIdOf = (src: string): string | null =>
  new RegExp("const\\s+nextListId[^\\u0060]*\\u0060([^\\u0060]*)\\u0060").exec(
    src,
  )?.[1] ?? null;

const findings = (sources: Record<string, string>): string[] => {
  const out: string[] = [];
  for (const site of SITES) {
    const src = sources[site.rel] ?? readFileSync(resolve(ROOT, site.rel), "utf8");
    const derived = derivedIdOf(src);
    if (derived === null) {
      out.push(`${site.rel}: nextListId no longer mints an id`);
    } else if (!derived.includes(site.expr)) {
      out.push(`${site.rel}: id prefix does not derive from ${site.expr}`);
    }
    const owner =
      sources[site.owner] ?? readFileSync(resolve(ROOT, site.owner), "utf8");
    if (!owner.includes(site.ownerValue)) {
      out.push(`${site.owner}: lost owner value ${site.ownerValue}`);
    }
  }
  return out;
};

const sourcesFor = (): Record<string, string> => {
  const sources: Record<string, string> = {};
  for (const site of SITES) {
    sources[site.rel] = readFileSync(resolve(ROOT, site.rel), "utf8");
    sources[site.owner] = readFileSync(resolve(ROOT, site.owner), "utf8");
  }
  return sources;
};

describe("generated id vocabulary", () => {
  it("keeps generated prefixes and their owner constants in step", () => {
    expect(findings({})).toEqual([]);
  });

  it("teeth: a literal instead of the owner expression is reported", () => {
    const sources = sourcesFor();
    sources[SITES[0].rel] = sources[SITES[0].rel].replace(
      "DROPDOWN_CLASS.LIST",
      '"foliplus-dropdown-list"',
    );
    expect(findings(sources).length).toBeGreaterThan(0);
  });

  it("teeth: a renamed owner constant is reported", () => {
    const sources = sourcesFor();
    sources[SITES[1].owner] = sources[SITES[1].owner].replace(
      'LISTBOX_ID_PREFIX = "foliplus-listbox"',
      'LISTBOX_ID_PREFIX = "foliplus-drifted"',
    );
    expect(findings(sources).length).toBeGreaterThan(0);
  });
});
