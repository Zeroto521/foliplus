// The layer-view facade guard: the public LayerApi view is one derived projection.
// applyOrder resolves once; view()/getLayer()/dispatch() must never open a second
// row model or re-sort the facade output.
import { initFixture } from "../control/LayerControl/ui/fixture.js";
import { sourcesUnder } from "./kit/sourceScan.js";
import { codeOnly } from "./kit/vocabularyScan.js";
import { relative, resolve } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type {
  LayerApi,
  LayerDetail,
  LayerRecord,
  LayerView,
  LayerViewRow,
} from "#core/layer/index.js";

const ROOT = process.cwd();
const CONTROL_DIR = resolve(ROOT, "foliplus", "js", "control", "LayerControl");
const SEARCH_DIR = resolve(ROOT, "foliplus", "js", "control", "SearchControl");

/** Read one directory into a file -> source map; the rules below are pure, so
 *  a synthetic map drives the same rule without touching disk. */
const readSources = (dir: string): Record<string, string> => {
  const rel = relative(ROOT, dir).replace(/\\/g, "/");
  return Object.fromEntries(sourcesUnder(ROOT, rel));
};

/** The rule: files that call the needle, with the per-file count. */
const countHits = (sources: Record<string, string>, needle: string): string[] =>
  Object.entries(sources)
    .map(([file, src]) => [file, codeOnly(src).split(needle).length - 1] as const)
    .filter(([, n]) => n > 0)
    .map(([file, n]) => `${file} x${n}`);

/** The rule: facade reads that re-sort or re-parent view rows. */
const SEARCH_WRITE_PATTERNS = [
  /view\(\)\.rows[^\n]*\.sort\(/,
  /view\(\)\.rows[^\n]*parentKey\s*=/,
] as const;
const searchWrites = (src: string): string[] =>
  SEARCH_WRITE_PATTERNS.filter(pattern => pattern.test(src)).map(pattern =>
    String(pattern),
  );

describe("layer view facade guard", () => {
  beforeEach(() => window.localStorage.clear());

  it("resolves the order document once in the command pipeline, never in control", () => {
    const needle = "resolveOrderViewOf(";
    const commands = readSources(
      resolve(ROOT, "foliplus", "js", "core", "layer", "command"),
    );
    // Anti-vacuous: the walk really read the command tree.
    expect(Object.keys(commands).length).toBeGreaterThan(3);
    expect(countHits(commands, needle)).toEqual([
      "foliplus/js/core/layer/command/apply.ts x1",
    ]);
    expect(countHits(readSources(CONTROL_DIR), needle)).toEqual([]);
  });

  it("reports a synthetic double resolve and a synthetic control call", () => {
    const needle = "resolveOrderViewOf(";
    const doubled = { "core/layer/command/fake.ts": `${needle}${needle}` };
    // The injection really reached the scanned map ...
    expect(Object.keys(doubled)).toContain("core/layer/command/fake.ts");
    // ... and the x1 pin would fail on it.
    expect(countHits(doubled, needle)).toEqual(["core/layer/command/fake.ts x2"]);
    // A control-side call would fail the empty-array pin.
    expect(countHits({ "control/fake.ts": needle }, needle)).toEqual([
      "control/fake.ts x1",
    ]);
    // No false positive on a prefix-only name, and the legal x1 still reads x1.
    expect(countHits({ "a.ts": "resolveOrderView();" }, needle)).toEqual([]);
    expect(countHits({ "a.ts": needle }, needle)).toEqual(["a.ts x1"]);
  });

  it("caches view() on the controller instead of resolving again", () => {
    const { manager } = initFixture({});
    const view = manager.view();
    expect(manager.view()).toBe(view);
    expect(view.rows.length).toBeGreaterThan(0);
    expect(view.rows[0].order).toBe(0);
  });

  it("never re-sorts or re-parents view rows in SearchControl", () => {
    const src = Object.values(readSources(SEARCH_DIR)).join("\n");
    expect(src.length).toBeGreaterThan(0);
    expect(searchWrites(src)).toEqual([]);
  });

  it("reports a synthetic sort and accepts a legal row read", () => {
    expect(searchWrites("const rows = view().rows.sort(cmp);")).toHaveLength(1);
    expect(searchWrites("const rows = view().rows.map(toRow);")).toEqual([]);
    expect(searchWrites("row.parentKey = key;")).toEqual([]);
  });
});

const narrow = (api: LayerApi): void => {
  const layer: LayerDetail | null | undefined = api.getLayer?.("x");
  if (layer) {
    // @ts-expect-error the narrow LayerDetail has no internal hooks
    void layer.layer;
  }
};
void narrow;

// ── the three row names stay distinct ──────────────────────────────────────
// LayerRecord is the internal registry row, LayerDetail the public single
// layer projection and LayerViewRow the public row. getLayer synthesises
// LayerDetail from LayerRecord + the row index + the label seam, so the shared
// fields must stay type-identical and the derived fields must never move back
// onto the registry row.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type SharedKey = "id" | "name" | "role";
const sharedSame: Same<
  Pick<LayerDetail, SharedKey>,
  Pick<LayerRecord, SharedKey>
> = true;
// `carrierKind` is the renamed public face of the record's `kind`: the same
// value under the disambiguated name, so it is pinned separately instead of
// pretending the two field sets are still identical.
const carrierKindSame: Same<LayerDetail["carrierKind"], LayerRecord["kind"]> = true;
void carrierKindSame;
const authorNameSame: Same<
  NonNullable<LayerDetail["authorName"]>,
  LayerRecord["authorName"]
> = true;
type AuthorOptional = undefined extends LayerDetail["authorName"] ? true : never;
const authorNameStaysOptional: AuthorOptional = true;

// ── the public view stays a row projection, not a second read channel ──────
// View carries the derived rows and their version and nothing else: a filter
// value (or any second notification payload) reaches consumers through the
// per-key read (`getFilterValue`/`getFilterSlot`) and its own event, never
// through this snapshot. Pinning both levels — the envelope and one row —
// keeps a future field from being added "just for the view".
type ViewKey = keyof LayerView;
const viewIsRowsAndVersionOnly: Same<ViewKey, "rows" | "version"> = true;
// One row is the render shape the panel paints. Filter state, capabilities and
// every other derived fact stay out: a row that carried them would be a second
// source for the same fact.
type ViewRowKey = keyof LayerViewRow;
const viewRowIsRenderShapeOnly: Same<
  ViewRowKey,
  | "key"
  | "id"
  | "kind"
  | "name"
  | "role"
  | "parentKey"
  | "path"
  | "order"
  | "authorName"
> = true;
// Never called: the body is a compile-time assertion only, so a cast to the
// row type cannot throw at runtime.
const recordHasNoDerivedFields = (row: LayerRecord): void => {
  // @ts-expect-error LayerRecord carries no derived row fields
  void row.parentKey;
  // @ts-expect-error LayerRecord carries no derived row fields
  void row.path;
  // @ts-expect-error LayerRecord carries no derived row fields
  void row.label;
};
void recordHasNoDerivedFields;
void sharedSame;
void authorNameSame;
void authorNameStaysOptional;
void viewIsRowsAndVersionOnly;
void viewRowIsRenderShapeOnly;
