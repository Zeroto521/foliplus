// test/js/guard/controller-size.test.ts — controller.ts stays on its line ratchet.
//
// The controller split by domain ownership. Line volume is the one measure
// every slice must lower: a move that copies code without deleting the original,
// or a new helper landing back in the orchestrator, raises this number.
//
// The pin is a ratchet: it always equals the measured line count. A slice PR
// lowers it to the measured value in the same change; a raise is allowed only
// with a recorded reason in the history below. A stale pin (BUDGET above the
// file) fails too, so the ratchet cannot quietly stop tightening. The final split batch
// batch replaces the equality with the fixed `<= 1000` target.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const CONTROLLER = resolve(
  process.cwd(),
  "foliplus/js/control/LayerControl/controller.ts",
);

/** Ratchet pin: always the measured count, and every raise is recorded here.
 *  #1932 pinned 2082 at its own head; #1944
 *  and #1938 then merged and grew the controller without a slice, leaving
 *  main red (2136 > 2082), so #1979 restored the pin to that measured value.
 *  The A1 slice then moved attribution out and lowered it to 2001. #1997
 *  removed the persisted-condition write from the content funnel, so the
 *  measured value drops to 1999 - every following split slice MUST lower it
 *  again. The repair port (#2083) raised it to 2023; #2080 added the id-based
 *  public getLayerPanes (+4 net lines: the member and its resolution, minus
 *  the facade lines it replaced) for 2027; the apply queue raises it to the
 *  measured 2060; the G2-A boundary JSDoc raises it to the measured 2073; main
 *  later grew it to 2084; the label read-owner slice projects the label into the
 *  narrow layer lookup (+1 line) for the measured 2085. The single-LayerControl
 *  owner guard adds the ownership predicate to the teardown (+2 net lines),
 *  raising it to the measured 2087.
 *  Pointerizing the boundary comment to the LayerApi contract lowers it to the
 *  measured 2045. The visibility command helper then adds +9 (the constructor
 *  and its JSDoc, plus the reveal call wrapping one line further), raising it
 *  to the measured 2086. The documented `isLayerControlMounted` slot adds one getter to the
 *  narrow facade and one to the class (+9) for the measured 2095.
 *  The v6 clean-contract batch adds the new required slots (`layerIds`,
 *  `getVisibility`, `getExportFacts`, `moveLayer`, `clearPersisted`), their
 *  facade entries and the dispatch `uiIntent` arm (+83) for the measured 2178;
 *  the integration deletes the old slots, but the pure export facts
 *  producer and the merged branches net to the measured 2188; every following
 *  slice must lower it again.
 *  #2351 then rewrote the point-walk members around the `PointLeaf` predicate,
 *  measuring 2186 (-2 vs the base); the N3 row-type cleanup names the registry
 *  row explicitly in the controller's import list (+1) on top of that, for the
 *  measured 2187. Q-FILTER-1 v7 then moved the filter-slot implementation into
 *  the per-map filter runtime and contracted the controller-side fields to
 *  `filterRuntime`; its first-review follow-up binds the adapter after the
 *  LayerDoc persistence part exists (+2), and the delta-review fix makes
 *  `clearPersisted("all")` clear label and real filter state as well (+11),
 *  plus the corrected drop-all JSDoc (+1), for the measured merged 2190; the
 *  named LAYER_COMMAND import adds one more line (+1 => 2191), and merging the
 *  latest main controller changes adds three (+3 => 2194); a following slice
 *  compresses it back to 2175: core owns the filter persistence binding and
 *  the controller keeps only the delegating slots. The filter-source
 *  uniqueness contract disposes this control's generic hosts on destroy
 *  (+4, the try/finally and its call) for the measured 2179. The view-change work then moved
 *  the LAYER_VIEW_CHANGED publication seam into the core ViewChangeChannel,
 *  deleting the pending fields and both controller methods. The filter
 *  slice then removed the controller's host filter publish callback (-8), for
 *  the measured 2118. The content-channel work moves the content composite into core and deletes
 *  the count listener and half-funnel methods (-7); this PR then moves the
 *  border and public style writes into domain/borderWrite and
 *  domain/styleWrite, leaving only the forwarding slots (and one shared
 *  warning sink), for the measured 2081. The LayerPersistence narrowing then
 *  drops the teardown's persistence dependency and its adapter flush/teardown
 *  methods (-2), for the measured 2079. The visibility/change ownership slice
 *  moved the layer-set emit into the core channel and dropped the reorder's
 *  redundant layer event, lowering it to the measured 2058. The intent-owner
 *  slice re-adds the projection to the teardown dependency table so its domain
 *  handle is released, raising it to the measured 2059. The actual-paint read
 *  (#2446) adds the `getPaint` facade entry and the registry-backed method
 *  (+19), for the measured 2078. The refactor-residual batch deletes seven
 *  detached JSDoc blocks and their stale claims (-13), for the measured 2065.
 *  The file-header pass adds the canonical first line (+1), for the measured 2066.
 *  The P3 residual cleanup deletes the orphaned write-through JSDoc (-6),
 *  for the measured 2060. The #2632 contract seam adds the canFilter and
 *  isLayerControlMounted facade slots with their JSDoc and the renamed
 *  visibility/mark/notify/clear forwarding members (+20), for the measured 2080.
 *  The #2632 contract-seam merge base (66571995b) already measured 2087, and
 *  this PR's filter tri-state and LayerApi parameter renames add +4 lines, for
 *  the measured 2094; the controller split batch will push it back below 2080.
 *  The #2635 follow-up unifies the three saved-order forwarding entry points
 *  (loadSavedOrder / reapplyOrder / replaySavedOrder) into the one
 *  reapplyCurrentDoc, dropping two method signatures and the extra forwarding
 *  hop, for the measured 2086. The EVENT_ORIGIN direct-use cleanup adds the
 *  `EVENT_ORIGIN` import (three lines) and drops the `STYLE_ORIGIN` re-export
 *  line and its single-name barrel import slot (net +4), for the measured 2090.
 *  The P3 filter-host residual adds the per-layer disposeHost call and its
 *  comment on deleteLayer (+4), for the measured 2094. */
const BUDGET = 2094;

/** Raw line count, the same measure as `wc -l` (a trailing newline is not a line). */
const lineCount = (source: string): number =>
  source === "" ? 0 : source.split(/\r?\n/).length - (source.endsWith("\n") ? 1 : 0);

/** All budget problems for one source; empty only when it is exactly the pin. */
const budgetViolations = (source: string, budget: number): string[] => {
  const lines = lineCount(source);
  const problems: string[] = [];
  if (lines === 0) {
    problems.push("controller source is empty (read failed or file removed)");
  }
  if (lines > budget) {
    problems.push(`controller grew to ${lines} lines, over the ${budget} ratchet`);
  }
  if (lines < budget) {
    problems.push(
      `stale ratchet: pin ${budget} is above the measured ${lines}; lower it`,
    );
  }
  return problems;
};

describe("controller line ratchet", () => {
  it("keeps controller.ts exactly at its ratchet pin", () => {
    const source = readFileSync(CONTROLLER, "utf8");
    expect(
      budgetViolations(source, BUDGET),
      `measured ${lineCount(source)} lines`,
    ).toEqual([]);
  });

  it("has non-vacuous teeth: growth, stale pins and empty sources all report", () => {
    expect(budgetViolations("x\n".repeat(BUDGET), BUDGET)).toEqual([]);
    // Each arm asserts its exact sentence: a dropped branch or a reworded
    // message must fail here, not merely shrink a non-empty list.
    expect(budgetViolations("x\n".repeat(BUDGET + 1), BUDGET)).toEqual([
      `controller grew to ${BUDGET + 1} lines, over the ${BUDGET} ratchet`,
    ]);
    expect(budgetViolations("x\n".repeat(BUDGET - 1), BUDGET)).toEqual([
      `stale ratchet: pin ${BUDGET} is above the measured ${BUDGET - 1}; lower it`,
    ]);
    expect(budgetViolations("", BUDGET)).toEqual([
      "controller source is empty (read failed or file removed)",
      `stale ratchet: pin ${BUDGET} is above the measured 0; lower it`,
    ]);
    // A source without a trailing newline measures the same as wc -l: the last
    // line counts once and the newline terminator is not a line of its own.
    expect(budgetViolations(`${"x\n".repeat(BUDGET - 1)}x`, BUDGET)).toEqual([]);
    expect(budgetViolations(`${"x\n".repeat(BUDGET)}x`, BUDGET)).toEqual([
      `controller grew to ${BUDGET + 1} lines, over the ${BUDGET} ratchet`,
    ]);
  });
});
