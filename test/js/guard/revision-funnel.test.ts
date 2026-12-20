import { walkFiles } from "./shared/source-scan.js";
// test/js/guard/revision-funnel — only declared write channels may bump a revision scope.
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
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
    file: "core/layer/runtime/contentChange.ts",
    key: "revisionStore.bump",
    count: 1,
    why: "the single per-map content funnel; every reader follows this bump",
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
    count: 2,
    why: "the cache drops on unregister and on a geometry-type reset",
  },
  {
    file: "control/LayerControl/domain/count.ts",
    key: "revisionStore.delete",
    count: 1,
    why: "unregister drops the layer's scope row; it is a forget, not an invalidation",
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

  it("keeps every banned pattern backed by an admission row or a no-site note", () => {
    // A banned pattern with no admitted site is a tombstone: findBumps never
    // touches it, so deleting it would silently stop watching for the pattern.
    // Each one is either consumed by a LEGACY row or listed here with a reason.
    const NO_SITE_EXPECTED: Readonly<Record<string, string>> = {
      bumpCountVersion:
        "no site today; preemptive ban on a second count-version channel",
      bumpDataRevision: "no site today; the content funnel is the only revision writer",
      "revisionStore.clear": "only a teardown/test helper; banned in production paths",
    };
    const admitted = new Set(LEGACY.map(site => site.key));
    const banned: readonly string[] = BANNED.map(entry => entry.key);
    const orphans = banned.filter(
      key => !admitted.has(key) && !(key in NO_SITE_EXPECTED),
    );
    expect(
      orphans,
      "a banned pattern needs an admission row or a no-site note",
    ).toEqual([]);
    // Both directions: an admission row for a pattern nobody bans is dead too.
    expect([...admitted].filter(key => !banned.includes(key))).toEqual([]);
    // A no-site note may not outlive its purpose: once a site is admitted the
    // note is stale and has to go (otherwise the two sources disagree).
    expect([...admitted].filter(key => key in NO_SITE_EXPECTED)).toEqual([]);
    // Reverse subset: the notes are keyed by banned pattern, so a note for a
    // pattern that no longer exists is dead text hiding the next rename.
    expect(
      Object.keys(NO_SITE_EXPECTED).filter(key => !banned.includes(key)),
      "a no-site note names a banned pattern that no longer exists",
    ).toEqual([]);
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

type ContentChangeRefs = {
  emits: string[];
  subscribes: string[];
  other: string[];
};

/** Classify every EVENTS.LAYER_ITEM_CONTENT_CHANGE reference by its nearest
 *  enclosing call: publish/emit = emitter, on/subscribe = subscriber, anything
 *  else (a source comparison) is reported separately so it cannot hide. */
const classifyContentChangeRefs = (
  sources: Record<string, string>,
): ContentChangeRefs => {
  const emits = new Set<string>();
  const subscribes = new Set<string>();
  const other = new Set<string>();
  for (const [rel, src] of Object.entries(sources)) {
    const sf = ts.createSourceFile(
      rel,
      src,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    );
    const visit = (node: ts.Node): void => {
      if (
        ts.isPropertyAccessExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "EVENTS" &&
        node.name.text === "LAYER_ITEM_CONTENT_CHANGE"
      ) {
        let ancestor: ts.Node | undefined = node.parent;
        let call: ts.CallExpression | undefined;
        for (let depth = 0; ancestor && depth < 4; depth += 1) {
          if (ts.isCallExpression(ancestor)) {
            call = ancestor;
            break;
          }
          if (ts.isStatement(ancestor)) break;
          ancestor = ancestor.parent;
        }
        const callee = call?.expression;
        const name =
          callee && ts.isPropertyAccessExpression(callee)
            ? callee.name.text
            : callee && ts.isIdentifier(callee)
              ? callee.text
              : "";
        if (name === "publish" || name === "emit") emits.add(rel);
        else if (name === "on" || name === "subscribe") subscribes.add(rel);
        else other.add(`${rel}:${name || "non-call"}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return {
    emits: [...emits].sort(),
    subscribes: [...subscribes].sort(),
    other: [...other].sort(),
  };
};

// G4: LAYER_ITEM_CONTENT_CHANGE is the one content terminal for all three
// controls (the count event is retired). These are the registered sites; a new
// emitter/subscriber outside these lists stays red (R7).
const CONTENT_EMITTERS = ["core/layer/runtime/contentChange.ts"] as const;
const CONTENT_SUBSCRIBERS = [
  "control/HeatmapControl/render/lifecycle.ts",
  "control/LayerControl/ui/lifecycle.ts",
  "control/LayerControl/ui/overlayPanel/attr.ts",
  "control/LayerControl/ui/overlayPanel/filter.ts",
] as const;
// Every non-emit/non-subscribe reference, with its reason:
//  - const/type.ts declare the event name and payload;
//  - lifecycle passes it as the style scheduler's source tag;
//  - styleBag compares the scheduler box's source.
const CONTENT_OTHER_REFS = [
  "control/LayerControl/ui/lifecycle.ts:scheduleStyleDimApply",
  "control/LayerControl/ui/style/styleBag.ts:non-call",
  "core/event/const.ts:non-call",
  "core/event/type.ts:non-call",
  // The public whitelist freezes an array of event values.
  "core/layer/query/public.ts:freeze",
] as const;
const INVALIDATION_CALLERS = [
  "control/LayerControl/domain/filterHost.ts",
  "control/LayerControl/domain/presence/register.ts",
  "control/LayerControl/ui/style/label.ts",
] as const;

/** Bidirectional set check: both sides must be non-empty, and both the missing
 *  and the extra side are reported (a one-way check is the classic stale pin). */
const setDiff = (
  label: string,
  actual: readonly string[],
  expected: readonly string[],
): string[] => {
  if (actual.length === 0 || expected.length === 0) {
    return [
      `${label}: vacuous scan (actual=${actual.length}, expected=${expected.length})`,
    ];
  }
  return [
    ...expected
      .filter(item => !actual.includes(item))
      .map(item => `${label}: missing ${item}`),
    ...actual
      .filter(item => !expected.includes(item))
      .map(item => `${label}: unexpected ${item}`),
  ];
};

const codeOf = (sources: Record<string, string>, rel: string): string =>
  strip((sources[rel] ?? "").replace(/\r\n/g, "\n"));

/** The content-change boundary as one checker: the narrow terminal event, its
 *  only subscriber, and the dataChanged -> filterHost -> presence chain. */
const contentBoundaryProblems = (sources: Record<string, string>): string[] => {
  const { emits, subscribes, other } = classifyContentChangeRefs(sources);
  const problems = [
    ...setDiff("CONTENT_CHANGE emitter", emits, CONTENT_EMITTERS),
    ...setDiff("CONTENT_CHANGE subscriber", subscribes, CONTENT_SUBSCRIBERS),
    ...setDiff("CONTENT_CHANGE other ref", other, CONTENT_OTHER_REFS),
  ];

  const controller = codeOf(sources, "control/LayerControl/controller.ts");
  const channel = codeOf(sources, "core/layer/runtime/contentChange.ts");
  const invalidateAt = channel.indexOf(
    "(this.invalidate ?? this.fallbackInvalidate)?.(id)",
  );
  const bumpAt = channel.indexOf("revisionStore.bump(layerKeyOf(id), this.map)");
  const publishAt = channel.indexOf("publish(", bumpAt);
  const orderedBoundary =
    /dataChanged\(id: string\): void \{\s*if \(!this\.layerRegistry\.get\(id\)\) return;\s*this\.contentChange\.notify\(id\);\s*\}/.test(
      controller,
    ) &&
    invalidateAt >= 0 &&
    invalidateAt < bumpAt &&
    bumpAt < publishAt;
  if (!orderedBoundary) {
    problems.push(
      "dataChanged is not the registry-gated invalidate -> bump -> publish funnel",
    );
  }

  const host = codeOf(sources, "control/LayerControl/domain/filterHost.ts");
  if (
    !/const contentChanged = \(id: string\): void => \{\s*invalidateFilterLeafSet\(deps\.cache\.invalidate\(id\)\);\s*replay\(id\);\s*\};/.test(
      host,
    )
  ) {
    problems.push(
      "filterHost.contentChanged is not the single snapshot invalidation + replay",
    );
  }

  // Raw text: strip() removes the string literal in `["features"]`.
  const filterCache = (
    sources["control/LayerControl/domain/filterCache.ts"] ?? ""
  ).replace(/\r\n/g, "\n");
  if (
    !/invalidate\(id: string\): LayerFilterFeatures\["features"\] \| undefined \{/.test(
      filterCache,
    )
  ) {
    problems.push("filterCache.invalidate definition missing");
  }
  // The one revision writer is the cache's own invalidation: every reader
  // keys on this number, so a second writer would fork the staleness signal.
  const revisionWriters = Object.keys(sources)
    .filter(rel => /\brow\.revision\s*\+=\s*1/.test(codeOf(sources, rel)))
    .sort();
  problems.push(
    ...setDiff("content revision writer", revisionWriters, [
      "control/LayerControl/domain/filterCache.ts",
    ]),
  );

  const callers = Object.keys(sources)
    .filter(rel =>
      /(?:cache|filterCache)\s*\.\s*invalidate\s*\(/.test(codeOf(sources, rel)),
    )
    .sort();
  problems.push(
    ...setDiff("filter cache invalidation caller", callers, INVALIDATION_CALLERS),
  );
  return problems;
};

describe("content-change boundary", () => {
  const real = realSources();

  it("pins the registered CONTENT_CHANGE emitters/subscribers and one revision chain", () => {
    expect(contentBoundaryProblems(real)).toEqual([]);
  });

  it("kills a second CONTENT_CHANGE emitter (the old guard stays green)", () => {
    const sources = {
      ...real,
      "control/ScaleControl/const.ts":
        "const probe = () => publish(events, EVENTS.LAYER_ITEM_CONTENT_CHANGE, { id });\n",
    };
    expect(findBumps(sources, false)).toEqual([]);
    expect(contentBoundaryProblems(sources)).toContain(
      "CONTENT_CHANGE emitter: unexpected control/ScaleControl/const.ts",
    );
  });

  it("kills a second CONTENT_CHANGE subscriber (the old guard stays green)", () => {
    const sources = {
      ...real,
      "control/ScaleControl/const.ts":
        "const probe = () => events.on(EVENTS.LAYER_ITEM_CONTENT_CHANGE, () => {});\n",
    };
    expect(findBumps(sources, false)).toEqual([]);
    expect(contentBoundaryProblems(sources)).toContain(
      "CONTENT_CHANGE subscriber: unexpected control/ScaleControl/const.ts",
    );
  });

  it("kills a revision write outside the chain (the old guard stays green)", () => {
    const sources = {
      ...real,
      "control/ScaleControl/const.ts":
        "const probe = () => filterCache.invalidate(id);\n",
    };
    expect(findBumps(sources, false)).toEqual([]);
    expect(contentBoundaryProblems(sources)).toContain(
      "filter cache invalidation caller: unexpected control/ScaleControl/const.ts",
    );
  });

  it("rejects a reordered dataChanged boundary", () => {
    const channel = real["core/layer/runtime/contentChange.ts"].replace(/\r\n/g, "\n");
    const reordered = channel.replace(
      "(this.invalidate ?? this.fallbackInvalidate)?.(id);\n    revisionStore.bump(layerKeyOf(id), this.map);",
      "revisionStore.bump(layerKeyOf(id), this.map);\n    (this.invalidate ?? this.fallbackInvalidate)?.(id);",
    );
    expect(reordered).not.toBe(channel);
    const sources = {
      ...real,
      "core/layer/runtime/contentChange.ts": reordered,
    };
    expect(contentBoundaryProblems(sources)).toContain(
      "dataChanged is not the registry-gated invalidate -> bump -> publish funnel",
    );
  });
});
