// test/js/guard/content-kind-vocabulary — the surface-content kind vocabulary has one name.
//
// Tree guard, not a script module: registered under GUARD_TREE_SUBJECTS.
// The layers/canvas/color/custom facts live in CONTENT_KIND
// (core/layer/const.ts); every SurfaceContent / SurfaceContentOpts tag derives
// from that table (`typeof CONTENT_KIND.X`), so a bare literal tag could
// silently drift from the runtime words the factory branches on. The table is
// the single source; the union tags and the runtime values must name the same
// set, and the union must not spell a kind by hand.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { CONTENT_KIND } from "#core/layer/const.js";

const ROOT = process.cwd();
const VOCAB = "foliplus/js/core/layer/const.ts";
const FACTORY = "foliplus/js/core/layer/runtime/layerFactory.ts";

/** Read a source file normalized to LF, so the regexes below do not have to
 *  spell both line-ending shapes (the tree is checked out with CRLF on this
 *  host). */
const readLf = (rel: string): string =>
  readFileSync(resolve(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

/** The runtime words CONTENT_KIND actually holds, in table order. */
const runtimeValues = (): string[] => Object.values(CONTENT_KIND);

/** The kind discriminators a union names, in source order. Returns the
 *  CONTENT_KIND member names (LAYERS/CANVAS/...), not the words, so a bare
 *  literal tag (or a tag that spells a non-table word) falls out of the set. */
const unionKindMembers = (src: string, unionName: string): string[] => {
  const union = src.match(`type ${unionName} =([\\s\\S]*?);\\n\\n`)?.[1] ?? "";
  return [...union.matchAll(/kind: typeof CONTENT_KIND\.(\w+)/g)].map(m => m[1]);
};

/** The words a union's kind discriminators resolve to, through the one table. */
const unionValues = (src: string, unionName: string): string[] =>
  unionKindMembers(src, unionName).map(
    name => CONTENT_KIND[name as keyof typeof CONTENT_KIND],
  );

const EXPECTED = ["layers", "canvas", "color", "custom"];

describe("content kind vocabulary", () => {
  it("declares exactly layers/canvas/color/custom in CONTENT_KIND", () => {
    const src = readLf(VOCAB);
    const block = src.match(/const CONTENT_KIND = \{([\s\S]*?)\} as const;/)?.[1] ?? "";
    const values = [...block.matchAll(/"([a-z]+)"/g)].map(m => m[1]);
    expect(values).toEqual(EXPECTED);
  });

  it("derives every kind tag in SurfaceContent and SurfaceContentOpts from the one table", () => {
    const src = readLf(FACTORY);
    for (const unionName of ["SurfaceContent", "SurfaceContentOpts"]) {
      const members = unionKindMembers(src, unionName);
      expect(members.sort()).toEqual(Object.keys(CONTENT_KIND).sort());
    }
  });

  it("SurfaceContent['kind'] and the runtime table name the same word set", () => {
    const src = readLf(FACTORY);
    expect(unionValues(src, "SurfaceContent").sort()).toEqual(
      runtimeValues().sort(),
    );
  });

  it("turns RED when a union tag is a bare literal instead of the table", () => {
    const src = readLf(FACTORY);
    const injected = src.replace(
      "kind: typeof CONTENT_KIND.LAYERS;\n      mainLayer: L.LayerGroup;",
      'kind: "layers";\n      mainLayer: L.LayerGroup;',
    );
    expect(injected).not.toBe(src);
    expect(unionKindMembers(injected, "SurfaceContent").sort()).not.toEqual(
      Object.keys(CONTENT_KIND).sort(),
    );
  });

  it("turns RED when a table value drifts from the expected words", () => {
    const src = readLf(VOCAB);
    const injected = src.replace('LAYERS: "layers"', 'LAYERS: "raster"');
    expect(injected).not.toBe(src);
    const block =
      injected.match(/const CONTENT_KIND = \{([\s\S]*?)\} as const;/)?.[1] ?? "";
    const values = [...block.matchAll(/"([a-z]+)"/g)].map(m => m[1]);
    expect(values).not.toEqual(EXPECTED);
  });
});
