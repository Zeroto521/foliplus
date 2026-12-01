// Shared SearchControl logic scaffolding — coordinate parsing, called by
// ./search.ts and ./history.ts. Moved from logic.ts.
import type {
  LayerIndexEntry,
  ResultItem,
  SearchHistoryEntry,
  SearchType,
} from "../type.js";
import { type OwnedLayers } from "./owned.js";
import { type RequestGates } from "./request.js";
import { COORD_BOUNDS } from "#core/geo/index.js";
import type { SuggestItem } from "#core/geocode/index.js";
import { type ControlEnv } from "#core/lifecycle/index.js";
import type { ConfigSearch } from "#foliplus/config-schema.js";
import type { Cache } from "#platform/cache.js";
import type { Debounced } from "#platform/debounce.js";
import type { Floating } from "#platform/floating.js";
import type { Timers } from "#platform/type.js";

/**
 * Subset of SearchControl state used by the logic functions (decouples the
 * types). The request gate (`RequestGates`) and the owned-layer registry
 * (`OwnedLayers`) are composed rather than redeclared: one source for the
 * fields every async read and every layer reclaim reads.
 */
interface SearchControlState extends RequestGates, OwnedLayers {
  inp: HTMLInputElement;
  mode: SearchType;
  modeBtn: HTMLElement;
  modeBtns?: Record<SearchType, HTMLElement>;
  cachedSuggestions: Cache<string, SuggestItem[]>;
  searchHistory: SearchHistoryEntry[];
  panelWrap: HTMLElement | null;
  /** The mounted floating lifecycle for the result panel (mountFloating). */
  panelFloating: Floating | null;
  selectedIdx: number;
  currentItems: ResultItem[];
  lastSuggestFetch: number;
  timers: Timers;
  suggestAbortController: AbortController | null;
  debouncedFetch: Debounced;
  ctrl: HTMLElement;
  /** Layer-search state: monotonic build seq + one view subscription. */
  layerSeq: number;
  /** True while the result panel is dismissed: late view/debounce callbacks
   *  are refused until an expand or fresh input re-arms LAYER results. */
  layerSuspended?: boolean;
  layerUnsubscribe?: (() => void) | null;
  /** Cached public-view index, rebuilt only when view.version changes. */
  layerIndex?: readonly LayerIndexEntry[];
  layerIndexVersion?: number;
  /** Optional aria-live announcer installed by the entry module. */
  announce?: (message: string) => void;
}

/** Full context for logic functions — the control's runtime state plus the
 *  ControlEnv the factory carries (config / T / _ / log). Reuses the canonical
 *  ControlEnv rather than redefining the same shape. */
type SearchControlCtx = SearchControlState & ControlEnv<ConfigSearch>;

/**
 * Parse raw coordinate input into a validated longitude/latitude pair.
 * Full-width commas and all whitespace are ignored, so "120,32",
 * "120, 32" and "120\uff0c32" all resolve to the same location.
 * Returns null when the input is not a valid in-range coordinate pair.
 */
const parseCoord = (raw: string): { lng: number; lat: number } | null => {
  const parts = raw
    .replace(/\uff0c/g, ",")
    .replace(/\s+/g, "")
    .split(",")
    .map(Number);

  if (parts.length < 2 || isNaN(parts[0]) || isNaN(parts[1])) return null;
  const lng = parts[0];
  const lat = parts[1];
  if (
    lng < -COORD_BOUNDS.LON ||
    lng > COORD_BOUNDS.LON ||
    lat < -COORD_BOUNDS.LAT ||
    lat > COORD_BOUNDS.LAT
  ) {
    return null;
  }
  return { lng, lat };
};

export { parseCoord };
export type { SearchControlCtx };
