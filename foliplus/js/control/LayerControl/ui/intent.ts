// control/LayerControl/ui/intent — per-layer intent helpers for the panel
// LayerControl UI — per-layer intent (LayerIntent) helpers.
//
// Thin delegates over `ui.intentStore` (`Map<id, IntentRow>`): every user-chosen
// dimension lives there. Absent key = never touched. Provenance is a separate
// axis (`IntentRow.provenance`).
//
// Also owns seeding the author's declared defaults. That is the axis
// `ui.intentStore` is deliberately *not* — a default is not user intent — so
// those helpers walk the UI's author-default overrides instead. `seedAuthorVisible` below is
// the one entry point where folium's `?? true` for a layer whose author
// declared nothing is spelled out.
//
// The intent vocabulary (INTENT / LIVE / STYLE_KEYS / IntentKey) and the
// intent-domain types sunk to `core/layer/intent.ts` — re-exported
// here so every `ui/intent.js` import keeps working unchanged.
import { LIVE } from "../domain/dimensionVocabulary.js";
import { writeIntent } from "../domain/intentWrite.js";
import type { LayerUI } from "./surface.js";
import {
  ICON_KIND,
  INTENT,
  type IconIntent,
  type IconKind,
  type IntentKey,
  type LayerIntent,
  type LayerRecord,
} from "#core/layer/index.js";

/** Write one intent dimension (value only — no provenance mark). */
const setIntent = <K extends IntentKey>(
  ui: LayerUI,
  id: string,
  key: K,
  value: NonNullable<LayerIntent[K]>,
): void => {
  writeIntent(ui.intentStore, { op: "setValue", id, key, value });
};

/** Read one intent dimension. */
const getIntent = <K extends IntentKey>(
  ui: LayerUI,
  id: string,
  key: K,
): LayerIntent[K] | undefined => {
  return ui.intentStore.get(id, key);
};

/** Typed string-axis read (`LayerIntentStore.getString`): the intent-axis
 *  single source for string dimensions — readers never re-spell the
 *  `typeof` narrowing. Absent/wrong-typed stored values read undefined. */
const getIntentString = <K extends IntentKey>(
  ui: LayerUI,
  id: string,
  key: K,
): string | undefined => ui.intentStore.getString(id, key);

/** Typed number-axis read (`LayerIntentStore.getNumber`): explicit 0 is
 *  live; absent/wrong-typed stored values read undefined. */
const getIntentNumber = <K extends IntentKey>(
  ui: LayerUI,
  id: string,
  key: K,
): number | undefined => ui.intentStore.getNumber(id, key);

/** Seed the author's declared visibility for one layer.
 *  `?? true` is folium's own default for a layer whose author declared
 *  nothing — this helper is the only place that fallback is spelled out. */
const seedAuthorVisible = (ui: LayerUI, layerInfo: LayerRecord): void => {
  ui.setAuthorVisible(layerInfo.id, layerInfo.show ?? true);
};

export {
  ICON_KIND,
  INTENT,
  LIVE,
  getIntent,
  getIntentNumber,
  getIntentString,
  seedAuthorVisible,
  setIntent,
};
export type { IconIntent, IntentKey, IconKind };
