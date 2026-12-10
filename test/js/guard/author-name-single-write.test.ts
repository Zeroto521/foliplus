// test/js/guard/author-name-single-write — the captured author name has one writer.
//
// LayerInfo.name is the mutable display name; authorName is the immutable
// declaration identity captured at the registry creation edge. If a rename
// projection, a re-registration path or a tombstone restore writes it a second
// time, the author name silently becomes the current name and semantic queries
// can no longer map a consumer's declaration back to its layer. This guard
// fails on any second write site in production code.
import { authorNameWriteSites } from "./shared/authorNameScan.js";
import { nonVacuous } from "./shared/guardHygiene.js";
import { walkFiles } from "./shared/source-scan.js";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = process.cwd();
const JS_ROOT = resolve(REPO_ROOT, "foliplus", "js");

describe("authorName has one write point", () => {
  it("only createLayerInfo may write the captured author name", () => {
    const files = nonVacuous(
      [...walkFiles(JS_ROOT, { extensions: [".ts"] })],
      "author-name scan files",
    );
    const hits: string[] = [];
    for (const file of files) {
      const rel = relative(REPO_ROOT, file).replace(/\\/g, "/");
      hits.push(...authorNameWriteSites(rel, readFileSync(file, "utf8")));
    }
    expect(hits).toEqual([]);
  });

  it("counter-proof: a second write outside the owner is rejected", () => {
    const hits = authorNameWriteSites(
      "foliplus/js/control/LayerControl/ui/context.ts",
      [
        "const applyNameProjection = () => {",
        "  layerInfo.authorName = name;",
        "};",
      ].join("\n"),
    );
    expect(hits).toHaveLength(1);
    expect(hits[0]).toContain("layerInfo.authorName = name");
  });
});
