// test/js/guard/label-write-funnel — every user label write goes through the label owner and the core intent seam; no module writes the label config manager directly.
//
// The label owner is the single write entry: it merges the patch in
// core/layer/resolve/dimension/label and lands intent + repaint + storage in
// one place. A second setConfig call would create a write path that skips the
// merge, provenance and persistence order this guard pins. The load-time seed
// in the style panel is the one allowed exception: it applies the persisted
// snapshot once, before any user intent exists.
//
// The write body moved to control/LayerControl/domain/labelWrite.ts; the
// public style contract (LayerApi.setStyle) reaches it through the owner. The allowlist
// follows the writer, not the controller; the three injected negatives prove
// the scan can see a second call, a second writer stem and a deleted writer.
import { asDouble, asInvalidInput } from "../fixture.js";
import { walkFiles } from "./kit/sourceScan.js";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { EVENT_ORIGIN } from "#core/event/index.js";
import type { LayerRegistry } from "#core/layer/index.js";
import { createLabelWritePart } from "#control/LayerControl/domain/labelWrite.js";
import type { LayerUI } from "#control/LayerControl/ui/index.js";

const JS_ROOT = join(process.cwd(), "foliplus", "js");
const SKIP = new Set(["node_modules", "dist", "coverage", ".agents"]);
const WRITER = "control/LayerControl/domain/labelWrite.ts";
const SEED = "control/LayerControl/ui/style/label.ts";
const CONTROLLER = "control/LayerControl/controller.ts";
const WRITE_CALL = "label.setConfig(";

type Files = Record<string, string>;

const sources = (): Files => {
  const out: Files = {};
  for (const file of walkFiles(JS_ROOT, { skip: SKIP, extensions: [".ts"] })) {
    out[relative(JS_ROOT, file).replace(/\\/g, "/")] = readFileSync(
      file,
      "utf8",
    ).replace(/\r\n/g, "\n");
  }
  return out;
};

const occurrences = (source: string, needle: string): number =>
  source.split(needle).length - 1;
const stemsOf = (files: Files): string[] => Object.keys(files).sort();
const writersOf = (files: Files): string[] =>
  stemsOf(files).filter(stem => files[stem]!.includes(WRITE_CALL));

const assertNonVacuous = (files: Files): void => {
  const stems = stemsOf(files);
  expect(stems.length).toBeGreaterThan(200);
  expect(stems).toContain(WRITER);
  expect(stems).toContain(SEED);
};

const assertWriters = (files: Files): void => {
  // Exact list, so a removed seed or a new writer both fail: the allowlist
  // cannot go stale silently in either direction.
  expect(writersOf(files)).toEqual([WRITER, SEED].sort());
  expect(occurrences(files[SEED]!, WRITE_CALL)).toBe(1);
};

const assertWriterBody = (files: Files): void => {
  const src = files[WRITER]!;
  expect(src).toBeDefined();
  expect(occurrences(src, WRITE_CALL)).toBe(1);
  expect(src).toContain("label.setConfig(");
  expect(src).toContain("setLabel(");
  // The merge itself stays in core: the writer imports labelPatch from the
  // core barrel and never hand-builds the merged record.
  expect(src).toContain("labelPatch(");
};

const retiredOffenders = (files: Files, needle: string | RegExp): string[] =>
  stemsOf(files).filter(stem =>
    needle instanceof RegExp
      ? needle.test(files[stem]!)
      : files[stem]!.includes(needle),
  );

describe("label write funnel", () => {
  const files = sources();

  it("scans a non-vacuous production tree", () => assertNonVacuous(files));

  it("only the domain writer and the load-time seed write the config", () =>
    assertWriters(files));

  it("the label owner is one writer that uses the core seam", () =>
    assertWriterBody(files));

  it("no retired applyPatch wrapper survives", () => {
    expect(retiredOffenders(files, /\bconst applyPatch\b/)).toEqual([]);
  });

  // The delegated write is now one styleApply(patch) hook reached through
  // the style contract. A surviving styleSetters identifier would be
  // a second, untyped write channel that bypasses both seams, so the whole
  // production tree must be clean (comments included — a stale name invites
  // the hook to come back).
  it("no retired styleSetters channel survives anywhere in the production tree", () => {
    expect(retiredOffenders(files, "styleSetters")).toEqual([]);
  });

  // Injection negatives: every equivalent bypass form must be RED, otherwise
  // the exact-list assertion would report a uniqueness it cannot prove.
  it("a second setConfig call in the writer is RED", () => {
    const broken = {
      ...files,
      [WRITER]: `${files[WRITER]}\nvoid (() => label.setConfig("ghost", {}));\n`,
    };
    expect(() => assertWriterBody(broken)).toThrow();
  });

  it("a second writer stem is RED", () => {
    const broken = {
      ...files,
      [CONTROLLER]: `${files[CONTROLLER]}\nvoid (() => label.setConfig("ghost", {}));\n`,
    };
    expect(() => assertWriters(broken)).toThrow();
  });

  it("a deleted writer file is RED (not a vacuous pass)", () => {
    const broken = { ...files };
    delete broken[WRITER];
    expect(() => assertNonVacuous(broken)).toThrow();
  });

  // The delegated branch has its own refusal: a patch the core seam drops
  // (empty or wholly wrong-typed) must not reach the component's write hook.
  // Without this case the refusal could be deleted and the suite would stay
  // green, because no other test drives styleApply.
  it("a delegated write that refuses the patch commits nothing", () => {
    const applied: unknown[] = [];
    const warn = vi.fn();
    const part = createLabelWritePart({
      uiOf: () => asDouble<LayerUI>({ events: { publish: () => {} } }),
      registryOf: () =>
        asDouble<LayerRegistry>({
          get: () => ({
            styleApply: (patch: unknown) => {
              applied.push(patch);
              return true;
            },
            styleProvider: () => ({ labelShow: true }),
          }),
        }),
      labelOf: () => {
        throw new Error("the delegated path must not touch the label manager");
      },
      warn,
    });
    // Refused patches: empty, and a known key with the wrong type.
    expect(part.setLabel("delegated", {}, EVENT_ORIGIN.PANEL)).toBe(false);
    expect(
      part.setLabel(
        "delegated",
        { size: asInvalidInput<number>("huge") },
        EVENT_ORIGIN.PANEL,
      ),
    ).toBe(false);
    expect(applied).toEqual([]);
    // Delegated refusal is silent by design: the gate rejects the patch without
    // warning (the warning sink belongs to the detached-panel path only).
    expect(warn).not.toHaveBeenCalled();
    // Non-vacuous: the same branch commits one valid patch.
    expect(part.setLabel("delegated", { isShown: false }, EVENT_ORIGIN.PANEL)).toBe(
      true,
    );
    // The forwarded payload is pinned, not only the call count: a write hook
    // that forwards the raw patch instead of the normalized label value fails.
    expect(applied).toEqual([{ label: { isShown: false } }]);
  });
});
