// test/js/guard/author-name-single-write — the captured author name has one writer.
//
// LayerInfo.name is the mutable display name; authorName is the immutable
// declaration identity captured at the registry creation edge. If a rename
// projection, a re-registration path or a tombstone restore writes it a second
// time, the author name silently becomes the current name and semantic queries
// can no longer map a consumer's declaration back to its layer. This guard
// fails on any second write site in production code.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = process.cwd();
const JS_ROOT = resolve(REPO_ROOT, "foliplus", "js");

const OWNER_FILE = "foliplus/js/core/layer/runtime/layerInfoRegistry.ts";
const DECL_FILE = "foliplus/js/core/layer/model/layer.ts";

const walk = (dir: string): string[] => {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) out.push(...walk(p));
    else if (name.endsWith(".ts")) out.push(p);
  }
  return out;
};

// Strip comments: a doc comment that merely mentions authorName cannot hide a
// real write, and a comment about the field is not itself a write.
const codeOnly = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\r\n]*/g, "");

const isWriteLine = (line: string): boolean =>
  /\.authorName\s*=/.test(line) || /^\s*authorName\s*:/.test(line);

/** Write sites in one source, excluding the one creation-edge method and the
 *  type declaration that names the field. */
const writeSites = (rel: string, src: string): string[] => {
  const lines = codeOnly(src).split(/\r?\n/);
  const start = lines.findIndex(l => /^\s*createLayerInfo\s*\(/.test(l));
  const end =
    start < 0 ? -1 : lines.findIndex((l, i) => i > start && /^\s{2}\}\s*$/.test(l));
  const inOwner = (i: number) =>
    rel === OWNER_FILE && start >= 0 && i > start && i < end;
  const hits: string[] = [];
  lines.forEach((line, i) => {
    if (!isWriteLine(line)) return;
    const isDecl = rel === DECL_FILE && /^\s*authorName\s*:\s*string\s*;/.test(line);
    if (inOwner(i) || isDecl) return;
    hits.push(`${rel}:${i + 1}: ${line.trim()}`);
  });
  return hits;
};

describe("authorName has one write point", () => {
  it("only createLayerInfo may write the captured author name", () => {
    const hits: string[] = [];
    for (const file of walk(JS_ROOT)) {
      const rel = relative(REPO_ROOT, file).replace(/\\/g, "/");
      hits.push(...writeSites(rel, readFileSync(file, "utf8")));
    }
    expect(hits).toEqual([]);
  });

  it("counter-proof: a second write outside the owner is rejected", () => {
    const hits = writeSites(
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
