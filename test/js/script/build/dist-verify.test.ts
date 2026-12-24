// test/js/script/build/dist-verify — --verify fails on a missing or stale dist, with a rebuild hint
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { dirname, join, resolve } from "path";
import { afterEach, describe, expect, it } from "vitest";
import { repoRoot } from "#script/build/build-path.mjs";
import { artifactNames, verifyDist } from "#script/build/dist-verify.mjs";
import { computeSourceHash } from "#script/build/source-hash.mjs";

const roots: string[] = [];

/** A temp root with one JS+CSS source and (optionally) a dist tree. */
const fixture = (options: {
  artifacts?: string[];
  sourceHash?: string | null;
  buildVersion?: string | null;
  extraSources?: Record<string, string>;
  omitCss?: boolean;
  manifestText?: string;
}): string => {
  const root = mkdtempSync(join(tmpdir(), "dist-verify-"));
  roots.push(root);
  const sources: Record<string, string> = {
    "foliplus/js/a.ts": "export const a = 1;\n",
    "foliplus/css/a.css": ".a { color: red; }\n",
    ...(options.extraSources ?? {}),
  };
  for (const [rel, content] of Object.entries(sources)) {
    const abs = resolve(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
  const dist = resolve(root, "foliplus/dist");
  mkdirSync(dist, { recursive: true });
  if (options.manifestText !== undefined) {
    writeFileSync(resolve(dist, "manifest.json"), options.manifestText);
  } else if (options.artifacts) {
    for (const name of options.artifacts) {
      writeFileSync(resolve(dist, `foliplus-${name}.min.js`), "// js\n");
      if (!options.omitCss) {
        writeFileSync(resolve(dist, `foliplus-${name}.min.css`), "/* css */\n");
      }
    }
    const manifest: Record<string, unknown> = { artifacts: options.artifacts };
    if (options.sourceHash !== null) {
      manifest.sourceHash = options.sourceHash ?? computeSourceHash(root);
    }
    if (options.buildVersion !== null) {
      manifest.buildVersion = options.buildVersion ?? "v1";
    }
    writeFileSync(
      resolve(dist, "manifest.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
    );
  }
  return root;
};

afterEach(() => {
  while (roots.length > 0) {
    const root = roots.pop();
    if (root) rmSync(root, { recursive: true, force: true });
  }
});

describe("verifyDist", () => {
  it("accepts a complete dist built from the current sources", () => {
    const root = fixture({ artifacts: ["common"], buildVersion: "v1" });
    expect(verifyDist({ root, buildVersion: "v1" })).toEqual([]);
  });

  it("reports a stale dist after a source edit, naming the rebuild", () => {
    const root = fixture({ artifacts: ["common"], buildVersion: "v1" });
    writeFileSync(resolve(root, "foliplus/js/a.ts"), "export const a = 2;\n");
    const problems = verifyDist({ root, buildVersion: "v1" });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("stale dist:");
    expect(problems[0]).toContain("npm run build");
  });

  it("reports missing artifacts from the manifest", () => {
    const root = fixture({ artifacts: ["common"], omitCss: true });
    const problems = verifyDist({ root });
    expect(problems.join("\n")).toContain("Missing artifacts: foliplus-common.min.css");
  });

  it("reports a manifest that was never written", () => {
    const root = fixture({});
    expect(verifyDist({ root })).toEqual([
      "No dist/manifest.json — run `npm run build` first",
    ]);
  });

  it("reports a manifest without a source hash as built by an older script", () => {
    const root = fixture({ artifacts: ["common"], sourceHash: null });
    expect(verifyDist({ root }).join("\n")).toContain("no sourceHash");
  });

  it("reports a build version that differs from this checkout", () => {
    const root = fixture({ artifacts: ["common"], buildVersion: "v0-old" });
    expect(verifyDist({ root, buildVersion: "v1" }).join("\n")).toContain(
      "built as v0-old",
    );
  });

  it("reports malformed JSON and a missing artifacts array", () => {
    const brokenJson = fixture({ manifestText: "{not json" });
    expect(verifyDist({ root: brokenJson }).join("\n")).toContain("not valid JSON");
    const noArray = fixture({ manifestText: "{}\n" });
    expect(verifyDist({ root: noArray }).join("\n")).toContain("no artifacts array");
  });
});

// ── The wheel ships what the build names ─────────────────────────────
// pyproject's package-data globs and this module's artifact names are the two
// halves of one fact: the build writes `foliplus-<name>.min.{js,css}` and the
// wheel has to ship exactly those. They were only checked together by a test
// that needs a built wheel, so a rename could pass the JS suite and ship an
// empty dist. This compares the naming scheme against the globs directly.
describe("pyproject ships the artifacts the build names", () => {
  const REPO = repoRoot(import.meta.url);

  /** The `dist/` globs under [tool.setuptools.package-data] foliplus, or [].
   *  A minimal, assertion-guarded parse: no TOML parser is available here, and
   *  the stale checks below make an empty result a failure, not a pass.
   *  Line-based on purpose — the file is CRLF on disk and a `\n`-only regex
   *  would silently match nothing. */
  const distGlobs = (): string[] => {
    const lines = readFileSync(resolve(REPO, "pyproject.toml"), "utf-8")
      .split(/\r?\n/)
      .map(line => line.trim());
    const start = lines.indexOf("[tool.setuptools.package-data]");
    expect(start, "no [tool.setuptools.package-data] section").toBeGreaterThanOrEqual(
      0,
    );
    const rest = lines.slice(start + 1);
    const end = rest.findIndex(line => line.startsWith("["));
    const body = (end < 0 ? rest : rest.slice(0, end)).join("\n");
    const array = /^foliplus\s*=\s*\[([\s\S]*?)\]/m.exec(body);
    expect(array, "package-data has no foliplus array").not.toBeNull();
    return [...array![1].matchAll(/"([^"]+)"/g)]
      .map(match => match[1])
      .filter(pattern => pattern.startsWith("dist/"));
  };

  /** Match a `dist/` glob; only `*` within a segment is used by this file. */
  const matches = (glob: string, file: string): boolean => {
    const pattern = new RegExp(
      `^${glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*")}$`,
    );
    return pattern.test(file);
  };

  it("declares the dist globs at all (not a vacuous pass)", () => {
    const globs = distGlobs();
    expect(globs.length).toBeGreaterThan(0);
    expect(globs.some(glob => glob.endsWith(".js"))).toBe(true);
    expect(globs.some(glob => glob.endsWith(".css"))).toBe(true);
  });

  it("covers every artifact the build names for a control", () => {
    const globs = distGlobs();
    for (const file of artifactNames("SearchControl")) {
      expect(
        globs.some(glob => matches(glob, `dist/${file}`)),
        `dist/${file} is written by the build but matches no package-data glob: ${globs.join(", ")}`,
      ).toBe(true);
    }
  });

  it("ships manifest.json, which the Python and JS suites both read", () => {
    const globs = distGlobs();
    expect(globs.some(glob => matches(glob, "dist/manifest.json"))).toBe(true);
  });

  it("would not ship a sourcemap the build leaves beside the artifacts", () => {
    const globs = distGlobs();
    expect(globs.some(glob => matches(glob, "dist/foliplus-common.min.js.map"))).toBe(
      false,
    );
  });
});
