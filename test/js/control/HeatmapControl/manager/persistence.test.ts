// Persistence round-trip guard — the field list is single-sourced in
// `SAVED_FIELDS`: `parseSavedConfig` uses it as the entry whitelist and
// `toSavedConfig` writes exactly those keys. These tests pin the two together
// through the public load/apply/save surface: a field added on one side and
// forgotten on the other must fail, not silently drift.
import { makeManager } from "../fixture.js";
import { beforeEach, describe, expect, it } from "vitest";
import * as Storage from "#platform/storage.js";
import * as CONST from "#control/HeatmapControl/const.js";
import { openSavedConfigRecord } from "#control/HeatmapControl/manager/persistence.js";

/** A manager-like state that satisfies ManagerLike with every field at a
 *  non-default value, so a round-trip on each field actually changes it. */
const NON_DEFAULT: Record<string, unknown> = {
  version: 99,
  layerId: "layer-7",
  agg: "avg",
  method: "quantile",
  scheme: "Blues",
  numClasses: 9,
  borderWeight: 2.5,
  borderColor: "#112233",
  labelShow: true,
  labelColor: "#aabbcc",
  labelSize: 14,
  labelFormat: "comma",
  field: "height",
};

/** Override the manager's live state with a partial. */
const withState = (
  mgr: ReturnType<typeof makeManager>,
  over: Partial<Record<string, unknown>>,
) => {
  for (const [k, v] of Object.entries(over)) {
    (mgr as unknown as Record<string, unknown>)[k] = v;
  }
  return mgr;
};

/** The envelope payload exactly as the write side saved it, before parsing. */
const savedData = (mgr: ReturnType<typeof makeManager>): Record<string, unknown> => {
  mgr.saveConfig();
  const stored = Storage.loadRecord<{
    version?: number;
    data?: Record<string, unknown>;
  }>(CONST.STORAGE.KEY);
  expect(stored?.version).toBe(CONST.RECORD_VERSION);
  expect(stored?.data).toBeDefined();
  return stored!.data!;
};

beforeEach(() => {
  localStorage.clear();
});

describe("saved-config round-trip", () => {
  it("round-trips every field the write side saves through load", () => {
    const mgr = makeManager();
    withState(mgr, NON_DEFAULT);
    const written = savedData(mgr);
    // Guards the fixture itself: every field really is overridden.
    expect(Object.keys(written).sort()).toEqual(Object.keys(NON_DEFAULT).sort());
    const loaded = mgr.loadSavedConfig() as Record<string, unknown>;
    // A field toSavedConfig writes but SAVED_FIELDS omits is dropped by the
    // parse whitelist, so this loop is the drift counterexample.
    for (const [key, value] of Object.entries(written)) {
      expect(loaded[key], key).toEqual(value);
    }
  });

  it("drops a key the field list does not name (the parser is the whitelist)", () => {
    const mgr = makeManager();
    withState(mgr, NON_DEFAULT);
    const written = savedData(mgr);
    window.localStorage.setItem(
      CONST.STORAGE.KEY,
      JSON.stringify({
        version: CONST.RECORD_VERSION,
        data: { ...written, bogus: 1 },
      }),
    );
    // The kernel parsed the envelope when the record was registered; a raw
    // rewrite after that is not re-read until the next page load.
    const reloaded = makeManager();
    const loaded = reloaded.loadSavedConfig() as Record<string, unknown>;
    expect(loaded).not.toHaveProperty("bogus");
    expect(Object.keys(loaded).sort()).toEqual(Object.keys(written).sort());
  });

  it("survives a full manager -> record -> apply round-trip without changing state", () => {
    const mgr = makeManager();
    withState(mgr, NON_DEFAULT);
    const before = savedData(mgr);
    const fresh = makeManager();
    fresh.applySavedConfig(fresh.loadSavedConfig()!);
    expect(savedData(fresh)).toEqual(before);
  });
});

describe("saved-config record ownership", () => {
  it("shares one record per map and releases it only with the last owner", () => {
    const map = { getContainer: () => ({ id: "shared-map" }) } as never;
    const mgr = withState(makeManager(), NON_DEFAULT);
    const first = openSavedConfigRecord(map);
    const second = openSavedConfigRecord(map);
    first.save(mgr);
    // The second instance reads the same authority, not a private copy.
    expect(second.load()).toEqual(first.load());
    first.dispose();
    // Still registered: the surviving owner keeps writing.
    second.save(mgr);
    second.dispose();
    // The last owner released the codec; a remount parses the stored slice.
    const third = openSavedConfigRecord(map);
    expect(third.load()).not.toBeNull();
    third.dispose();
  });
});
