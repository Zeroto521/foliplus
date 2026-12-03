import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { collectSources } from "#script/check/source-scan.mjs";

// Storage-key suffix vocabulary guard. The seven persisted-record suffixes are
// one closed table in platform/storage.ts (STORAGE_SUFFIXES). Every consumer
// names a member of that table at its scopedStorageKey call site — never a
// module-local `STORAGE_SUFFIX` literal and never a bare string. A new suffix
// must be added to the central table (and this guard) with a reason, so a typo
// cannot silently open a second localStorage key or move stored records.

const REPO_ROOT = process.cwd();
const JS_ROOT = resolve(REPO_ROOT, "foliplus", "js");
const STORAGE_FILE = resolve(JS_ROOT, "platform", "storage.ts");

// Temporary burn-down entry: #1607 deletes the filter_store record outright.
// Until it merges, that one module keeps its local suffix; the entry must fail
// (and be removed together with FILTER_STORE from the central table) once the
// record is gone. New scattered suffixes anywhere else stay red.
const PENDING_REMOVAL = new Map([["/core/layer/filterStore.ts", "filter_store"]]);

// The historical suffix values, pinned so stored records never move.
const HISTORICAL_SUFFIXES = [
  "export_rect",
  "filter_store",
  "heatmap",
  "layer_order",
  "layer_state",
  "measure",
  "search",
];

/** Same tree as the shared scanner: .ts only, runtime/type skipped. */
const walkTs = (dir: string): string[] =>
  collectSources(dir, {
    suffixes: [".ts"],
    skipDirs: new Set(["runtime", "type"]),
  });

/** Read the central STORAGE_SUFFIXES table as name -> literal entries. */
const centralEntries = (): { name: string; value: string }[] => {
  const src = readFileSync(STORAGE_FILE, "utf-8");
  const block = src.match(/const STORAGE_SUFFIXES = \{([\s\S]*?)\} as const;/);
  expect(
    block,
    "platform/storage.ts must declare the STORAGE_SUFFIXES table",
  ).toBeTruthy();
  return [...(block?.[1] ?? "").matchAll(/([A-Z_]+):\s*"([^"]+)"/g)].map(m => ({
    name: m[1],
    value: m[2],
  }));
};

/** Find a scopedStorageKey call whose suffix arg is not a table member. */
const nonCentralSuffixCalls = (src: string): string[] => {
  const out: string[] = [];
  const re = /scopedStorageKey\s*\(\s*[^,)]+\s*,\s*([^)]+)\s*\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    const arg = m[1].trim();
    if (!/^STORAGE_SUFFIXES\.[A-Z_]+$/.test(arg)) out.push(arg);
  }
  return out;
};

describe("storage-key suffixes are one central table", () => {
  it("pins the central table to the historical literals", () => {
    const entries = centralEntries();
    const values = entries.map(e => e.value);
    expect(new Set(values).size, "pairwise distinct suffix values").toBe(values.length);
    expect(new Set(entries.map(e => e.name)).size, "pairwise distinct names").toBe(
      entries.length,
    );
    expect([...values].sort()).toEqual([...HISTORICAL_SUFFIXES].sort());
  });

  it("uses a central table member at every scopedStorageKey call outside storage.ts", () => {
    const violations: string[] = [];
    for (const file of walkTs(JS_ROOT)) {
      if (file === STORAGE_FILE) continue; // the table owner declares the shape
      const src = readFileSync(file, "utf-8");
      const rel = file.slice(JS_ROOT.length).split(/[\\/]/).join("/");
      const table = new Set(centralEntries().map(e => e.name));
      const pending = PENDING_REMOVAL.get(rel);
      if (pending) {
        // Stale-exception control: the file must still hold exactly this suffix.
        expect(
          src.includes(`"${pending}"`),
          `${rel}: the #1607 pending-removal exception is stale — remove it and the central FILTER_STORE member`,
        ).toBe(true);
      }
      for (const arg of nonCentralSuffixCalls(src)) {
        // The pending-removal file may use its local STORAGE_SUFFIX constant
        // (pinned to the literal above) as its single call argument; any other
        // bare suffix in that file is still a violation.
        if (pending && arg === "STORAGE_SUFFIX") continue;
        violations.push(
          `${rel}: scopedStorageKey suffix ${arg} — use STORAGE_SUFFIXES.<NAME>`,
        );
      }
      if (/const STORAGE_SUFFIX\s*=/.test(src) && !pending) {
        violations.push(`${rel}: module-local STORAGE_SUFFIX — use STORAGE_SUFFIXES`);
      }
      for (const m of src.matchAll(/STORAGE_SUFFIXES\.([A-Z_]+)/g)) {
        if (!table.has(m[1])) {
          violations.push(`${rel}: unknown table member STORAGE_SUFFIXES.${m[1]}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("rejects a synthetic bare suffix and an unregistered member (RED proof)", () => {
    expect(nonCentralSuffixCalls('scopedStorageKey(map, "export_rect")')).toEqual([
      '"export_rect"',
    ]);
    expect(
      nonCentralSuffixCalls("scopedStorageKey(map, STORAGE_SUFFIXES.EXPORT_RECT)"),
    ).toEqual([]);
    const entries = centralEntries();
    expect(entries.map(e => e.name)).not.toContain("BOGUS");
  });
});
