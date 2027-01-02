// control/LayerControl/ui/projection — pure projection of intent plus policy per layer
// LayerControl UI — pure projection of intent + policy per layer.
//
// Every dimension the panel and the map care about is derived from one
// projection per layer. `buildRowCell` reads `effectiveShown` from here
// instead of recomputing the same expression as the state-side policy
// writer, so the formula has one home. The map-side executor
// (`./apply.ts`) diffs this projection against the last one it wrote,
// so a change on either input reaches the map through exactly one path.
//
// Nothing in this file touches the map, the registry, or storage.
import type { Projection } from "../type.js";
import { INTENT, getIntent } from "./intent.js";
import { createReplayGate } from "./style/replay.js";
import type { LayerUi } from "./surface.js";
import {
  type AuthorZoomRange,
  type LayerRecord,
  type VisibilityIntentFact,
  composeVisibilityPolicy,
  inZoomRange as coreInZoomRange,
  opacityOf,
  resolveShown,
} from "#core/layer/index.js";
import {
  intersectsMapZoom,
  isZoomRange,
  unreachableZoomRange,
  unusableZoomRange,
} from "#core/leaflet/index.js";
import { readDeclaredOpacity } from "#control/LayerControl/declared/index.js";

/** Layer ids already warned about an unusable declared zoom range, per
 *  consequence. Warn once per layer *and* per consequence: an unusable payload
 *  and a declaration that cannot intersect the map's rail are different facts
 *  with different outcomes (the policy degrades to "undeclared", the row
 *  collapses onto the nearest bound), so they are reported where they happen
 *  and each text stays reachable. One key per layer made the second message
 *  dead as soon as the projection sweep — which runs first — had warned. */
// One ledger per LayerUi: two LayerControls on one page are independent UI
// instances (the manager lifetime IS the control lifetime), so control B must
// not inherit control A's "already warned" verdict for a shared layer id.
// The per-UI key-set gate is a shared primitive (the single-source guard pins
// its WeakMap shape to its owner module); this ledger is one more user of it,
// which keeps the instance lifetime without a second hand-rolled WeakMap.
const warnedZoomDeclarations = createReplayGate();

type ZoomWarningKind = "payload" | "policy" | "row";

const warnZoomOnce = (
  ui: LayerUi,
  id: string,
  kind: ZoomWarningKind,
  message: string,
): void => {
  const key = `${id}:${kind}`;
  if (warnedZoomDeclarations.has(ui, key)) return;
  warnedZoomDeclarations.mark(ui, key);
  ui.log.warn(`layer "${id}": ${message}`);
};

/** Read the author's declared zoom range off the layer record, validating the
 *  payload on the way out. `undefined` means "not declared": either the author
 *  declared nothing, or the record is malformed — Python validates the
 *  declaration at render time, but CONF can be hand-edited or come from an
 *  older package, so the read point stays defensive instead of trusting it.
 *  A malformed record warns once and is treated exactly like "no declaration"
 *  (never as "hide the layer"). */
const authorZoomRangeOf = (
  ui: LayerUi,
  layerInfo: LayerRecord | null | undefined,
): AuthorZoomRange | undefined => {
  const zoomRange = layerInfo?.zoomRange;
  if (!zoomRange) return undefined;
  if (!isZoomRange(zoomRange)) {
    warnZoomOnce(ui, layerInfo!.id, "payload", unusableZoomRange(zoomRange));
    return undefined;
  }
  return zoomRange;
};

/** Clamp a declared range onto the map's own range. Callers check
 *  {@link intersectsMapZoom} first, so the result is never empty.
 *
 *  Clamping is a policy/display step only — the declared values are never
 *  rewritten, so switching the basemap back restores the declared range
 *  verbatim (the same reversibility rule the stored range follows). */
const clampZoomRangeToMap = (ui: LayerUi, range: AuthorZoomRange): AuthorZoomRange => ({
  min: Math.max(range.min, ui.c.map.getMinZoom()),
  max: Math.min(range.max, ui.c.map.getMaxZoom()),
});

/** The author's declaration as the *visibility policy* sees it.
 *
 *  A declaration that cannot intersect the map's own range (author [20, 30] on
 *  a map capped at 18) is unusable on this map: judging the raw interval would
 *  hide the layer at every zoom the map can reach — a permanent disappearance
 *  the author never asked for, and the opposite of the published contract ("an
 *  unusable declaration warns once instead of hiding the layer"). So it
 *  degrades to "undeclared": the policy keeps the map range, the layer shows
 *  exactly as if nothing had been declared, and the degradation is reported
 *  once. The declared values are never rewritten, so a basemap that widens
 *  later honours the declaration again. */
const authorZoomPolicyRange = (
  ui: LayerUi,
  layerInfo: LayerRecord,
): AuthorZoomRange | undefined => {
  const declared = authorZoomRangeOf(ui, layerInfo);
  if (!declared) return undefined;
  if (!intersectsMapZoom(declared, ui.c.map.getMinZoom(), ui.c.map.getMaxZoom())) {
    warnZoomOnce(ui, layerInfo.id, "policy", unreachableZoomRange(declared));
    return undefined;
  }
  return clampZoomRangeToMap(ui, declared);
};

/** The author's declaration as the zoom-range *row* sees it: clamped to the
 *  map's rail. A declaration that cannot meet the rail is treated as
 *  undeclared (the same verdict the policy gives it), so the row falls to the
 *  map's full range instead of a fake collapsed point a drag could persist as
 *  a real hidden interval. The policy is the single place that reports the
 *  degradation, so this path is silent. */
const authorZoomRowRange = (
  ui: LayerUi,
  layerInfo: LayerRecord | null | undefined,
): AuthorZoomRange | undefined => {
  if (!layerInfo) return undefined;
  const declared = authorZoomRangeOf(ui, layerInfo);
  if (!declared) return undefined;
  if (!intersectsMapZoom(declared, ui.c.map.getMinZoom(), ui.c.map.getMaxZoom())) {
    return undefined;
  }
  return clampZoomRangeToMap(ui, declared);
};

/**
 * Whether the range in force covers the map's current zoom.
 *
 *  Two sources, one predicate. The user's stored range wins when it exists
 *  (the persisted choice is the user's, and nothing in foliplus writes
 *  through it); otherwise the author's `foliplus={"zoom_range": {...}}` declaration
 *  is the policy, exactly as `data[].isShown` is the author default for
 *  visibility. A layer with neither is unconstrained.
 *
 *  The map's range can be narrower than either range's endpoints (a basemap
 *  switch), so the endpoints are clamped here while the *stored* values stay
 *  untouched — reversibility: switching the basemap back must restore the
 *  original choice. If both stored endpoints clamp past each other the whole
 *  range is outside the map and no zoom can land inside it (the stored-range
 *  case keeps that verdict; the author path degrades to "undeclared" — see
 *  {@link authorZoomPolicyRange}).
 *
 *  Deliberately NOT gated on `layerCanZoomRange`: the capability check decides
 *  whether the panel renders a row, not whether a declaration is honoured.
 *  Gating the policy on it would silently drop the author's declaration for a
 *  layer the panel cannot show a row for — the exact "declared but ignored"
 *  gap this dimension exists to close.
 */
type ZoomPolicyFacts = Parameters<typeof coreInZoomRange>[0];

/** Gather the policy facts once: the map is read only when a range exists, a
 *  common unconstrained layer being the case thin row stubs rely on. */
const zoomPolicyFactsOf = (
  ui: LayerUi,
  layerInfo: LayerRecord,
): ZoomPolicyFacts | null => {
  const stored = getIntent(ui, layerInfo.id, INTENT.ZOOM_RANGE);
  const author = stored ? undefined : authorZoomPolicyRange(ui, layerInfo);
  if (!stored && !author) return null;
  return {
    storedRange: stored,
    authorRange: author ? ([author.min, author.max] as const) : undefined,
    mapMin: ui.c.map.getMinZoom(),
    mapMax: ui.c.map.getMaxZoom(),
    zoom: ui.c.map.getZoom(),
  };
};

const inZoomRange = (ui: LayerUi, layerInfo: LayerRecord): boolean => {
  const facts = zoomPolicyFactsOf(ui, layerInfo);
  return facts ? coreInZoomRange(facts) : true;
};

/** The policy half of the projection: focus suspends the range gate, otherwise
 *  the zoom range decides. One composition for the row face, the carrier
 *  commit and the basemap hatch. */
const policyOf = (ui: LayerUi, layerInfo: LayerRecord): boolean => {
  const facts = zoomPolicyFactsOf(ui, layerInfo);
  if (!facts) return true;
  return composeVisibilityPolicy({
    ...facts,
    isFocused: ui.focusController.focusingLayerId != null,
  });
};

/** The user's own visibility choice, or the author's declared default
 *  (read from CONFIG `data[].isShown`, seeded into the UI's author-default
 *  overrides at attach time) when the user never touched it. This is the single entry
 *  point other modules — `syncNoBasemap`, `rowView`, and the executor's
 *  baseline — read the intent through, so no mirror is stored on the layer
 *  record.
 *
 *  The user's choice is signalled by the dimension's `overrides` provenance
 *  marker *or* by the value being present on the intent record. The two travel
 *  together out of `loadPersistedState` and `setVisibleIntent`, so either alone still
 *  means "the user chose this" — a caller that records the value (a restored
 *  record, a test fixture, a re-registration replay) must not have it silently
 *  read back as the author's default. */
const visibilityIntentFactOf = (ui: LayerUi, id: string): VisibilityIntentFact => ({
  value: getIntent(ui, id, INTENT.IS_VISIBLE),
  isOwned: ui.intentStore.isIntentSet(id, INTENT.IS_VISIBLE),
});

const intentVisibleOf = (ui: LayerUi, id: string): boolean =>
  resolveShown(visibilityIntentFactOf(ui, id), ui.getAuthorVisible(id), true)
    .isIntentVisible;

/** The layer's opacity right now: the user's intent when set, otherwise the
 *  author's declared default (`layerInfo.opacity`, seeded at registration
 *  from `layer.options.opacity`), and 1 while the layer is focused.
 *
 *  This is the *resolved* value — `undefined` is folded into the author's
 *  default. It is distinct from `Projection.opacity`, which keeps
 *  `undefined` = "the user never intervened" because the executor's diff
 *  needs that distinction. A missing layer (a style row for an id the
 *  registry no longer holds) resolves to `undefined` — the caller treats
 *  "no layer" as "no value". The overload for a known layer drops the
 *  undefined branch so callers with a registry-guaranteed layer (`basePaints`)
 *  read a plain number. */
function currentOpacity(ui: LayerUi, layerInfo: LayerRecord): number;
function currentOpacity(
  ui: LayerUi,
  layerInfo: LayerRecord | undefined,
): number | undefined;
function currentOpacity(
  ui: LayerUi,
  layerInfo: LayerRecord | undefined,
): number | undefined {
  if (!layerInfo) return undefined;
  const isFocused = ui.focusController.focusingLayerId === layerInfo.id;
  return opacityOf({
    isFocused,
    intent: getIntent(ui, layerInfo.id, INTENT.OPACITY),
    declared: () =>
      readDeclaredOpacity(
        layerInfo.layer ?? ui.c.findLayer?.(layerInfo.id),
        layerInfo.id,
      ).declared,
    authorDefault: layerInfo.opacity,
  });
}

/** Build one layer's projection from the persisted intent and the current
 *  policy inputs (focus, map zoom). Read-only. */
const projectLayer = (ui: LayerUi, layerInfo: LayerRecord): Projection => {
  const id = layerInfo.id;
  // The author's default is the CONFIG `data[].isShown` fact, seeded into
  // author-default overrides at attach time (initial layers) or
  // registration time (late-registered layers) — read through
  // `intentVisibleOf` below, never off the map's own state.
  // Policy is independent of intent: focus overrides range, range may
  // exclude, but neither touches the user's stored choice. The range itself
  // resolves intent-first, then the author's `data[].zoomRange` declaration (see
  // `inZoomRange`).
  const resolved = resolveShown(
    visibilityIntentFactOf(ui, id),
    ui.getAuthorVisible(id),
    policyOf(ui, layerInfo),
  );
  const intent = resolved.isIntentVisible;
  const effectiveShown = resolved.isEffectiveShown;

  // A dimension's value being present is what the sweep has always read as
  // the user's choice (a restored record, a late replay). The provenance
  // marker lives on `IntentRow.provenance`, not on this projection. Focus
  // forces opacity to 1 for the *focused* layer only (see focus.ts) — the
  // user's intent is left untouched, so dismissFocus's replay lands the
  // author's value back. Different from `policy` above: zoom-range is a
  // permissive gate for every layer during focus (`!= null`), opacity is a
  // single-layer override (`=== id`). This `opacity` keeps its
  // `number | undefined` semantics on purpose (see `currentOpacity`).
  const intentOpacity = getIntent(ui, id, INTENT.OPACITY);
  const opacity = ui.focusController.focusingLayerId === id ? 1 : intentOpacity;

  return { id, intent: { isVisible: intent }, effectiveShown, opacity };
};

export {
  projectLayer,
  intentVisibleOf,
  visibilityIntentFactOf,
  inZoomRange,
  policyOf,
  currentOpacity,
  authorZoomRowRange,
};
