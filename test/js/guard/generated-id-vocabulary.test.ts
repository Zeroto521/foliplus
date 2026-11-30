// test/js/guard/generated-id-vocabulary — generated DOM id prefixes stay pinned to their owners.
// A prefix spelled as a literal inside nextListId can drift from the class name
// the stylesheet and browser probes use; this guard pins both spellings.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const SITES = [
  {
    rel: "foliplus/js/ui/dropdown.ts",
    prefix: "foliplus-dropdown-list",
    owner: "foliplus/js/ui/dropdownClassName.ts",
    ownerValue: 'LIST: "foliplus-dropdown-list"',
  },
  {
    rel: "foliplus/js/ui/listbox.ts",
    prefix: "foliplus-listbox",
    owner: null,
    ownerValue: null,
  },
] as const;

const prefixOf = (src: string): string | null =>
  /const\s+nextListId[^`]*`([^`]+)-\$\{/.exec(src)?.[1] ?? null;

const findings = (sources: Record<string, string>): string[] => {
  const out: string[] = [];
  for (const site of SITES) {
    const src = sources[site.rel] ?? readFileSync(resolve(ROOT, site.rel), "utf8");
    const prefix = prefixOf(src);
    if (prefix !== site.prefix) {
      out.push(
        `${site.rel}: generated id prefix is ${prefix}, expected ${site.prefix}`,
      );
    }
    if (site.ownerValue !== null) {
      const owner =
        sources[site.owner] ?? readFileSync(resolve(ROOT, site.owner), "utf8");
      if (!owner.includes(site.ownerValue)) {
        out.push(`${site.owner}: lost owner value ${site.ownerValue}`);
      }
    }
  }
  return out;
};

describe("generated id vocabulary", () => {
  it("keeps generated prefixes and their owner constants in step", () => {
    expect(findings({})).toEqual([]);
  });

  it("teeth: a renamed prefix is reported", () => {
    const sources: Record<string, string> = {};
    for (const site of SITES) {
      sources[site.rel] = readFileSync(resolve(ROOT, site.rel), "utf8");
      if (site.owner) {
        sources[site.owner] = readFileSync(resolve(ROOT, site.owner), "utf8");
      }
    }
    sources[SITES[0].rel] = sources[SITES[0].rel].replace(
      SITES[0].prefix,
      "foliplus-drifted-list",
    );
    expect(findings(sources).length).toBeGreaterThan(0);
  });
});
