// SearchControl logic entry — re-exports ./search.ts, ./history.ts and
// ./lifecycle.ts so the `./logic.js` import surface stays intact.
export {
  attachSearchDelIcon,
  fetchSuggestions,
  initDebouncedFetch,
  positionPanel,
  removePanel,
  renderResults,
  searchAddress,
  searchCoord,
} from "./search.js";

export { destroyControl } from "./lifecycle.js";
export { REQUEST_PATH, retireRequest } from "./request.js";
export { removeMarkerLayers } from "./owned.js";

export {
  disposeHistory,
  flushHistory,
  loadHistory,
  recordHistorySearch,
  renderHistory,
  saveHistory,
} from "./history.js";
