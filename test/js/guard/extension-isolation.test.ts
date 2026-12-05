// test/js/guard/extension-isolation — plugin state stays in one doc namespace.
// A third party may own a reverse-domain slot and an opaque JSON value, but
// it may not add a top-level doc field, bypass the 64KB limit, or write the
// map from a second production module. Every repair and write stays in the
// single extension helper + the one dispatch funnel.
import { walkProductionTs } from "./shared/source-scan.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(".");
const EXT = "foliplus/js/core/layer/extension.ts";
const VALIDATION = "foliplus/js/core/layer/command/extension.ts";
const DOC = "foliplus/js/core/layer/model/doc.ts";
const ALLOWED_DOC_KEYS = new Set(["nodes", "filters", "extensions"]);
const RAW_WRITE = /\.extensions\s*(?:\[[^\]]+\])?\s*=/;

const realFiles = (): Map<string, string> => {
  const prefix = `${ROOT.replaceAll("\\", "/")}/`;
  return new Map(
    walkProductionTs(resolve(ROOT, "foliplus/js")).map(file => [
      file.replaceAll("\\", "/").replace(prefix, ""),
      readFileSync(file, "utf8"),
    ]),
  );
};

/** Pure over an injected file map so the RED cases below are teeth, not prose. */
const problemsFor = (files: Map<string, string>): string[] => {
  const out: string[] = [];
  const doc = files.get(DOC) ?? "";
  const start = doc.indexOf("interface OrderDoc");
  const body = start < 0 ? "" : doc.slice(start, doc.indexOf("}", start));
  const keys = [...body.matchAll(/^\s{2}(\w+)\??:/gm)].map(match => match[1]);
  if (!keys.includes("nodes") || !keys.includes("extensions")) {
    out.push(`${DOC}: OrderDoc must declare nodes and extensions`);
  }
  for (const key of keys) {
    if (!ALLOWED_DOC_KEYS.has(key)) {
      out.push(`${DOC}: unexpected top-level doc key ${key}`);
    }
  }
  const helper = files.get(EXT) ?? "";
  if (!/const EXTENSION_MAX_BYTES\s*=\s*64\s*\*\s*1024/.test(helper)) {
    out.push(`${EXT}: 64KB limit must live here once`);
  }
  if (!/const EXTENSION_ID_PATTERN\s*=\s*\/\^\[a-z0-9\]/.test(helper)) {
    out.push(`${EXT}: reverse-domain id pattern must live here once`);
  }
  if (!doc.includes("sanitizeExtensionMap(")) {
    out.push(`${DOC}: load must repair extensions entry by entry`);
  }
  if (!(files.get(VALIDATION) ?? "").includes("EXTENSION_MAX_BYTES")) {
    out.push(`${VALIDATION}: validation must share the one size constant`);
  }
  const writeOwners = new Set([EXT, DOC]);
  for (const [file, src] of files) {
    if (!writeOwners.has(file) && RAW_WRITE.test(src)) {
      out.push(`${file}: raw doc.extensions write outside the extension owner`);
    }
    if (file !== EXT && /const EXTENSION_MAX_BYTES\s*=/.test(src)) {
      out.push(`${file}: second 64KB constant`);
    }
  }
  return out;
};

describe("extension isolation", () => {
  const files = realFiles();

  it("scans a non-vacuous production tree", () => {
    expect(files.size).toBeGreaterThan(200);
    expect(files.has(EXT)).toBe(true);
    expect(files.has(DOC)).toBe(true);
  });

  it("keeps one namespace, one limit and one repair path", () => {
    expect(problemsFor(files)).toEqual([]);
  });

  it("RED: a top-level doc field is rejected", () => {
    const injected = new Map(files);
    injected.set(
      DOC,
      (files.get(DOC) ?? "").replace(
        "interface OrderDoc {",
        "interface OrderDoc {\n  timelineMoment?: number;",
      ),
    );
    expect(problemsFor(injected).join("\n")).toContain(
      "unexpected top-level doc key timelineMoment",
    );
  });

  it("RED: a second size limit is rejected", () => {
    const injected = new Map(files);
    injected.set("foliplus/js/core/layer/rogue.ts", "const EXTENSION_MAX_BYTES = 128;");
    expect(problemsFor(injected).join("\n")).toContain("second 64KB constant");
  });

  it("RED: a raw extensions write outside the owner is rejected", () => {
    const injected = new Map(files);
    injected.set("foliplus/js/core/layer/rogue.ts", "doc.extensions = {};");
    expect(problemsFor(injected).join("\n")).toContain("raw doc.extensions write");
  });
});
