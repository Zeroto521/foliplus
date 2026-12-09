import { walkFiles } from "./shared/source-scan.js";
// test/js/guard/revision-funnel — only declared write channels may bump a revision scope.
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const JS_ROOT = join(process.cwd(), "foliplus", "js");
const SKIP = new Set(["node_modules", "dist", "coverage", ".agents"]);

const realSources = (): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const file of walkFiles(JS_ROOT, { skip: SKIP, extensions: [".ts"] })) {
    out[relative(JS_ROOT, file).replace(/\\/g, "/")] = readFileSync(file, "utf8");
  }
  return out;
};

// Comments and string literals describe writes; they do not perform them.
const q = String.fromCharCode(96);
const strip = (src: string): string =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\n]*/g, "")
    .replace(
      new RegExp(
        `"(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|${q}(?:\\\\.|[^${q}\\\\])*${q}`,
        "g",
      ),
      "",
    );

const BANNED = [
  { key: "bumpCountVersion", re: /\bbumpCountVersion\s*\(/g },
  { key: "bumpDataRevision", re: /\bbumpDataRevision\s*(?:\?\.)?\s*\(/g },
  { key: "panelVersion += 1", re: /panelVersion\s*\+=\s*1/g },
  { key: "LayerRuntimeStore.bump", re: /\bLayerRuntimeStore\s*\.\s*bump\b/g },
  { key: "revisionStore.bump", re: /\brevisionStore\s*\.\s*bump\s*\(/g },
  { key: "countCache.set", re: /\bcountCache\s*\.\s*set\s*\(/g },
  { key: "countCache.delete", re: /\bcountCache\s*\.\s*delete\s*\(/g },
  { key: "revisionStore.clear", re: /\brevisionStore\s*\.\s*clear\s*\(/g },
  { key: "revisionStore.delete", re: /\brevisionStore\s*\.\s*delete\s*\(/g },
  // The view-version bump has its own single-site count test below.
] as const;

interface LegacySite {
  file: string;
  key: string;
  count: number;
  why: string;
}
// Burn-down admission list: every legacy site is expected to disappear when
// its write channel moves into the single revision funnel. A new site in an
// admitted file changes the count and fails; a removed site leaves a stale
// entry and fails too. Reasons name the action, not an internal id.
const LEGACY: LegacySite[] = [
  {
    file: "control/LayerControl/domain/count.ts",
    key: "revisionStore.bump",
    count: 1,
    why: "the single layer-content funnel; every reader follows this bump",
  },
  {
    file: "control/LayerControl/domain/count.ts",
    key: "countCache.set",
    count: 1,
    why: "the single feature-count cache writer",
  },
  {
    file: "control/LayerControl/domain/count.ts",
    key: "countCache.delete",
    count: 1,
    why: "the single feature-count cache forget site",
  },
  {
    file: "control/LayerControl/domain/count.ts",
    key: "revisionStore.delete",
    count: 1,
    why: "unregister drops the layer's scope row; it is a forget, not an invalidation",
  },
  {
    file: "core/layer/runtime/presence.ts",
    key: "bumpDataRevision",
    count: 1,
    why: "the store's revision-only entry; its snapshot invalidation is the single content-change channel",
  },
  {
    file: "control/LayerControl/ui/index.ts",
    key: "panelVersion += 1",
    count: 1,
    why: "legacy panel funnel; becomes the one panel-scope bump",
  },
];

// The visibility-input write channels inherit the aggregate funnel guard;
// none of them may ever bump a revision directly.
const INTENT_FILES = [
  "control/LayerControl/domain/layerIntentStore.ts",
  "control/LayerControl/ui/intent.ts",
  "control/LayerControl/ui/state.ts",
  "control/LayerControl/ui/style/registry.ts",
  "control/LayerControl/ui/style/zoomRange.ts",
];

const countOf = (code: string, re: RegExp): number =>
  code.match(new RegExp(re.source, "g"))?.length ?? 0;

const findBumps = (sources: Record<string, string>, checkStale = true): string[] => {
  const admitted = new Map(
    LEGACY.map(site => [`${site.file}:${site.key}`, site.count]),
  );
  const problems: string[] = [];
  for (const [rel, src] of Object.entries(sources)) {
    const code = strip(src.replace(/\r\n/g, "\n"));
    for (const banned of BANNED) {
      const count = countOf(code, banned.re);
      if (count === 0) {
        continue;
      }
      const expected = admitted.get(`${rel}:${banned.key}`) ?? 0;
      if (count !== expected) {
        problems.push(`${rel}:${banned.key} has ${count} sites, admitted ${expected}`);
      }
      admitted.delete(`${rel}:${banned.key}`);
    }
  }
  if (checkStale) {
    for (const [key, count] of admitted) {
      problems.push(`${key}: ${count} admitted sites are gone — remove the entry`);
    }
  }
  return problems;
};

describe("revision funnel", () => {
  it("allows only admitted legacy bump sites", () => {
    expect(
      findBumps(realSources()),
      "no bump outside the declared revision funnel",
    ).toEqual([]);
  });

  it("kills a direct store bump injected outside the funnel", () => {
    expect(
      findBumps(
        {
          "control/ScaleControl/const.ts":
            'const probe = () => revisionStore.bump("layer:injected");\n',
        },
        false,
      ),
      "an unadmitted revisionStore.bump is a second bump channel",
    ).toEqual([
      "control/ScaleControl/const.ts:revisionStore.bump has 1 sites, admitted 0",
    ]);
  });

  it("kills a second count-cache writer injected outside the funnel", () => {
    expect(
      findBumps(
        {
          "control/ScaleControl/const.ts":
            'const probe = () => countCache.set("x", { count: 1, dataVersion: 0 });\n',
        },
        false,
      ),
      "a second countCache.set is a second count writer",
    ).toEqual(["control/ScaleControl/const.ts:countCache.set has 1 sites, admitted 0"]);
  });

  it("kills a revision-store clear injected outside the funnel", () => {
    expect(
      findBumps(
        {
          "control/ScaleControl/const.ts":
            "const probe = () => revisionStore.clear();\n",
        },
        false,
      ),
      "a revision-store clear is a global reset channel",
    ).toEqual([
      "control/ScaleControl/const.ts:revisionStore.clear has 1 sites, admitted 0",
    ]);
  });

  it("kills a revision-store delete injected outside the funnel", () => {
    expect(
      findBumps(
        {
          "control/ScaleControl/const.ts":
            'const probe = () => revisionStore.delete("layer:injected");\n',
        },
        false,
      ),
      "an unadmitted revisionStore.delete drops a scope outside the funnel",
    ).toEqual([
      "control/ScaleControl/const.ts:revisionStore.delete has 1 sites, admitted 0",
    ]);
  });

  it("keeps the admitted revision-store delete live", () => {
    const sources = realSources();
    const count = "control/LayerControl/domain/count.ts";
    sources[count] = sources[count].replace(
      "revisionStore.delete(",
      "revisionStore.deleteProbe(",
    );
    expect(
      findBumps(sources).some(problem =>
        problem.startsWith(`${count}:revisionStore.delete: 1 admitted sites are gone`),
      ),
    ).toBe(true);
  });

  it("keeps the view-version bump in its single controller port", () => {
    const sites = Object.entries(realSources()).flatMap(([rel, src]) => {
      const code = strip(src.replace(/\r\n/g, "\n"));
      return [...code.matchAll(/\+\+\s*this\.viewVersion/g)].map(() => rel);
    });
    expect(sites).toEqual(["control/LayerControl/controller.ts"]);
  });

  it("kills a second view-version bump injected outside the funnel", () => {
    const sources = realSources();
    sources["control/ScaleControl/const.ts"] =
      "const probe = () => ++this.viewVersion;\n";
    const sites = Object.values(sources).flatMap(src => {
      const code = strip(src.replace(/\r\n/g, "\n"));
      return [...code.matchAll(/\+\+\s*this\.viewVersion/g)].map(() => code);
    });
    expect(sites).toHaveLength(2);
  });

  it("keeps intent-store write channels out of the bump surface", () => {
    const offenders = INTENT_FILES.filter(rel => {
      const code = strip(
        readFileSync(join(JS_ROOT, rel), "utf8").replace(/\r\n/g, "\n"),
      );
      return BANNED.some(banned => countOf(code, banned.re) > 0);
    });
    expect(offenders, "intent writes reach the panel funnel indirectly").toEqual([]);
  });

  it("keeps every admission entry unique and reasoned", () => {
    const keys = LEGACY.map(site => `${site.file}:${site.key}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(LEGACY.every(site => site.count > 0 && site.why.length > 20)).toBe(true);
  });
});
