// test/js/guard/data-attribute-contract — data-* contract attributes have one owner.
//
// A data attribute that crosses a module boundary (a row identity, an action, a
// paint dimension, an export marker) is a protocol value: the name must live in
// one constant and every writer/reader must interpolate it. A bare quoted
// occurrence in production code means a second, invisible owner — if the
// contract changes, that site quietly keeps the old spelling. Comments and
// documentation strings are not executable and are stripped before the scan.
import { stripComments, walkFiles } from "./shared/source-scan.js";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const JS_ROOT = join(process.cwd(), "foliplus/js");

/** Contract attribute name -> the only file(s) allowed to spell it. Extend this
 *  map as new cross-module attributes are const-ified; a new bare site fails
 *  until it is added here and the owner is updated. */
const CONTRACT: Record<string, string[]> = {
  "data-role": ["control/LayerControl/const.ts"],
  "data-layer-type": ["control/LayerControl/const.ts"],
  "data-action": ["control/LayerControl/const.ts"],
  "data-style-dim": ["control/LayerControl/ui/style/paintDimension.ts"],
  "data-foliplus-export": ["core/exportContract.ts"],
};

/** Whether `text` spells `attr` as a whole attribute token. Attribute names
 *  continue with letters, digits, `_` and `-`, so `data-role-name` is a
 *  different attribute from `data-role` - a substring test conflates them. */
const mentionsAttribute = (text: string, attr: string): boolean =>
  new RegExp(
    `(?<![\\w-])${attr.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`,
  ).test(text);

/** Bare contract-attribute spellings outside their owner, keyed by file:line. */
const bareAttributeSites = (
  sources: { rel: string; src: string }[],
  contract: Record<string, string[]>,
): string[] => {
  const found: string[] = [];
  for (const { rel, src } of sources) {
    stripComments(src)
      .split("\n")
      .forEach((line, i) => {
        for (const attr of Object.keys(contract)) {
          if (contract[attr].includes(rel)) continue;
          if (mentionsAttribute(line, attr)) {
            found.push(`${rel}:${i + 1}: bare "${attr}"`);
          }
        }
      });
  }
  return found;
};

/** CONTRACT entries whose owner no longer spells the attribute (stale). */
const staleContractEntries = (
  sources: { rel: string; src: string }[],
  contract: Record<string, string[]>,
): string[] => {
  const stale: string[] = [];
  for (const [attr, owners] of Object.entries(contract)) {
    for (const owner of owners) {
      const source = sources.find(s => s.rel === owner);
      // Comments are not executable: a renamed constant whose old name survives
      // only in a comment is stale, not live (same strip the bare-site scan uses).
      if (!source || !mentionsAttribute(stripComments(source.src), attr)) {
        stale.push(`${attr}: ${owner}`);
      }
    }
  }
  return stale;
};

describe("data-attribute contract", () => {
  const sources = [...walkFiles(JS_ROOT, { extensions: [".ts"] })].map(file => ({
    rel: relative(JS_ROOT, file).replace(/\\/g, "/"),
    src: readFileSync(file, "utf8"),
  }));

  it("scans the production tree", () => {
    expect(sources.length).toBeGreaterThan(100);
    for (const owners of Object.values(CONTRACT)) {
      for (const owner of owners) {
        expect(sources.some(s => s.rel === owner)).toBe(true);
      }
    }
  });

  it("every contract attribute name has exactly one spelling owner", () => {
    expect(bareAttributeSites(sources, CONTRACT)).toEqual([]);
  });

  it("keeps every contract entry live", () => {
    expect(staleContractEntries(sources, CONTRACT)).toEqual([]);
  });

  it("goes RED on a stale contract entry", () => {
    // An attribute the owner no longer spells must not stay a silent exemption.
    const contract = {
      ...CONTRACT,
      "data-nowhere": ["control/LayerControl/const.ts"],
    };
    expect(staleContractEntries(sources, contract)).toEqual([
      "data-nowhere: control/LayerControl/const.ts",
    ]);
  });

  it("does not count a comment as a live spelling", () => {
    // A renamed owner constant can leave the old attribute name only in a
    // comment: that is a stale entry, not a live owner.
    expect(
      staleContractEntries(
        [
          {
            rel: "control/LayerControl/const.ts",
            src: '// const DATA_PROBE = "data-probe"; moved away\nconst OTHER = 1;',
          },
        ],
        { "data-probe": ["control/LayerControl/const.ts"] },
      ),
    ).toEqual(["data-probe: control/LayerControl/const.ts"]);
    // A real spelling (a string literal in code) still keeps the entry live.
    expect(
      staleContractEntries(
        [
          {
            rel: "control/LayerControl/const.ts",
            src: 'const DATA = { PROBE: "data-probe" };',
          },
        ],
        { "data-probe": ["control/LayerControl/const.ts"] },
      ),
    ).toEqual([]);
  });

  it("does not read a longer attribute name as a shorter one", () => {
    // `data-role-name` contains `data-role`: a substring check would both
    // report the longer name as a bare short site and keep the short entry
    // live after its owner stopped spelling it.
    const longer = [
      {
        rel: "control/LayerControl/ui/listPanel/cursor.ts",
        src: 'el.getAttribute("data-role-name");',
      },
      {
        rel: "control/LayerControl/ui/style/fill.ts",
        src: 'el.getAttribute("data-style-dim-x");',
      },
    ];
    expect(bareAttributeSites(longer, CONTRACT)).toEqual([]);
    expect(
      staleContractEntries(
        [
          {
            rel: "control/LayerControl/const.ts",
            src: 'const ROLE_NAME = "data-role-name"; const DIM_X = "data-style-dim-x";',
          },
        ],
        {
          "data-role": ["control/LayerControl/const.ts"],
          "data-style-dim": ["control/LayerControl/const.ts"],
        },
      ),
    ).toEqual([
      "data-role: control/LayerControl/const.ts",
      "data-style-dim: control/LayerControl/const.ts",
    ]);
  });

  it("PaintDimension.key is the closed dimension vocabulary, not string", () => {
    const owner = sources.find(
      s => s.rel === "control/LayerControl/ui/style/paintDimension.ts",
    );
    expect(owner).toBeDefined();
    expect(owner?.src).toContain(
      "type PaintDimensionKey = (typeof DIM)[keyof typeof DIM]",
    );
    expect(owner?.src).not.toMatch(/key:\s*string\s*;/);
  });
  it("teeth: a new bare attribute outside the owner is reported", () => {
    const injected = [
      {
        rel: "control/LayerControl/const.ts",
        src: 'const DATA = { ROLE: "data-role" };',
      },
      {
        rel: "control/LayerControl/ui/listPanel/cursor.ts",
        src: 'el.getAttribute("data-role");',
      },
    ];
    expect(bareAttributeSites(injected, CONTRACT)).toEqual([
      'control/LayerControl/ui/listPanel/cursor.ts:1: bare "data-role"',
    ]);
    expect(
      bareAttributeSites(
        [
          injected[0],
          { rel: injected[1].rel, src: "el.getAttribute(CONST.DATA.ROLE);" },
        ],
        CONTRACT,
      ),
    ).toEqual([]);
  });
});
