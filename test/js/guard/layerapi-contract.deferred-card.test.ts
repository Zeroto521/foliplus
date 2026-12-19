// test/js/guard/layerapi-contract.deferred-card — a deferred v1 slot is tracked
// by its own workstream card, never by a card already spent on a G3 admission.
//
// #1776 is the G3 first-party purity burn-down: its body tracks internal named
// imports admitted through layer-public-surface.allowlist.json, not the four
// deferred LayerAPI slots. All four used to borrow it. The rule below is
// general (no hardcoded card id), and the injected probe proves it is not
// vacuous.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(".");
const SURFACE = "test/js/guard/layerapi-surface.json";
const G3_ALLOWLIST = "test/js/guard/layer-public-surface.allowlist.json";

const read = (rel: string): string => readFileSync(resolve(ROOT, rel), "utf8");

type DeferredEntry = { readonly reason: string; readonly card: string };
type Surface = { readonly deferred: Record<string, DeferredEntry> };
type Admission = { readonly card?: string };

const surface = (): Surface => JSON.parse(read(SURFACE)) as Surface;

/** Cards already used by a G3 admission (one card per allowlisted import). */
const g3Cards = (): Set<string> =>
  new Set(
    Object.values(
      JSON.parse(read(G3_ALLOWLIST)) as Record<string, Record<string, Admission>>,
    )
      .flatMap(entries => Object.values(entries).map(entry => entry.card))
      .filter((card): card is string => Boolean(card)),
  );

describe("LayerAPI deferred-slot cards", () => {
  it("keeps every deferred slot off the G3 admission cards", () => {
    const g3 = g3Cards();
    expect(g3.size).toBeGreaterThan(0);
    for (const [slot, entry] of Object.entries(surface().deferred)) {
      expect(g3.has(entry.card), slot).toBe(false);
    }
  });

  it("turns RED on a deferred slot that borrows a G3 card", () => {
    const g3 = g3Cards();
    const injected = {
      ...surface().deferred,
      probe: { reason: "injected", card: [...g3][0] },
    };
    expect(
      Object.entries(injected)
        .filter(([, entry]) => g3.has(entry.card))
        .map(([slot]) => slot),
    ).toEqual(["probe"]);
  });
});
