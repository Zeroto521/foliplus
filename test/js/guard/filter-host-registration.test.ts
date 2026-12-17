// test/js/guard/filter-host-registration - every filter host registers through
// the documented paths, and the sub-contract lists them.
//
// `map.foliplus.filterStore` is the per-map filter host registry. A surface
// registers a host for one (layerId, source) pair either through the public
// LayerAPI.registerHost funnel or through the store the controller owns. This
// guard keeps that set exact: a new direct registration must be declared here
// with its reason, and a row that stops hitting is stale.
//
// The same file pins the `ensureFilterStore(` entry points: the full store is a
// documented internal sub-contract (layer-api.md "Filter sub-contract"), so a
// new direct user must be a reviewed row, not an accident.
import { walkFiles } from "./shared/source-scan.js";
import { codeOnly } from "./shared/vocabulary-scan.js";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const JS_ROOT = resolve(ROOT, "foliplus", "js");
const DOC = resolve(ROOT, "doc", "source", "guide", "layer-api.md");

/** One registration call site, in either the required or the optional form
 *  (`registerHost(` and `registerHost?.(`). */
const REGISTER = /\.registerHost(?:\?\.)?\(/g;
const UNREGISTER = /\.unregisterHost(?:\?\.)?\(/g;

const productionSources = (): Map<string, string> => {
  const out = new Map<string, string>();
  for (const file of walkFiles(JS_ROOT, { extensions: [".ts"] })) {
    out.set(relative(ROOT, file).replace(/\\/g, "/"), readFileSync(file, "utf8"));
  }
  return out;
};

interface HostCalls {
  register: number;
  unregister: number;
}

const hostCalls = (sources: ReadonlyMap<string, string>): Map<string, HostCalls> => {
  const out = new Map<string, HostCalls>();
  for (const [file, src] of sources) {
    const code = codeOnly(src);
    const register = [...code.matchAll(REGISTER)].length;
    const unregister = [...code.matchAll(UNREGISTER)].length;
    if (register + unregister > 0) out.set(file, { register, unregister });
  }
  return out;
};

/** The reviewed call sites: file -> exact counts and why the call is direct. */
const ALLOWED: Readonly<Record<string, HostCalls & { reason: string }>> = {
  "foliplus/js/control/HeatmapControl/scan/filter.ts": {
    register: 2,
    unregister: 1,
    reason:
      "the heatmap registers its host through LayerAPI when mounted and falls back to the store it owns; one idempotent unregister",
  },
  "foliplus/js/control/LayerControl/controller.ts": {
    register: 2,
    unregister: 1,
    reason:
      "the public registerHost funnel delegates to the per-map store, and the controller's own unregister closes it",
  },
  "foliplus/js/control/LayerControl/domain/filterHost.ts": {
    register: 1,
    unregister: 0,
    reason:
      "the generic filter host is registered by the controller's filter domain; its release goes through the controller",
  },
  "foliplus/js/control/MeasureControl/manager/index.ts": {
    register: 2,
    unregister: 1,
    reason:
      "the measure manager registers its host through LayerAPI when mounted and falls back to the store it owns; one idempotent unregister",
  },
};

const registrationProblems = (
  hits: ReadonlyMap<string, HostCalls>,
  allowed: Readonly<Record<string, HostCalls>>,
): string[] => {
  const problems: string[] = [];
  for (const [file, calls] of hits) {
    const row = allowed[file];
    if (!row) {
      problems.push(
        `${file}: ${calls.register}/${calls.unregister} undeclared host registration(s) - use the documented funnel or declare it`,
      );
      continue;
    }
    if (row.register !== calls.register || row.unregister !== calls.unregister) {
      problems.push(
        `${file}: expected ${row.register}/${row.unregister} register/unregister, found ${calls.register}/${calls.unregister}`,
      );
    }
  }
  return problems;
};

const staleRows = (
  hits: ReadonlyMap<string, HostCalls>,
  allowed: Readonly<Record<string, HostCalls>>,
): string[] => Object.keys(allowed).filter(file => !hits.has(file));

/** Aliased forms of the registration entry: destructuring or a stored method.
 *  `hostCalls` counts member calls; an alias would otherwise escape it. */
const ALIAS_PATTERNS = [
  /\b(?:const|let|var)\s*\{[^}\n]*\b(registerHost|unregisterHost)\b[^}\n]*\}\s*=/g,
  // A stored method (`const reg = store.registerHost`), not a call result:
  // `registerHost(` / `registerHost?.(` is already counted by hostCalls.
  /\b(?:const|let|var)\s+\w+\s*=\s*[^;\n]*\.(registerHost|unregisterHost)\b(?!\s*[?.]*\s*\()/g,
] as const;

const aliasHits = (sources: ReadonlyMap<string, string>): string[] => {
  const out: string[] = [];
  for (const [file, src] of sources) {
    const code = codeOnly(src);
    for (const pattern of ALIAS_PATTERNS) {
      for (const match of code.matchAll(pattern)) {
        out.push(`${file}: aliased ${match[1]}`);
      }
    }
  }
  return out;
};

/** Reviewed alias rows. Empty today: no production alias exists. */
const ALIASED_ALLOWED: Readonly<Record<string, string>> = {};

const aliasProblems = (
  hits: readonly string[],
  allowed: Readonly<Record<string, string>>,
): string[] => [
  ...hits.filter(hit => !(hit in allowed)).map(hit => `${hit}: undeclared alias`),
  ...Object.keys(allowed)
    .filter(hit => !hits.includes(hit))
    .map(hit => `${hit}: stale alias allowance`),
];

/** The first-party entry to the full store (`map.foliplus.filterStore` is the
 *  read-only face). Counted over production sources only: test fixtures call
 *  this freely and are not part of the shipped surface. */
const ENSURE_STORE = /ensureFilterStore\s*\(/g;

interface StoreRow {
  count: number;
  reason: string;
}

/** The reviewed `ensureFilterStore(` sites: one per first-party owner, with
 *  the current line as a hint and why it needs the full write face. */
const ALLOWED_STORES: Readonly<Record<string, StoreRow>> = {
  "foliplus/js/control/LayerControl/controller.ts": {
    count: 1,
    reason:
      "controller.ts:539 binds the store with the order-doc adapter - the one persistence owner",
  },
  "foliplus/js/control/HeatmapControl/render/init.ts": {
    count: 1,
    reason:
      "render/init.ts:195 takes the store for its own host/reset/revalidate write face",
  },
  "foliplus/js/control/MeasureControl/manager/index.ts": {
    count: 1,
    reason:
      "manager/index.ts:337 takes the store for its own host/declaration write face",
  },
};

const storeCalls = (sources: ReadonlyMap<string, string>): Map<string, number> => {
  const out = new Map<string, number>();
  for (const [file, src] of sources) {
    const count = [...codeOnly(src).matchAll(ENSURE_STORE)].length;
    if (count > 0) out.set(file, count);
  }
  return out;
};

const storeProblems = (
  hits: ReadonlyMap<string, number>,
  allowed: Readonly<Record<string, StoreRow>>,
): string[] => {
  const problems: string[] = [];
  for (const [file, count] of hits) {
    const row = allowed[file];
    if (!row) {
      problems.push(`${file}: ${count} undeclared ensureFilterStore call(s)`);
    } else if (row.count !== count) {
      problems.push(`${file}: expected ${row.count} ensureFilterStore, found ${count}`);
    }
  }
  for (const file of Object.keys(allowed)) {
    if (!hits.has(file)) problems.push(`${file}: stale ensureFilterStore row`);
  }
  return problems;
};

/** Control families named by the reviewed host rows. */
const allowedFamilies = (allowed: Readonly<Record<string, HostCalls>>): string[] =>
  [
    ...new Set(
      Object.keys(allowed)
        .map(file => /control\/([A-Za-z0-9]+)\//.exec(file)?.[1])
        .filter((name): name is string => Boolean(name)),
    ),
  ].sort();

/** The sub-contract must document the store, its registration entry and every
 *  control family that owns a reviewed direct registration. */
const docProblems = (
  doc: string,
  allowed: Readonly<Record<string, HostCalls>> = ALLOWED,
): string[] => {
  const problems: string[] = [];
  const subContract = /## Filter sub-contract([\s\S]*?)(?:\n## |$)/.exec(doc);
  if (!subContract) return ["layer-api.md: the Filter sub-contract section is gone"];
  const body = subContract[1];
  for (const token of ["filterStore", "registerHost", "ensureFilterStore"]) {
    if (!body.includes(token)) {
      problems.push(`layer-api.md: the sub-contract no longer names ${token}`);
    }
  }
  for (const family of allowedFamilies(allowed)) {
    // The prose names the control by its short name ("Heatmap"), the row by its
    // directory ("HeatmapControl"); accept either so the check is about the
    // owner being documented, not about the suffix.
    const short = family.endsWith("Control")
      ? family.slice(0, -"Control".length)
      : family;
    if (!body.includes(family) && !body.includes(short)) {
      problems.push(`layer-api.md: the sub-contract does not name ${family}`);
    }
  }
  return problems;
};

describe("filter host registration has one declared set", () => {
  const sources = productionSources();
  const hits = hostCalls(sources);
  const storeHits = storeCalls(sources);
  const doc = readFileSync(DOC, "utf8");

  it("scans the whole production tree", () => {
    expect(sources.size).toBeGreaterThan(300);
    expect(hits.size).toBeGreaterThan(0);
  });

  it("declares every host registration with exact counts", () => {
    expect(registrationProblems(hits, ALLOWED)).toEqual([]);
  });

  it("keeps no stale registration row", () => {
    expect(staleRows(hits, ALLOWED)).toEqual([]);
    for (const row of Object.values(ALLOWED)) {
      expect(row.reason.length).toBeGreaterThan(20);
    }
  });

  it("documents the registration entry in the filter sub-contract", () => {
    expect(docProblems(doc)).toEqual([]);
    const wider = {
      ...ALLOWED,
      "foliplus/js/control/GhostControl/fake.ts": {
        register: 1,
        unregister: 0,
        reason: "a reviewed direct registration that is long enough to pass",
      },
    };
    expect(docProblems(doc, wider)).toContain(
      "layer-api.md: the sub-contract does not name GhostControl",
    );
  });

  it("catches an aliased registration entry, not only a member call", () => {
    expect(aliasProblems(aliasHits(sources), ALIASED_ALLOWED)).toEqual([]);
    const injected = new Map([
      [
        "foliplus/js/control/LayerControl/ui/fake-alias.ts",
        "const { registerHost } = store;\nregisterHost(1);",
      ],
    ]);
    expect(aliasHits(injected)).toEqual([
      "foliplus/js/control/LayerControl/ui/fake-alias.ts: aliased registerHost",
    ]);
    expect(aliasProblems(aliasHits(injected), ALIASED_ALLOWED)).not.toEqual([]);
  });

  it("catches a stored registerHost method, not only destructuring", () => {
    const injected = new Map([
      [
        "foliplus/js/control/LayerControl/ui/fake-stored.ts",
        "const reg = store.registerHost;",
      ],
    ]);
    expect(aliasHits(injected)).toEqual([
      "foliplus/js/control/LayerControl/ui/fake-stored.ts: aliased registerHost",
    ]);
  });

  it("keeps a reviewed alias allowance honest (stale allowance is RED)", () => {
    const hit = "foliplus/js/control/LayerControl/ui/fake.ts: aliased registerHost";
    expect(aliasProblems([hit], { [hit]: "reviewed" })).toEqual([]);
    expect(aliasProblems([], { [hit]: "reviewed" })).toEqual([
      `${hit}: stale alias allowance`,
    ]);
  });

  it("has teeth: an undeclared registration, a count drift and a stale row are RED", () => {
    const injected = new Map(sources);
    injected.set(
      "foliplus/js/control/LayerControl/ui/fake.ts",
      "const wire = () => host.registerHost(1);",
    );
    expect(registrationProblems(hostCalls(injected), ALLOWED)).not.toEqual([]);

    const first = [...hits.keys()][0];
    const grown = new Map(sources);
    grown.set(
      first,
      `${readFileSync(resolve(ROOT, first), "utf8")}\nconst extra = () => store.registerHost(1);\n`,
    );
    expect(registrationProblems(hostCalls(grown), ALLOWED)).not.toEqual([]);

    expect(staleRows(new Map(), ALLOWED)).toEqual(Object.keys(ALLOWED));
    expect(docProblems(doc.replace("## Filter sub-contract", "## Gone"))).not.toEqual(
      [],
    );
  });

  it("declares every ensureFilterStore call with exact counts", () => {
    expect(storeProblems(storeHits, ALLOWED_STORES)).toEqual([]);
  });

  it("keeps no stale ensureFilterStore row", () => {
    expect(Object.keys(ALLOWED_STORES).length).toBeGreaterThan(0);
    expect(storeProblems(new Map(), ALLOWED_STORES)).toEqual(
      Object.keys(ALLOWED_STORES).map(file => `${file}: stale ensureFilterStore row`),
    );
    for (const row of Object.values(ALLOWED_STORES)) {
      expect(row.reason.length).toBeGreaterThan(20);
    }
  });

  it("has teeth: an undeclared or duplicated ensureFilterStore call is RED", () => {
    const injected = new Map(sources);
    injected.set(
      "foliplus/js/control/HeatmapControl/ui/fake.ts",
      "const store = ensureFilterStore(map);",
    );
    expect(storeProblems(storeCalls(injected), ALLOWED_STORES)).not.toEqual([]);

    const first = [...storeHits.keys()][0];
    const grown = new Map(sources);
    grown.set(first, `${sources.get(first)}\nensureFilterStore(map);`);
    expect(storeProblems(storeCalls(grown), ALLOWED_STORES)).not.toEqual([]);
  });
});
