import { asInvalidInput } from "#test/fixture.js";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";
import { afterEach, describe, expect, it } from "vitest";
import { gzipSync } from "zlib";
import { repoRoot } from "#script/build/build-path.mjs";
import {
  BUNDLER,
  BUNDLE_NAME_RE,
  PAYLOAD_VERSION,
  buildCodecovPayload,
  chunkIdFromOutput,
  gzipSizeOfFile,
  normalizeModulePath,
  payloadToJson,
  readEsbuildVersion,
  versionFromRangeOrNull,
} from "#script/build/codecov-bundle-report.mjs";

const REPO = repoRoot(import.meta.url);

// ── Fixture metafile (esbuild metafile shape; mergeMetafiles output) ──
// Two artifacts sharing one module so chunkUniqueIds merge is exercised.
// `imports` on inputs must be ignored (schema has no edges).
const makeMetafile = () => ({
  inputs: {
    "foliplus/js/SearchControl/index.ts": {
      bytes: 800,
      imports: [
        { path: "foliplus/js/SearchControl/logic.ts", kind: "import-statement" },
      ],
    },
    "foliplus/js/SearchControl/logic.ts": {
      bytes: 1200,
      imports: [{ path: "foliplus/js/platform/cache.ts", kind: "import-statement" }],
    },
    "foliplus/js/platform/cache.ts": {
      bytes: 400,
      imports: [],
    },
  },
  outputs: {
    "foliplus/dist/foliplus-SearchControl.min.js": {
      bytes: 2100,
      entryPoint: "foliplus/js/SearchControl/index.ts",
      inputs: {
        "foliplus/js/SearchControl/index.ts": { bytesInOutput: 500 },
        "foliplus/js/SearchControl/logic.ts": { bytesInOutput: 900 },
        "foliplus/js/platform/cache.ts": { bytesInOutput: 300 },
      },
    },
    "foliplus/dist/foliplus-SearchControl.min.css": {
      bytes: 400,
      inputs: {
        "foliplus/js/platform/cache.ts": { bytesInOutput: 40 },
      },
    },
    "foliplus/dist/foliplus-SearchControl.min.js.map": {
      bytes: 9999,
      inputs: {},
    },
  },
});

const root = () => {
  const dir = mkdtempSync(join(tmpdir(), "foliplus-codecov-"));
  mkdirSync(resolve(dir, "foliplus/dist"), { recursive: true });
  return dir;
};

let tmp = "";
afterEach(() => {
  if (tmp) {
    rmSync(tmp, { recursive: true, force: true });
    tmp = "";
  }
});

// ── bundleName validation ────────────────────────────────────────────
describe("bundleName", () => {
  it("accepts the foliplus default", () => {
    expect(BUNDLE_NAME_RE.test("foliplus")).toBe(true);
    expect(BUNDLE_NAME_RE.test("@scope/pkg-name_v1.0")).toBe(true);
  });

  it("rejects spaces and other out-of-pattern characters", () => {
    expect(BUNDLE_NAME_RE.test("has space")).toBe(false);
    expect(BUNDLE_NAME_RE.test("bad!char")).toBe(false);
  });

  it("buildCodecovPayload throws on a bad bundleName", () => {
    expect(() =>
      buildCodecovPayload({
        metafile: makeMetafile(),
        root: "/tmp/x",
        bundleName: "bad name",
        gzipOf: () => 1,
      }),
    ).toThrow(/bundleName/);
  });
});

// ── metafile validation ──────────────────────────────────────────────
describe("buildCodecovPayload input", () => {
  it("requires metafile.outputs", () => {
    expect(() =>
      buildCodecovPayload({ metafile: { inputs: {} }, root: "/tmp" }),
    ).toThrow(/outputs/);
    expect(() =>
      buildCodecovPayload({
        metafile:
          asInvalidInput<Parameters<typeof buildCodecovPayload>[0]["metafile"]>(null),
        root: "/tmp",
      }),
    ).toThrow(/outputs/);
  });
});

// ── Path normalization ───────────────────────────────────────────────
describe("normalizeModulePath", () => {
  it("prefixes in-tree modules with ./ and uses POSIX separators", () => {
    expect(normalizeModulePath("foliplus/js/a.ts", "/proj")).toBe("./foliplus/js/a.ts");
  });

  it("leaves out-of-tree modules unprefixed (matches rollup plugin)", () => {
    // relative() of something outside root yields ../...
    const outside = normalizeModulePath(resolve("/elsewhere/lib.js"), "/proj");
    expect(outside.startsWith("..")).toBe(true);
    expect(outside.includes("\\")).toBe(false);
  });
});

describe("chunkIdFromOutput", () => {
  it("strips the foliplus- prefix and .min.ext suffix", () => {
    expect(chunkIdFromOutput("foliplus/dist/foliplus-SearchControl.min.js")).toBe(
      "SearchControl",
    );
    expect(chunkIdFromOutput("x/foliplus-common.min.css")).toBe("common");
  });
});

// ── Bundler version comes from dependency metadata ───────────────────
describe("readEsbuildVersion", () => {
  /** A version string as three numbers, for order comparisons in this file. */
  const triple = (version: string): number[] =>
    version.split(".").map(part => Number.parseInt(part, 10));

  /** `versionFromRangeOrNull` over the forms `package.json` actually uses, plus the
   *  forms that name no single version. Every row is a shape a dependency
   *  declaration can take; the expected value is the lowest version the range
   *  admits, or null when there is no such version. */
  const RANGE_CASES: [string, string | null][] = [
    // bare and single-operator declarations (the forms that already worked)
    ["0.28.2", "0.28.2"],
    ["=1.2.3", "1.2.3"],
    ["^0.28.2", "0.28.2"],
    ["~4.5.6", "4.5.6"],
    [">=0.28.2", "0.28.2"],
    ["v1.2.3", "1.2.3"],
    ["1.2", "1.2.0"],
    ["1", "1.0.0"],
    // conjunctions — the class the bug lived in: the floor is the strictest
    // lower bound, and the upper bound must not leak into the answer
    [">=0.28.2 <0.29", "0.28.2"],
    [">=0.28.2 <=0.28.9", "0.28.2"],
    [">=0.28.2 <0.29.0-beta.1", "0.28.2"],
    [">=1.2.3 >=1.4.0", "1.4.0"],
    // exclusive lower bounds take the next version, as npm reads them
    [">1.2.3", "1.2.4"],
    [">1.2", "1.3.0"],
    [">1", "2.0.0"],
    // alternatives: any of them satisfies, so the lowest floor wins
    ["^1.2.3 || ^2.0.0", "1.2.3"],
    [">=2.0.0 || >=1.2.3", "1.2.3"],
    // a second comparator that is not stricter leaves the first floor in place
    [">=1.4.0 >=1.2.3", "1.4.0"],
    // same major and minor, so only the patch decides the floor
    [">=1.2.3 >=1.2.4", "1.2.4"],
    // whitespace is insignificant around a comparator
    ["  ^0.28.2  ", "0.28.2"],
    // no lowest version to report: a tag, a wildcard, or an upper bound alone
    ["*", null],
    ["1.x", null],
    ["1.2.x", null],
    ["<2.0.0", null],
    ["latest", null],
    // hyphen ranges carry no operator, so the second version must not be read
    // as a floor — the upper bound would come back as the answer
    ["0.28.2 - 0.29.0", null],
    ["1.2.3 - 2.3.4", null],
    // a bare `-` inside a conjunction is the same no-operator trap: the upper
    // bound must not be read back as a floor
    [">=0.1.0 0.28.2 - 0.29.0", null],
    // a trailing `||` leaves an empty alternative: the range is malformed, so
    // no single version can be named
    ["^1.2.3 ||", null],
    // not a range at all — `>=0.28.2<0.29` needs whitespace to be two
    // comparators, and the old leading-digit strip turned it into a mangled
    // string instead of admitting it names no version
    [">=0.28.2<0.29", null],
    [">= ", null],
    ["", null],
    ["   ", null],
  ];

  it.each(RANGE_CASES)("versionFromRangeOrNull(%j) → %j", (range, expected) => {
    expect(versionFromRangeOrNull(range)).toBe(expected);
  });

  it("parses the repository's real esbuild declaration", () => {
    const pkg = JSON.parse(readFileSync(resolve(REPO, "package.json"), "utf-8")) as {
      devDependencies?: Record<string, string>;
      dependencies?: Record<string, string>;
    };
    const declared = pkg.devDependencies?.esbuild ?? pkg.dependencies?.esbuild;
    expect(declared, "package.json declares no esbuild").toBeTruthy();
    const floor = versionFromRangeOrNull(declared!);
    expect(floor).toMatch(/^\d+\.\d+\.\d+$/);
    // The floor cannot be above what is actually installed, or the fallback
    // would name a version the build never used.
    const installed = JSON.parse(
      readFileSync(resolve(REPO, "node_modules", BUNDLER, "package.json"), "utf-8"),
    ) as { version: string };
    const [floorMajor, floorMinor, floorPatch] = triple(floor!);
    const [major, minor, patch] = triple(installed.version);
    const order = floorMajor - major || floorMinor - minor || floorPatch - patch;
    expect(
      order,
      `${floor} is above the installed ${installed.version}`,
    ).toBeLessThanOrEqual(0);
  });

  it("reports the installed esbuild version on the real repository", () => {
    // The single source: whatever `npm install` put in node_modules is the
    // esbuild that actually wrote the metafile.
    const installed = JSON.parse(
      readFileSync(resolve(REPO, "node_modules", BUNDLER, "package.json"), "utf-8"),
    ) as { version: string };
    expect(readEsbuildVersion(REPO)).toBe(installed.version);
    expect(readEsbuildVersion(REPO)).toMatch(/^\d+\.\d+\.\d+/);
  });

  it("falls back to the declared range, normalized to a version", () => {
    tmp = root();
    writeFileSync(
      resolve(tmp, "package.json"),
      JSON.stringify({ devDependencies: { esbuild: "^9.8.7" } }),
    );
    expect(readEsbuildVersion(tmp)).toBe("9.8.7");
  });

  it("normalizes a compound range to its lowest admissible version", () => {
    // The bug this pins: the range used to be treated as "one operator plus a
    // version", so stripping leading non-digits left the upper bound glued on
    // (`0.28.2 <0.29`), which is not a version at all.
    tmp = root();
    writeFileSync(
      resolve(tmp, "package.json"),
      JSON.stringify({ devDependencies: { esbuild: ">=0.28.2 <0.29" } }),
    );
    expect(readEsbuildVersion(tmp)).toBe("0.28.2");
  });

  it("reads a dependencies entry too", () => {
    tmp = root();
    writeFileSync(
      resolve(tmp, "package.json"),
      JSON.stringify({ dependencies: { esbuild: "~4.5.6" } }),
    );
    expect(readEsbuildVersion(tmp)).toBe("4.5.6");
  });

  it("prefers node_modules over the declared range", () => {
    tmp = root();
    writeFileSync(
      resolve(tmp, "package.json"),
      JSON.stringify({ devDependencies: { esbuild: "^1.0.0" } }),
    );
    mkdirSync(resolve(tmp, "node_modules", "esbuild"), { recursive: true });
    writeFileSync(
      resolve(tmp, "node_modules", "esbuild", "package.json"),
      JSON.stringify({ version: "3.2.1" }),
    );
    expect(readEsbuildVersion(tmp)).toBe("3.2.1");
  });

  it("returns 'unknown' when neither source exists", () => {
    tmp = root();
    expect(readEsbuildVersion(tmp)).toBe("unknown");
  });

  it("returns 'unknown' when the declaration names no version", () => {
    // A tag in package.json is a legal declaration but not a version, so the
    // reader must fall through to "unknown" instead of reporting the tag.
    tmp = root();
    writeFileSync(
      resolve(tmp, "package.json"),
      JSON.stringify({ devDependencies: { esbuild: "latest" } }),
    );
    expect(readEsbuildVersion(tmp)).toBe("unknown");
  });

  it("tolerates a malformed package.json and a missing version field", () => {
    const broken = root();
    writeFileSync(resolve(broken, "package.json"), "{not json");
    expect(readEsbuildVersion(broken)).toBe("unknown");
    rmSync(broken, { recursive: true, force: true });

    tmp = root();
    writeFileSync(resolve(tmp, "package.json"), JSON.stringify({ name: "x" }));
    expect(readEsbuildVersion(tmp)).toBe("unknown");
  });

  it("is what buildCodecovPayload reports by default", () => {
    tmp = root();
    writeFileSync(
      resolve(tmp, "package.json"),
      JSON.stringify({ devDependencies: { esbuild: "^6.0.0" } }),
    );
    const payload = buildCodecovPayload({
      metafile: makeMetafile(),
      root: tmp,
      gzipOf: () => 1,
    });
    expect(payload.bundler).toEqual({ name: BUNDLER, version: "6.0.0" });
  });

  it("honours an injected version", () => {
    tmp = root();
    const payload = buildCodecovPayload({
      metafile: makeMetafile(),
      root: tmp,
      gzipOf: () => 1,
      bundlerVersion: "1.2.3",
    });
    expect(payload.bundler).toEqual({ name: BUNDLER, version: "1.2.3" });
  });
});

// ── Asset / chunk / module mapping ───────────────────────────────────
describe("buildCodecovPayload mapping", () => {
  it("emits version 3, bundleName, and one asset/chunk per shippable output", () => {
    tmp = root();
    writeFileSync(resolve(tmp, "foliplus/dist/foliplus-SearchControl.min.js"), "js");
    writeFileSync(resolve(tmp, "foliplus/dist/foliplus-SearchControl.min.css"), "css");

    const payload = buildCodecovPayload({
      metafile: makeMetafile(),
      root: tmp,
      bundleName: "foliplus",
      gzipOf: () => 12,
      now: () => 1_700_000_000_000,
    });

    expect(payload.version).toBe(PAYLOAD_VERSION);
    expect(payload.bundleName).toBe("foliplus");
    // The version is dependency metadata, never a literal — this temp root has
    // neither node_modules nor package.json, so the reader's fallback shows.
    expect(payload.bundler).toEqual({
      name: BUNDLER,
      version: readEsbuildVersion(tmp),
    });
    expect(payload.builtAt).toBe(1_700_000_000_000);
    // .map is dropped
    expect(payload.assets).toHaveLength(2);
    expect(payload.chunks).toHaveLength(2);
  });

  it("assets.size is raw metafile bytes; name is the bare filename", () => {
    tmp = root();
    const payload = buildCodecovPayload({
      metafile: makeMetafile(),
      root: tmp,
      gzipOf: () => 7,
    });
    const js = payload.assets.find(a => a.name.endsWith(".js"));
    const css = payload.assets.find(a => a.name.endsWith(".css"));
    expect(js.size).toBe(2100);
    expect(css.size).toBe(400);
    expect(js.name).toBe("foliplus-SearchControl.min.js");
    expect(js.normalized).toBe("foliplus-SearchControl.min.js");
  });

  it("chunks carry entry flag from entryPoint and empty dynamicImports", () => {
    tmp = root();
    const payload = buildCodecovPayload({
      metafile: makeMetafile(),
      root: tmp,
      gzipOf: () => 1,
    });
    const js = payload.chunks.find(c => c.files[0].endsWith(".js"));
    const css = payload.chunks.find(c => c.files[0].endsWith(".css"));
    expect(js.entry).toBe(true);
    expect(css.entry).toBe(false);
    expect(js.dynamicImports).toEqual([]);
    expect(js.names).toEqual(["SearchControl"]);
    expect(js.id).toBe("SearchControl");
    expect(js.uniqueId).toMatch(/^\d+-SearchControl$/);
  });

  it("modules.size is bytesInOutput and shared modules merge chunk ids", () => {
    tmp = root();
    const payload = buildCodecovPayload({
      metafile: makeMetafile(),
      root: tmp,
      gzipOf: () => 1,
    });
    const cache = payload.modules.find(m => m.name.endsWith("platform/cache.ts"));
    expect(cache).toBeDefined();
    // 300 (js) + 40 (css)
    expect(cache!.size).toBe(340);
    expect(cache!.chunkUniqueIds).toHaveLength(2);

    const logic = payload.modules.find(m => m.name.endsWith("logic.ts"));
    expect(logic).toBeDefined();
    expect(logic!.size).toBe(900);
    expect(logic!.chunkUniqueIds).toHaveLength(1);

    // No edge field anywhere — inputs[].imports must not leak in.
    const json = payloadToJson(payload);
    expect(json).not.toMatch(/imports/);
    expect(json).not.toMatch(/byteInOutput/);
  });

  it("modules are sorted by name for a stable payload", () => {
    tmp = root();
    const payload = buildCodecovPayload({
      metafile: makeMetafile(),
      root: tmp,
      gzipOf: () => 1,
    });
    const names = payload.modules.map(m => m.name);
    expect(names).toEqual([...names].sort());
  });
});

// ── gzipSize must be a real gzip measurement ─────────────────────────
describe("gzipSize", () => {
  it("measures the on-disk artifact with zlib.gzip (not brotli, not raw)", () => {
    tmp = root();
    // A payload whose gzip length differs from both raw and brotli.
    const body = "const a = 1;\n".repeat(200);
    const file = resolve(tmp, "foliplus/dist/foliplus-SearchControl.min.js");
    writeFileSync(file, body);
    writeFileSync(resolve(tmp, "foliplus/dist/foliplus-SearchControl.min.css"), "x");

    const expected = gzipSync(Buffer.from(body)).length;
    const payload = buildCodecovPayload({
      metafile: makeMetafile(),
      root: tmp,
    });
    const js = payload.assets.find(a => a.name.endsWith(".js"));
    expect(js.gzipSize).toBe(expected);
    expect(js.gzipSize).not.toBe(js.size);
    expect(gzipSizeOfFile(file)).toBe(expected);
  });

  it("reports 0 (not an ENOENT throw) for a metafile-referenced missing bundle", () => {
    const missing = resolve(root(), "foliplus/dist/does-not-exist.min.js");
    expect(() => gzipSizeOfFile(missing)).not.toThrow();
    expect(gzipSizeOfFile(missing)).toBe(0);
  });

  it("is null for non-compressible extensions (schema allows null)", () => {
    tmp = root();
    // .woff is outside COMPRESSIBLE_ASSETS_RE (bundler-plugin-core
    // getCompressedSize.ts) — same null the official plugins emit.
    const metafile = {
      inputs: {},
      outputs: {
        "foliplus/dist/foliplus-icon.woff": {
          bytes: 50,
          inputs: {},
        },
      },
    };
    const payload = buildCodecovPayload({ metafile, root: tmp, gzipOf: () => 1 });
    expect(payload.assets).toHaveLength(1);
    expect(payload.assets[0].gzipSize).toBeNull();
  });

  it("uses the injected meter when provided (no file I/O in pure tests)", () => {
    const seen: string[] = [];
    const payload = buildCodecovPayload({
      metafile: makeMetafile(),
      root: "/virtual",
      gzipOf: p => {
        seen.push(p);
        return 42;
      },
    });
    expect(payload.assets.every(a => a.gzipSize === 42)).toBe(true);
    expect(seen).toHaveLength(2);
  });
});

// ── Optional-metafile branches (the `??` fallbacks) ──────────────────
// v8 counts each `??` as a branch; the default side is easy to leave
// untested because every happy-path fixture fills the field in.
describe("metafile field fallbacks", () => {
  it("resolves absolute output keys without re-rooting them", () => {
    tmp = root();
    const artifactFile = resolve(tmp, "foliplus/dist/foliplus-A.min.js");
    writeFileSync(artifactFile, "js");
    const metafile = {
      inputs: {},
      outputs: {
        [artifactFile]: { bytes: 2, entryPoint: "src/a.ts", inputs: {} },
      },
    };
    const seen: string[] = [];
    const payload = buildCodecovPayload({
      metafile,
      root: tmp,
      gzipOf: p => {
        seen.push(p);
        return 9;
      },
    });
    expect(payload.assets[0].name).toBe("foliplus-A.min.js");
    // Absolute key is used as-is — never `resolve(root, abs)` which would
    // produce a nested `tmp/tmp/...` path and a missing-file gzip crash.
    expect(seen[0]).toBe(artifactFile);
  });

  it("treats a missing `bytes` as 0, not undefined", () => {
    const payload = buildCodecovPayload({
      metafile: {
        inputs: {},
        outputs: {
          "foliplus/dist/foliplus-A.min.js": { inputs: {} },
        },
      },
      root: "/virtual",
      gzipOf: () => 1,
    });
    expect(payload.assets[0].size).toBe(0);
  });

  it("treats a missing `inputs` map as empty modules for that artifact", () => {
    const payload = buildCodecovPayload({
      metafile: {
        inputs: {},
        outputs: {
          "foliplus/dist/foliplus-A.min.js": { bytes: 10 },
        },
      },
      root: "/virtual",
      gzipOf: () => 1,
    });
    expect(payload.assets).toHaveLength(1);
    expect(payload.modules).toEqual([]);
  });

  it("treats a missing `bytesInOutput` as 0", () => {
    const payload = buildCodecovPayload({
      metafile: {
        inputs: {},
        outputs: {
          "foliplus/dist/foliplus-A.min.js": {
            bytes: 10,
            inputs: { "src/a.ts": {} },
          },
        },
      },
      root: "/virtual",
      gzipOf: () => 1,
    });
    expect(payload.modules).toHaveLength(1);
    expect(payload.modules[0].size).toBe(0);
  });

  it("merges one module that lands in two artifacts (dedup by name)", () => {
    const payload = buildCodecovPayload({
      metafile: {
        inputs: {},
        outputs: {
          "foliplus/dist/foliplus-A.min.js": {
            bytes: 1,
            inputs: { "src/dup.ts": { bytesInOutput: 1 } },
          },
          "foliplus/dist/foliplus-B.min.js": {
            bytes: 1,
            inputs: { "src/dup.ts": { bytesInOutput: 2 } },
          },
        },
      },
      root: "/virtual",
      gzipOf: () => 1,
    });
    expect(payload.modules).toHaveLength(1);
    expect(payload.modules[0].size).toBe(3);
    expect(payload.modules[0].chunkUniqueIds).toHaveLength(2);
  });
});
