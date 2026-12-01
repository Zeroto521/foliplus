// SearchControl shared type definitions — decoupled from the entry module.
// Sub-modules (event.ts, logic.ts) import these instead of the index entry
// to avoid a type-level circular dependency (index → event → index).
import { type SearchMode, type SearchSource } from "./const.js";
import type { SuggestItem } from "#core/geocode/index.js";
import type { ListCursor } from "#core/interaction/index.js";
import type { BaseControl } from "#foliplus/BaseControl.js";
import type { Cache } from "#platform/cache.js";
import type { Debounced } from "#platform/debounce.js";
import type { Floating } from "#platform/floating.js";
import type { Timers } from "#platform/type.js";

/** Search type: coordinate pair or address keyword. */
type SearchType = SearchMode;

/** Cached address result: the raw item + its formatted display name. */
interface AddressResult {
  item: SuggestItem;
  displayName: string;
}

/** A single entry in the user's search history, persisted to localStorage. */
interface SearchHistoryEntry {
  /**
   * Dedup key: the user's address keyword, or a canonical "<lng>,<lat>" for
   * coordinates (whitespace and full-width commas normalized away, so variant
   * inputs for the same location share one entry).
   */
  query: string;
  /** Search type: coordinate pair or address keyword. */
  type: SearchType;
  /** Formatted coordinate display, e.g. "121.4700, 31.2300". */
  coordDisplay: string;
  /** Formatted address display, e.g. "Paris, France". */
  addrDisplay: string;
  /** Result longitude (WGS84). */
  lng: number;
  /** Result latitude (WGS84). */
  lat: number;
  /** Timestamp when this search was completed. */
  ts: number;
  /** Number of times this query has been searched (for popularity sorting). */
  count: number;
}

/** One layer row in the local search index — a projection of LayerAPI.view(). */
interface LayerIndexEntry {
  readonly id: string;
  readonly name: string;
  readonly role: string;
  readonly authorName?: string;
  readonly path: readonly string[];
  readonly order: number;
}

/** A rendered result item in the suggestions/history panel, shared by both sources. */
interface ResultItem {
  /** Source: live geocode result or saved history entry. */
  source: SearchSource;
  /** Layer-search identity — present when source === SOURCE.LAYER. */
  id?: string;
  role?: string;
  path?: readonly string[];
  matchedBy?: "name" | "authorName" | "path" | "id" | "substring";
  authorName?: string;
  /** Icon SVG to display. */
  icon: string;
  /** Primary display text (shown in RESULT_TEXT). */
  primaryText: string;
  /**
   * Value written into the input on click / keyboard select, also exposed
   * via the item's `data-query` attribute. For history entries this is the
   * panel display (`addrDisplay` for address, `coordDisplay` for coordinate)
   * so the input matches what the user clicked; for suggestions it is
   * absent, and the display text (`primaryText`) is used instead.
   */
  query?: string;
  /** Secondary coordinate display (shown in RESULT_COORD, null to hide). */
  coordDisplay: string | null;
  /** Click handler — returns true on success (panel should close), false if
   * blocked by an active mode (panel stays open, hint shown). */
  onClick: () => boolean;
}

/** Public shape of the SearchControl instance, shared across sub-modules. */
interface SearchControl extends BaseControl {
  container: HTMLElement;
  ctrl: HTMLElement;
  toggleBtn: HTMLElement;
  toolBar: HTMLElement;
  modeBtn: HTMLElement;
  /** Three-segment mode switch (coord / addr / layer). */
  modeBtns: Record<SearchType, HTMLElement>;
  inp: HTMLInputElement;
  clearBtn: HTMLElement;
  debouncedFetch: Debounced;
  cachedSuggestions: Cache<string, SuggestItem[]>;
  searchHistory: SearchHistoryEntry[];
  scrollTargets: Array<Element | Window>;
  repositionHandler: () => void;
  /** Request gate counters — one per async read path (see logic/request.ts). */
  addrSeq: number;
  suggestSeq: number;
  reverseSeq: number;
  /** True once destroyControl() ran; late async results must check it. */
  disposed: boolean;
  /** Layers this control created; teardown reclaims the whole set. */
  ownedLayers: Set<L.Layer>;
  suggestAbortController: AbortController | null;
  marker: L.Marker | null;
  delIcon: L.Marker | null;
  mode: SearchType;
  panelWrap: HTMLElement | null;
  /** The mounted floating lifecycle for the result panel (mountFloating). */
  panelFloating: Floating | null;
  selectedIdx: number;
  /** Shared list cursor — paints ARIA / active class from selectedIdx. */
  listCursor?: ListCursor | null;
  lastSuggestFetch: number;
  timers: Timers;
  currentItems: ResultItem[];
  /** Belt: opening this panel closes the open siblings of its exclusive group.
   *  Optional so logic-level tests that call bindEvents without buildDOM (which
   *  installs the registry entry) still compile and run. */
  foldGroupOpen?: () => void;
  setMode(newMode: string): void;
  searchLayers?: () => void;
  rebuildLayerResults?: (seq: number) => void;
  armLayerMode?: () => void;
  /** Layer mode: debounced local rebuild + public-view subscription. */
  /** Local layer index (rebuilt only on LAYER_VIEW_CHANGE). */
  layerIndex?: readonly LayerIndexEntry[];
  /** Monotonic build counter: stale results are dropped. */
  layerSeq: number;
  /** Detaches the LAYER_VIEW_CHANGE subscription. */
  layerUnsubscribe?: (() => void) | null;
  /** True between panel dismissal and the next reopen/fresh input. */
  layerSuspended?: boolean;
  /** View version the cached layer index was built from. */
  layerIndexVersion?: number;
  /** Optional aria-live announcer installed by the entry module. */
  announce?: (message: string) => void;
}

export type {
  AddressResult,
  LayerIndexEntry,
  ResultItem,
  SearchControl,
  SearchHistoryEntry,
  SearchType,
};
