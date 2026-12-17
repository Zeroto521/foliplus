// test/js/guard/layerapi-sunset - the G5 DOM surface allowance, its horizons
// and the reason policy. Split by aspect from layerapi-contract: the contract
// guard owns the facade and the documented surface, this one owns what the
// export snapshot may expose and when each allowance expires.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = resolve(".");
const PUBLIC = "foliplus/js/core/layer/query/public.ts";
const QTYPE = "foliplus/js/core/layer/query/type.ts";
const DOC = "doc/source/guide/layer-api.md";
const read = (rel: string): string => readFileSync(resolve(ROOT, rel), "utf8");

const publicInterfaceNames = (src: string): string[] => {
  const sf = parse(QTYPE, src);
  const names: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isInterfaceDeclaration(node) && node.name.text === "LayerAPI") {
      for (const member of node.members) {
        const name = member.name?.getText(sf);
        if (name) names.push(name);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return names.sort();
};
const parse = (file: string, src: string): ts.SourceFile =>
  ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

const isG5Token = (text: string): boolean =>
  text.endsWith("Element") ||
  (text.startsWith("L.") && text !== "L.Marker" && text !== "L.CircleMarker");

type G5Hit = { context: string; text: string; token: string };

/** Every DOM/Leaflet type token in the public type file, with the declaration
 *  (and LayerAPI member) that owns it. AST-based, so comments cannot satisfy or
 *  trip it. */
const g5Hits = (src: string, file: string = QTYPE): G5Hit[] => {
  const sf = parse(file, src);
  const hits: G5Hit[] = [];
  const collect = (node: ts.Node, context: string, text: string): void => {
    if (ts.isTypeReferenceNode(node)) {
      const token = node.typeName.getText(sf);
      if (isG5Token(token)) hits.push({ context, text, token });
    }
    ts.forEachChild(node, child => collect(child, context, text));
  };
  const visit = (node: ts.Node): void => {
    if (ts.isInterfaceDeclaration(node)) {
      for (const member of node.members) {
        const memberName = member.name?.getText(sf) ?? "(anonymous)";
        collect(member, `${node.name.text}.${memberName}`, member.getText(sf));
      }
      return;
    }
    if (ts.isTypeAliasDeclaration(node)) {
      collect(node, node.name.text, node.getText(sf));
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
};

/** The retired horizon: it belongs to G5_RETIRED, never to a live allowance. */
const G5_SUNSET = "v1.1";
/** The live horizon: it removes the DOM-bearing fields the v3 export snapshot
 *  deliberately exposes. */
const G5_NEW_SUNSET = "v2.0";
/** The horizons this policy knows, declared and never derived: a derived set
 *  would make the unknown-horizon check unreachable. */
const G5_SUNSETS = [G5_SUNSET, G5_NEW_SUNSET] as const;
/** Horizons whose allowances have been removed: v6 replaced the export
 *  snapshot with pure facts, so the v2.0 DOM allowance is gone. The horizon
 *  stays declared as history - a future allowance must still use a known one. */
const G5_RETIRED_HORIZONS = [G5_NEW_SUNSET] as const;

/** A horizon is a tag: v<major>.<minor>. */
const G5_HORIZON_TAG = /^v\d+\.\d+$/;
/** A reason must justify, not gesture: the live reasons are about 90 chars. */
const G5_REASON_MIN = 60;
const G5_REASON_WORDS = 6;
const G5_REASON_CARD = /#[1-9]\d*/;
const G5_REASON_PLACEHOLDER = /\b(todo|tbd|fixme|later|temporary|n\/a|xxx+)\b/i;

/** Declared horizons against the ones the tables use, both directions, plus
 *  the tag shape. Declared is a policy input, so an unused or undeclared
 *  horizon is a problem, not a silently accepted value. */
const horizonProblems = (
  declared: readonly string[] = G5_SUNSETS,
  used: readonly string[] = [...G5_ALLOWLIST, ...G5_RETIRED].map(e => e.sunset),
): string[] => {
  const problems: string[] = [];
  const usedSet = new Set(used);
  const declaredSet = new Set(declared);
  for (const horizon of declared) {
    if (!G5_HORIZON_TAG.test(horizon)) problems.push(`${horizon}: not a horizon tag`);
    if (!usedSet.has(horizon)) problems.push(`${horizon}: horizon is decorative`);
  }
  for (const horizon of usedSet) {
    if (!declaredSet.has(horizon)) problems.push(`${horizon}: horizon not declared`);
  }
  return problems;
};

/** One entry-level horizon problem, or null: unknown first, then the
 *  retired-only rule, then the live rule. */
const entryHorizonProblem = (entry: G5Allowance, retired: boolean): string | null => {
  const where = `${entry.context}:${entry.token}`;
  if (!(G5_SUNSETS as readonly string[]).includes(entry.sunset)) {
    return `${where}: unknown sunset ${entry.sunset}`;
  }
  if (retired) {
    return entry.sunset === G5_SUNSET
      ? null
      : `${where}: a retired token must sunset at ${G5_SUNSET}`;
  }
  return entry.sunset === G5_SUNSET
    ? `${where}: a live exemption may not sunset at ${G5_SUNSET}`
    : null;
};

/** A reason is prose with an accountable owner, not padding. */
const reasonProblems = (where: string, reason: string | undefined): string[] => {
  const text = (reason ?? "").trim();
  const problems: string[] = [];
  if (text.length < G5_REASON_MIN) {
    problems.push(`${where}: reason is shorter than ${G5_REASON_MIN}`);
  }
  if (text.split(/\s+/).filter(Boolean).length < G5_REASON_WORDS) {
    problems.push(`${where}: reason is not a sentence`);
  }
  if (!G5_REASON_CARD.test(text)) {
    problems.push(`${where}: reason names no card (#<number>)`);
  }
  if (G5_REASON_PLACEHOLDER.test(text)) {
    problems.push(`${where}: reason is a placeholder`);
  }
  return problems;
};

/** Policy for one allowance table: horizons first (set, entry, retired), then
 *  a reason only for a legal, non-retired horizon. Runtime validation, not a
 *  discriminated union, so a RED case can inject an unknown horizon without
 *  a type assertion. */
const sunsetProblems = (
  allowlist: readonly G5Allowance[] = G5_ALLOWLIST,
  retired: readonly G5Allowance[] = G5_RETIRED,
): string[] => {
  const problems = [
    ...horizonProblems(
      G5_SUNSETS,
      [...allowlist, ...retired].map(e => e.sunset).concat(G5_RETIRED_HORIZONS),
    ),
  ];
  for (const entry of allowlist) {
    const horizon = entryHorizonProblem(entry, false);
    if (horizon) {
      problems.push(horizon);
    } else {
      problems.push(...reasonProblems(`${entry.context}:${entry.token}`, entry.reason));
    }
  }
  for (const entry of retired) {
    const horizon = entryHorizonProblem(entry, true);
    if (horizon) problems.push(horizon);
  }
  return problems;
};

type G5Allowance = { context: string; token: string; sunset: string; reason?: string };

/** Live exemptions. Empty in v6: the export snapshot's carrier/canvas were the
 *  last ones and are now pure facts. A stale exemption is a failure. */
const G5_ALLOWLIST: readonly G5Allowance[] = [];

/** The two pre-#2080 entries, kept as retirement proof: re-adding either to the
 *  live list must be rejected as stale. */
const G5_RETIRED: readonly G5Allowance[] = [
  { context: "LayerAPI.registerLayer", token: "HTMLElement", sunset: G5_SUNSET },
  { context: "LayerAPI.getLayerPanes", token: "L.Layer", sunset: G5_SUNSET },
];

/** Exemptions that no longer match a token: pointing at a deleted line is RED. */
const staleG5 = (
  hits: readonly G5Hit[],
  allowlist: readonly G5Allowance[] = G5_ALLOWLIST,
): string[] =>
  allowlist
    .filter(
      entry =>
        !hits.some(hit => hit.context === entry.context && hit.token === entry.token),
    )
    .map(entry => `${entry.context}:${entry.token} (sunset ${entry.sunset})`);

describe("G5 public DOM surface", () => {
  it("names the bump rules in the guide", () => {
    expect(read(DOC)).toContain("## When the API version bumps");
  });
  it("keeps the public face to the sunset allowlist", () => {
    const hits = [...g5Hits(read(QTYPE), QTYPE), ...g5Hits(read(PUBLIC), PUBLIC)];
    // Prove the scan read real sources before trusting an empty result.
    expect(publicInterfaceNames(read(QTYPE)).length).toBeGreaterThan(20);
    expect(read(PUBLIC)).toContain("LAYER_API_CAPABILITIES");
    expect(hits.map(hit => `${hit.context}:${hit.token}`).sort()).toEqual(
      G5_ALLOWLIST.map(entry => `${entry.context}:${entry.token}`).sort(),
    );
    // No live allowance remains; exercise the horizon/reason mechanism with a
    // synthetic entry so its teeth stay proven.
    const live: G5Allowance = {
      context: "LayerAPI.view",
      token: "LayerView",
      sunset: G5_NEW_SUNSET,
      reason: "synthetic live allowance for the horizon checks (#1776)",
    };
    const where = `${live.context}:${live.token}`;
    const one = (patch: Partial<G5Allowance>): G5Allowance[] => [{ ...live, ...patch }];

    // H3-H5: the declared horizon set is closed, not decorative and a tag.
    expect(horizonProblems([...G5_SUNSETS, "v3.0"])).toContain(
      "v3.0: horizon is decorative",
    );
    expect(horizonProblems(G5_SUNSETS, [...G5_SUNSETS, "v9.9"])).toContain(
      "v9.9: horizon not declared",
    );
    expect(horizonProblems(["1.1"])).toContain("1.1: not a horizon tag");

    // H1/H2/H6: entry-level horizon rules; an unknown horizon demands no reason.
    expect(sunsetProblems(one({ sunset: G5_SUNSET }))).toContain(
      `${where}: a live exemption may not sunset at ${G5_SUNSET}`,
    );
    const unknown = sunsetProblems(one({ sunset: "v9.9" }));
    expect(unknown).toContain(`${where}: unknown sunset v9.9`);
    expect(unknown.filter(problem => problem.includes("reason"))).toEqual([]);
    expect(
      sunsetProblems(G5_ALLOWLIST, [{ ...G5_RETIRED[0], sunset: G5_NEW_SUNSET }]),
    ).toContain(
      `${G5_RETIRED[0].context}:${G5_RETIRED[0].token}: a retired token must sunset at ${G5_SUNSET}`,
    );

    // R1-R4: one reason problem each.
    expect(sunsetProblems(one({ reason: undefined }))).toContain(
      `${where}: reason is shorter than ${G5_REASON_MIN}`,
    );
    expect(sunsetProblems(one({ reason: "a".repeat(60) }))).toContain(
      `${where}: reason is not a sentence`,
    );
    expect(sunsetProblems(one({ reason: "word ".repeat(13).trim() }))).toContain(
      `${where}: reason names no card (#<number>)`,
    );
    expect(
      sunsetProblems(one({ reason: `TODO later (#1) ${"x ".repeat(10)}` })),
    ).toContain(`${where}: reason is a placeholder`);

    // P1: the policy is clean on the real tables, and retired-only holds.
    expect(sunsetProblems(G5_ALLOWLIST, G5_RETIRED)).toEqual([]);
    expect(G5_ALLOWLIST.every(e => e.sunset !== G5_SUNSET)).toBe(true);
    expect(G5_RETIRED.every(e => e.sunset === G5_SUNSET)).toBe(true);
    expect(staleG5(hits)).toEqual([]);
  });

  it("turns RED on an allowlist entry whose token is gone", () => {
    expect(staleG5([], G5_RETIRED)).toEqual([
      "LayerAPI.registerLayer:HTMLElement (sunset v1.1)",
      "LayerAPI.getLayerPanes:L.Layer (sunset v1.1)",
    ]);
  });

  it("turns RED on a DOM or Leaflet token", () => {
    const inject = (member: string) =>
      read(QTYPE).replace("  view(): LayerView;", `  view(): LayerView;\n${member}`);
    const contexts = (src: string) =>
      g5Hits(src).map(hit => `${hit.context}:${hit.token}`);

    const dom = inject("  probeDom(el: HTMLElement): void;");
    expect(dom).not.toBe(read(QTYPE));
    expect(contexts(dom)).toContain("LayerAPI.probeDom:HTMLElement");

    const canvas = inject("  probeCanvas(el: HTMLCanvasElement): void;");
    expect(contexts(canvas)).toContain("LayerAPI.probeCanvas:HTMLCanvasElement");

    const leaflet = inject("  probeLayer(l: L.Layer): void;");
    expect(contexts(leaflet)).toContain("LayerAPI.probeLayer:L.Layer");
  });
});
