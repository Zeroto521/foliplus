// test/js/guard/filter-host-registration — every filter host registers through a declared call site.
//
// A filter host is the per-(layerId, source) surface that reads and writes one
// filter slot. Registration is a global side effect on the shared store, so a
// new call site can silently create a second owner for a slot. This guard pins
// the exact set of registration/unregistration call sites, fails on a stale
// entry, and keeps the filter sub-contract in layer-api.md naming every host
// source it admits.
import { walkFiles } from "./shared/source-scan.js";
import { codeOnly } from "./shared/vocabulary-scan.js";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const JS_ROOT = resolve(ROOT, "foliplus/js");
const DOC = "doc/source/guide/layer-api.md";

type HostEntry = {
  readonly file: string;
  readonly count: number;
  /** The host source this call site belongs to, as the sub-contract names it. */
  readonly source: string;
  readonly reason: string;
};

/** The reviewed registration surface. Adding, moving or removing a call site
 *  updates this list; the count is exact so a second call in one file is RED. */
const HOSTS: readonly HostEntry[] = [
  {
    file: "control/HeatmapControl/scan/filter.ts",
    count: 3,
    source: "Heatmap",
    reason:
      "register through LayerAPI when present (:31), fall back to the store (:37), drop on teardown (:292)",
  },
  {
    file: "control/LayerControl/controller.ts",
    count: 3,
    source: "LayerControl",
    reason:
      "the public registerHost door (:207), the store bind (:438) and unbind (:443)",
  },
  {
    file: "control/LayerControl/domain/filterHost.ts",
    count: 1,
    source: "LayerControl",
    reason: "the generic host bridge",
  },
  {
    file: "control/MeasureControl/manager/index.ts",
    count: 3,
    source: "Measure",
    reason:
      "register through LayerAPI when present (:356), fall back to the store (:362), unregister on teardown (:672)",
  },
];

/** A registration or unregistration call on a store/host holder, including the
 *  optional-call spelling `registerHost?.(...)`. */
const HOST_CALL = /\.(?:registerHost|unregisterHost)(?:\?\.)?\s*\(/g;

/** Count host calls per foliplus/js-relative file over stripped source. */
const hostCalls = (
  sources: Readonly<Record<string, string>>,
): ReadonlyMap<string, number> => {
  const counts = new Map<string, number>();
  for (const [file, raw] of Object.entries(sources)) {
    const hits = [...codeOnly(raw).matchAll(HOST_CALL)].length;
    if (hits > 0) counts.set(file, hits);
  }
  return counts;
};

/** The Filter sub-contract section, or "" when the heading is gone. */
const filterSection = (doc: string): string => {
  const start = doc.indexOf("## Filter sub-contract");
  if (start < 0) return "";
  const end = doc.indexOf("\n## ", start + 1);
  return doc.slice(start, end < 0 ? undefined : end);
};

/** Every problem with one registration surface: an unlisted or re-counted
 *  call site, a stale allowlist entry, an empty scan, and a host source the
 *  published sub-contract does not name. Pure so the injected REDs below can
 *  feed broken copies through the same rules. */
const registrationProblems = (
  counts: ReadonlyMap<string, number>,
  allowlist: readonly HostEntry[],
  docSection: string,
): string[] => {
  const problems: string[] = [];
  if (allowlist.length === 0) problems.push("host allowlist is empty");
  if ([...counts.values()].reduce((sum, n) => sum + n, 0) === 0) {
    problems.push("host scan found no registration call");
  }
  const allowed = new Map(allowlist.map(entry => [entry.file, entry]));
  for (const [file, count] of counts) {
    const entry = allowed.get(file);
    if (entry === undefined) {
      problems.push(`${file}: ${count} host call(s) not in the allowlist`);
    } else if (entry.count !== count) {
      problems.push(`${file}: expected ${entry.count} host call(s), found ${count}`);
    }
  }
  for (const entry of allowlist) {
    if (!counts.has(entry.file)) problems.push(`${entry.file}: stale allowlist entry`);
  }
  // The sub-contract is the published face: every admitted source, plus the
  // third-party door, must be named there or the allowlist documents a host
  // nobody can find.
  const sources = new Set([
    ...allowlist.map(entry => entry.source),
    "LayerAPI.registerHost",
  ]);
  for (const source of sources) {
    if (!docSection.includes(source)) {
      problems.push(`filter sub-contract does not name host source ${source}`);
    }
  }
  return problems;
};

const sources = (): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const file of walkFiles(JS_ROOT, { extensions: [".ts"] })) {
    out[relative(JS_ROOT, file).replace(/\\/g, "/")] = readFileSync(file, "utf8");
  }
  return out;
};

const docSection = (): string =>
  filterSection(readFileSync(resolve(ROOT, DOC), "utf8"));

describe("filter host registration", () => {
  it("scans the real tree and matches the reviewed allowlist", () => {
    const counts = hostCalls(sources());
    // Anti-vacuous: the real tree really has the reviewed sites, and every
    // allowlist row is exercised rather than trivially matching nothing.
    expect([...counts.values()].reduce((sum, n) => sum + n, 0)).toBe(10);
    expect(HOSTS).toHaveLength(4);
    expect(registrationProblems(counts, HOSTS, docSection())).toEqual([]);
  });

  it("turns RED on an unlisted registration site", () => {
    const counts = new Map(hostCalls(sources()));
    counts.set("control/SearchControl/probe.ts", 1);
    expect(registrationProblems(counts, HOSTS, docSection())).toContain(
      "control/SearchControl/probe.ts: 1 host call(s) not in the allowlist",
    );
  });

  it("turns RED on a second call in an allowlisted file", () => {
    const counts = new Map(hostCalls(sources()));
    const [file, n] = [...counts.entries()][0];
    counts.set(file, n + 1);
    expect(registrationProblems(counts, HOSTS, docSection())).toContain(
      `${file}: expected ${HOSTS.find(h => h.file === file)!.count} host call(s), found ${n + 1}`,
    );
  });

  it("turns RED on a stale allowlist entry", () => {
    const allowlist = [
      ...HOSTS,
      { file: "control/Gone/probe.ts", count: 1, source: "Heatmap", reason: "gone" },
    ];
    expect(
      registrationProblems(hostCalls(sources()), allowlist, docSection()),
    ).toContain("control/Gone/probe.ts: stale allowlist entry");
  });

  it("turns RED when the scan is empty", () => {
    expect(registrationProblems(new Map(), HOSTS, docSection())).toContain(
      "host scan found no registration call",
    );
  });

  it("turns RED when the sub-contract drops a host source", () => {
    const trimmed = docSection().replace("Measure, ", "");
    expect(registrationProblems(hostCalls(sources()), HOSTS, trimmed)).toContain(
      "filter sub-contract does not name host source Measure",
    );
  });
});
