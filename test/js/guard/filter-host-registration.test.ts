// test/js/guard/filter-host-registration - every filter host registers through
// the documented paths, and the sub-contract lists them.
//
// `map.foliplus.filterStore` is the per-map filter host registry. A surface
// registers a host for one (layerId, source) pair either through the public
// LayerAPI.registerHost funnel or through the store the controller owns. This
// guard keeps that set exact: a new direct registration must be declared here
// with its reason, and a row that stops hitting is stale.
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

/** The sub-contract must document the store and its registration entry. */
const docProblems = (doc: string): string[] => {
  const problems: string[] = [];
  const subContract = /## Filter sub-contract([\s\S]*?)(?:\n## |$)/.exec(doc);
  if (!subContract) return ["layer-api.md: the Filter sub-contract section is gone"];
  const body = subContract[1];
  for (const token of ["filterStore", "registerHost", "ensureFilterStore"]) {
    if (!body.includes(token)) {
      problems.push(`layer-api.md: the sub-contract no longer names ${token}`);
    }
  }
  return problems;
};

describe("filter host registration has one declared set", () => {
  const sources = productionSources();
  const hits = hostCalls(sources);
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
});
