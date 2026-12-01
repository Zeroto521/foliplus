import { describe, expect, it } from "vitest";
import { PANEL_CLASS, VISUALLY_HIDDEN_CLASS } from "#ui/index.js";
import * as CONST from "#control/SearchControl/const.js";

describe("SEARCH_MODE", () => {
  it("defines search modes", () => {
    expect(CONST.SEARCH_MODE.COORD).toBe("coord");
    expect(CONST.SEARCH_MODE.ADDR).toBe("addr");
    expect(CONST.SEARCH_MODE.LAYER).toBe("layer");
  });
});

describe("ZOOM", () => {
  it("defines zoom levels", () => {
    expect(CONST.ZOOM.MAX).toBe(16);
    expect(CONST.ZOOM.MIN).toBe(12);
    expect(CONST.ZOOM.BASE).toBe(18);
  });
});

describe("AUTOCOMPLETE", () => {
  it("defines autocomplete settings", () => {
    expect(CONST.AUTOCOMPLETE.DEBOUNCE_MS).toBe(300);
    expect(CONST.AUTOCOMPLETE.MIN_CHARS).toBe(3);
    expect(CONST.AUTOCOMPLETE.MAX_ITEMS).toBe(5);
  });
});

describe("PARAM", () => {
  it("defines URL params", () => {
    expect(CONST.PARAM.Q).toBe("q");
    expect(CONST.PARAM.LAT).toBe("lat");
    expect(CONST.PARAM.LNG).toBe("lng");
  });
});

describe("SOURCE", () => {
  it("defines result source types", () => {
    expect(CONST.SOURCE.SUGGESTION).toBe("suggestion");
    expect(CONST.SOURCE.HISTORY).toBe("history");
  });
});

describe("HISTORY", () => {
  it("defines history config", () => {
    expect(CONST.HISTORY.MAX_ENTRIES).toBe(20);
    expect(CONST.HISTORY.MAX_DISPLAY).toBe(5);
  });

  it("scopes the storage key to the map container", () => {
    const containerId = globalThis.map.getContainer().id;
    // Asserts the shape (prefix + separator + id) from the same input the source
    // uses, so the expectation cannot drift from the template literal.
    expect(CONST.HISTORY.STORAGE_KEY).toBe(`foliplus_search_${containerId}`);
  });
});

describe("CLASSES", () => {
  it("defines CSS class constants", () => {
    expect(CONST.CLASSES.MAP_SEARCH).toBe("foliplus-search");
    expect(CONST.CLASSES.RESULT_PANEL).toBe("foliplus-search-result-panel");
    expect(CONST.CLASSES.MODE_GROUP).toBe("foliplus-search-mode-group");
    expect(CONST.CLASSES.LIVE_REGION).toBe("foliplus-search-live");
    expect(VISUALLY_HIDDEN_CLASS.ROOT).toBe("foliplus-visually-hidden");
    expect(PANEL_CLASS.ACTIVE).toBe("foliplus-is-active");
  });
});
