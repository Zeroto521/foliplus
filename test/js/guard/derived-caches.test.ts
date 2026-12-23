// test/js/guard/derived-caches.test.ts - the six declared derived caches keep
// every write inside its declared funnel and exactly one invalidation source;
// a terminal event channel fed by one of them keeps a registered consumer.
import {
  DERIVED_CACHES,
  DERIVED_EVENT_CHANNELS,
  EVENT,
  type InvalidationSite,
  cacheWriteProblems,
  cacheWriteSites,
  collectCacheWrites,
  derivedCacheProblems,
  eventChannelProblems,
  invalidationSiteProblems,
} from "./shared/derivedCaches.js";
import { productionSources } from "./shared/source-scan.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const read = (rel: string): string => readFileSync(join(ROOT, rel), "utf8");

const declOf = (name: string) => {
  const decl = DERIVED_CACHES.find(d => d.name === name);
  if (!decl) throw new Error(`no derived cache declaration named ${name}`);
  return decl;
};

const withoutLine = (src: string, needle: string): string =>
  src
    .split("\n")
    .filter(line => !line.includes(needle))
    .join("\n");

describe("derived cache registry", () => {
  it("declares each cache once, with an invalidation", () => {
    expect(DERIVED_CACHES).toHaveLength(6);
    expect(new Set(DERIVED_CACHES.map(d => d.name)).size).toBe(DERIVED_CACHES.length);
    for (const decl of DERIVED_CACHES) expect(decl.invalidation).toBeDefined();
  });

  it("scans the production tree, not an empty walk", () => {
    expect(collectCacheWrites(ROOT).length).toBeGreaterThan(0);
  }, 60_000);

  it("keeps every write inside a declared funnel and every invalidation single", () => {
    expect(derivedCacheProblems(ROOT)).toEqual([]);
  }, 60_000);

  it("keeps every declared event channel registered with a consumer", () => {
    expect(
      eventChannelProblems(Object.fromEntries(productionSources(ROOT)), read(EVENT)),
    ).toEqual([]);
    expect(DERIVED_EVENT_CHANNELS.length).toBeGreaterThan(0);
  }, 60_000);
});

describe("R5 unregistered write point", () => {
  it("flags a write outside the declared funnels and accepts the declared ones", () => {
    const decl = declOf("countCache");
    const file = decl.writes[0].file;
    const src = [
      "const countCache = new Map<number, number>();",
      "const getFeatureCount = (): void => { countCache.set(1, 1); };",
      "const forgetCount = (): void => { countCache.delete(1); };",
      "const invalidateType = (): void => { countCache.delete(1); };",
      "const stray = (): void => { countCache.set(2, 2); };",
    ].join("\n");
    const sites = cacheWriteSites(file, src, ["countCache"]);
    expect(sites.map(s => s.enclosing)).toEqual([
      "getFeatureCount",
      "forgetCount",
      "invalidateType",
      "stray",
    ]);
    expect(cacheWriteProblems(decl, sites)).toContainEqual(
      expect.stringContaining("unregistered write point"),
    );
    const clean = cacheWriteSites(
      file,
      [
        "const countCache = new Map();",
        "const getFeatureCount = () => { countCache.set(1, 1); };",
        "const forgetCount = () => { countCache.delete(1); };",
        "const invalidateType = () => { countCache.delete(1); };",
      ].join("\n"),
      ["countCache"],
    );
    expect(cacheWriteProblems(decl, clean)).toEqual([]);
  });

  it("flags a declared funnel that stopped writing", () => {
    const decl = declOf("canvasAlpha");
    const file = decl.writes[0].file;
    const sites = cacheWriteSites(
      file,
      "const layerAlphas = new WeakMap(); function other() { layerAlphas.set(1, 1); }",
      ["layerAlphas"],
    );
    expect(cacheWriteProblems(decl, sites)).toEqual(
      expect.arrayContaining([
        expect.stringContaining("declared funnel setLayerAlpha"),
        expect.stringContaining("unregistered write point"),
      ]),
    );
  });
});

describe("R6 second invalidation source", () => {
  const site: InvalidationSite = {
    file: "foliplus/js/core/layer/runtime/pane.ts",
    expr: "this.generation++",
    owners: ["invalidateDiscovery"],
  };

  it("accepts exactly one occurrence per owner", () => {
    const src =
      "class P { private invalidateDiscovery(): void { this.generation++; } }";
    expect(invalidationSiteProblems(src, site)).toEqual([]);
  });

  it("flags a second source and a missing owner occurrence", () => {
    const second =
      "class P { private invalidateDiscovery(): void { this.generation++; } pinTree(): void { this.generation++; } }";
    const problems = invalidationSiteProblems(second, site);
    expect(problems).toContainEqual(
      expect.stringContaining("second invalidation source"),
    );
    expect(
      invalidationSiteProblems(withoutLine(second, "invalidateDiscovery"), site),
    ).toContainEqual(expect.stringContaining("expected exactly 1"));
  });
});

describe("R7 content-change channel without a consumer", () => {
  const eventSource = read(EVENT);

  it("flags an unregistered consumerless channel", () => {
    expect(
      eventChannelProblems({ "foliplus/js/x.ts": "// no subscription" }, eventSource),
    ).toContainEqual(expect.stringContaining("no internal consumer"));
  });

  it("accepts a live subscriber or an external-only registration with a reason", () => {
    const subscriber = {
      "foliplus/js/x.ts": "bus.on(EVENTS.LAYER_CONTENT_CHANGED, () => {});",
    };
    expect(eventChannelProblems(subscriber, eventSource)).toEqual([]);
    expect(
      eventChannelProblems({ "foliplus/js/x.ts": "" }, eventSource, [
        {
          event: "LAYER_CONTENT_CHANGED",
          externalOnly: { reason: "the host page consumes it" },
        },
      ]),
    ).toEqual([]);
    expect(
      eventChannelProblems({ "foliplus/js/x.ts": "" }, eventSource, [
        { event: "LAYER_CONTENT_CHANGED", externalOnly: { reason: " " } },
      ]),
    ).toContainEqual(expect.stringContaining("needs a reason"));
  });

  it("flags a channel that left the event vocabulary", () => {
    expect(eventChannelProblems({}, "const EVENTS = {};")).toContainEqual(
      expect.stringContaining("not a member of the EVENTS vocabulary"),
    );
  });
});
