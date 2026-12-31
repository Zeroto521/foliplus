// test/js/guard/platform-vocabulary.test — the platform tier keeps no product
// or cross-control vocabulary in its content.
//
// platform is the host-primitive tier (DOM, storage, fetch, locale, cssvar,
// rafLoop, fullscreen, icon, format): a layer may import itself and the layers
// below it, never the ones above, and platform is the bottom tier. The
// import-boundary guard polices platform import EDGES (#platform/ only, plus a
// type-only #foliplus/config-schema contract); this guard polices platform
// CONTENT so a product name cannot leak into a host primitive through an
// identifier or string that is not an import.
//
// The forbidden set is the exact product/cross-control vocabulary: control
// class names, the layer API, the lifecycle/registry API and the event
// vocabulary. Generic words are deliberately excluded because they are
// legitimate in platform: `foliplus` is the public namespace (window.foliplus,
// foliplus_ storage keys, --foliplus-* custom properties, .foliplus-* classes),
// `layer`/`control` are English (and `isNativeControl` is a host primitive),
// and `Cache-Control` is an HTTP header.
//
// Comments are masked so documentation naming a consumer (for example
// "imported by SearchControl") is not a violation; only real code counts.
import { maskComments, sourcesUnder } from "./kit/sourceScan.js";
import { describe, expect, it } from "vitest";

const REPO_ROOT = process.cwd();
const PLATFORM_DIR = "foliplus/js/platform";

/** The exact product/cross-control vocabulary a host primitive must not name.
 *  Each term is a complete product entity; the reason says which layer owns it.
 *  A new control or product API must be added here when it is introduced, so a
 *  platform reference cannot appear silently. */
const PLATFORM_FORBIDDEN_TERMS: ReadonlyArray<{ term: string; reason: string }> = [
  { term: "LayerControl", reason: "control class name (product entity)" },
  { term: "HeatmapControl", reason: "control class name (product entity)" },
  { term: "MeasureControl", reason: "control class name (product entity)" },
  { term: "ExportControl", reason: "control class name (product entity)" },
  { term: "SearchControl", reason: "control class name (product entity)" },
  { term: "FullscreenControl", reason: "control class name (product entity)" },
  { term: "LocateControl", reason: "control class name (product entity)" },
  { term: "ScaleControl", reason: "control class name (product entity)" },
  { term: "LayerAPI", reason: "public layer API type (product surface)" },
  { term: "LayerApi", reason: "public layer API type (product surface)" },
  { term: "layerApi", reason: "public layer API instance (product surface)" },
  { term: "BaseControl", reason: "control base class (lifecycle)" },
  { term: "defineControl", reason: "control definition API (lifecycle)" },
  { term: "registerOwner", reason: "event owner registration API" },
  { term: "ownerEvents", reason: "event owner claim vocabulary" },
  { term: "EVENTS", reason: "product event dictionary" },
  { term: "EVENT_ORIGIN", reason: "product event origin vocabulary" },
  { term: "EVENT_POLICY", reason: "product event policy vocabulary" },
  { term: "ControlIdentity", reason: "control identity type" },
];

/** One product-name mention: repo-relative file + the term. */
type Hit = { readonly file: string; readonly term: string };

/** The product-name mentions in one source (comments masked). Pure so the RED
 *  controls can inject a synthetic platform file. */
const hitsIn = (src: string, file: string): Hit[] => {
  const code = maskComments(src);
  const hits: Hit[] = [];
  for (const { term } of PLATFORM_FORBIDDEN_TERMS) {
    if (new RegExp(`\\b${term}\\b`).test(code)) hits.push({ file, term });
  }
  return hits;
};

/** Every product-name hit in every platform source (real scan). */
const platformHits = (): Hit[] => {
  const sources = sourcesUnder(REPO_ROOT, PLATFORM_DIR);
  const hits: Hit[] = [];
  for (const [file, src] of sources) {
    hits.push(...hitsIn(src, file));
  }
  return hits;
};

/** Exact, reasoned allowlist for a legitimate product-name mention in platform.
 *  Empty at origin/main: the real scan is zero-hit. A new mention is a reviewed
 *  decision, and a stale entry (no matching hit) is a guard failure. */
const ALLOWLIST: ReadonlyArray<{
  file: string;
  term: string;
  reason: string;
}> = [];

/** Every disagreement between the hits and the allowlist: an unlisted hit
 *  (product name leaked into platform), an allowlist entry with no hit (stale)
 *  or a thin reason. The stale branch is what makes the allowlist shrink-only. */
const allowlistProblems = (
  hits: readonly Hit[],
  allowlist: ReadonlyArray<{ file: string; term: string; reason: string }>,
): string[] => {
  const problems: string[] = [];
  const key = (h: { file: string; term: string }): string => `${h.file}:${h.term}`;
  const listed = new Set(allowlist.map(key));
  for (const entry of allowlist) {
    if (!entry.reason.trim()) problems.push(`${key(entry)}: empty allowlist reason`);
    if (!hits.some(h => key(h) === key(entry))) {
      problems.push(`${key(entry)}: stale allowlist entry (no product term remains)`);
    }
  }
  for (const hit of hits) {
    if (!listed.has(key(hit))) {
      problems.push(`${hit.file}: platform names product term ${hit.term}`);
    }
  }
  return problems;
};

describe("platform vocabulary guard", () => {
  it("really scans the platform tree", () => {
    const sources = sourcesUnder(REPO_ROOT, PLATFORM_DIR);
    expect(sources.size).toBeGreaterThan(20);
    expect(sources.has("foliplus/js/platform/dom.ts")).toBe(true);
    expect(sources.has("foliplus/js/platform/storage.ts")).toBe(true);
  });

  it("keeps every platform module free of product vocabulary", () => {
    const hits = platformHits();
    expect(allowlistProblems(hits, ALLOWLIST)).toEqual([]);
  });

  it("goes RED on a product name in a platform module (injected)", () => {
    expect(
      hitsIn("export const x = HeatmapControl;", "Probe.ts").map(h => h.term),
    ).toContain("HeatmapControl");
    expect(
      hitsIn("map.foliplus.layerApi.layers", "Probe.ts").map(h => h.term),
    ).toContain("layerApi");
    expect(
      hitsIn('import { EVENTS } from "#core/event/index.js";', "Probe.ts").map(
        h => h.term,
      ),
    ).toContain("EVENTS");
  });

  it("goes RED on an unlisted product term but is green once allowlisted", () => {
    const hit: Hit = { file: "foliplus/js/platform/probe.ts", term: "LayerControl" };
    expect(allowlistProblems([hit], [])).toEqual([
      "foliplus/js/platform/probe.ts: platform names product term LayerControl",
    ]);
    expect(
      allowlistProblems(
        [hit],
        [{ file: hit.file, term: hit.term, reason: "a reason that survives the gate" }],
      ),
    ).toEqual([]);
  });

  it("goes RED on a stale or thin allowlist entry", () => {
    const problems = allowlistProblems(
      [],
      [{ file: "foliplus/js/platform/gone.ts", term: "LayerControl", reason: "r" }],
    );
    expect(
      problems.some(p =>
        p.startsWith("foliplus/js/platform/gone.ts:LayerControl: stale"),
      ),
    ).toBe(true);
    expect(
      allowlistProblems(
        [{ file: "foliplus/js/platform/probe.ts", term: "LayerControl" }],
        [{ file: "foliplus/js/platform/probe.ts", term: "LayerControl", reason: "" }],
      ),
    ).toContain("foliplus/js/platform/probe.ts:LayerControl: empty allowlist reason");
  });

  it("excludes the namespace and generic words that are legitimate in platform", () => {
    const source = [
      "const ns = window.foliplus;",
      "const key = `foliplus_${suffix}_${id}`;",
      'const prop = "--foliplus-heatmap-label-color";',
      'const klass = "foliplus-popup-content";',
      'import type { NumberStyle } from "#foliplus/config-schema.js";',
      "const layer = layers[0];",
      "const control = isNativeControl(el);",
      'const header = "Cache-Control";',
    ].join("\n");
    expect(hitsIn(source, "Probe.ts")).toEqual([]);
  });
});
