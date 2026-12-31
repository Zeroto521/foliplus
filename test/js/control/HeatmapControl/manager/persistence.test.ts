// Persistence round-trip guard — the field list is single-sourced in
// `SAVED_FIELDS`: `parseSavedConfig` uses it as the entry whitelist and
// `toSavedConfig` writes exactly those keys. These tests pin the two together
// through the public load/apply/save surface: a field added on one side and
// forgotten on the other must fail, not silently drift.
import { asInvalidInput } from "#test/control/fixture.js";
import { asDouble } from "#test/fixture.js";
import { makeManager } from "../fixture.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { persistenceKernelOf } from "#core/persistence/index.js";
import * as Storage from "#platform/storage.js";
import * as CONST from "#control/HeatmapControl/const.js";
import {
  applySavedConfig,
  openSavedConfigRecord,
  resolveClassifyMethod,
} from "#control/HeatmapControl/manager/persistence.js";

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
  isLabelShown: true,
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
    asDouble<Record<string, unknown>>(mgr)[k] = v;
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
    const map = { getContainer: () => ({ id: "shared-map" }) };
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

  it("keeps the record owner across a clear so a live handle can still save", () => {
    const map = { getContainer: () => ({ id: "clear-map" }) };
    const mgr = withState(makeManager(), NON_DEFAULT);
    const first = openSavedConfigRecord(map);
    first.save(mgr);
    const second = openSavedConfigRecord(map);
    first.clear();
    // A new instance after the clear joins the same writer, not a second owner.
    const third = openSavedConfigRecord(map);
    expect(first.save(mgr)).toBe(true);
    expect(third.save(mgr)).toBe(true);
    first.dispose();
    second.dispose();
    third.dispose();
  });
});

/** The manager-shaped state the parser/apply suites mutate. Defaults are the
 *  manager's in-memory ones, so an invalid field is observable as "unchanged". */
const stateLike = (over: Record<string, unknown> = {}) =>
  ({
    selectedLayerId: null,
    agg: "sum",
    method: "jenks",
    scheme: "Reds",
    numClasses: 5,
    borderWeight: 1,
    borderColor: "#000000",
    isLabelShown: false,
    labelColor: "#111111",
    labelSize: 12,
    labelFormat: "auto",
    field: "",
    state: { hasScanned: false },
    ...over,
  }) as Parameters<typeof applySavedConfig>[0];

describe("saved-config parser", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  /** Parse one raw payload through the record's public codec: seed the
   *  envelope, mount the record (its one read parses), read it back. */
  const roundTrip = (raw: unknown): Record<string, unknown> | null => {
    const map = { getContainer: () => ({ id: "parser-map" }) };
    window.localStorage.setItem(
      CONST.STORAGE.KEY,
      JSON.stringify({ version: CONST.RECORD_VERSION, data: raw }),
    );
    const record = openSavedConfigRecord(map);
    const loaded = record.load();
    record.dispose();
    return loaded as Record<string, unknown> | null;
  };

  it("refuses a payload that is not an object (the domain reads as missing)", () => {
    expect(roundTrip([1, 2])).toBeNull();
    expect(roundTrip("string")).toBeNull();
    expect(roundTrip(null)).toBeNull();
  });

  it("keeps only the known fields and validates each value", () => {
    const loaded = roundTrip({
      bogus: 1,
      version: 0,
      layerId: 7,
      agg: "median",
      method: "not-a-method",
      scheme: "",
      numClasses: 99,
      borderWeight: 99,
      borderColor: "",
      isLabelShown: "yes",
      labelColor: 3,
      labelSize: Number.NaN,
      labelFormat: "weird",
      field: "",
    });
    expect(loaded).toEqual({
      // numClasses clamped into [CLASS_COUNT.MIN, MAX], borderWeight into
      // [BORDER_WEIGHT.MIN, MAX] = [0, 10]; every invalid field dropped.
      numClasses: 9,
      borderWeight: 10,
    });
    expect(loaded).not.toHaveProperty("bogus");
    expect(loaded).not.toHaveProperty("version");
    expect(loaded).not.toHaveProperty("layerId");
    expect(loaded).not.toHaveProperty("method");
    expect(loaded).not.toHaveProperty("labelFormat");
  });

  it("keeps a valid payload, including the explicit null layer", () => {
    expect(
      roundTrip({
        version: 3,
        layerId: null,
        agg: "avg",
        method: "quantile",
        scheme: "Blues",
        numClasses: 2,
        borderWeight: 0.5,
        borderColor: "#abcdef",
        isLabelShown: true,
        labelColor: "#fedcba",
        labelSize: 20,
        labelFormat: "percent",
        field: "height",
      }),
    ).toEqual({
      version: 3,
      layerId: null,
      agg: "avg",
      method: "quantile",
      scheme: "Blues",
      numClasses: 2,
      borderWeight: 0.5,
      borderColor: "#abcdef",
      isLabelShown: true,
      labelColor: "#fedcba",
      labelSize: 20,
      labelFormat: "percent",
      field: "height",
    });
  });

  it("falls back to jenks for a method the classifier does not implement", () => {
    expect(resolveClassifyMethod("quantile")).toBe("quantile");
    expect(resolveClassifyMethod("made-up")).toBe("jenks");
    expect(resolveClassifyMethod(42)).toBe("jenks");
  });
});

describe("applySavedConfig", () => {
  it("applies the valid fields, resets the auto-select guard and invalidates the field cache", () => {
    const invalidate = vi.fn();
    const mgr = stateLike({ invalidateEffectiveField: invalidate });
    applySavedConfig(mgr, {
      layerId: "layer-2",
      agg: "avg",
      method: "quantile",
      scheme: "Blues",
      numClasses: 4,
      borderWeight: 2,
      borderColor: "#00ff00",
      isLabelShown: true,
      labelColor: "#0000ff",
      labelSize: 16,
      labelFormat: "int",
      field: "pop",
    });
    expect(mgr).toMatchObject({
      selectedLayerId: "layer-2",
      agg: "avg",
      method: "quantile",
      scheme: "Blues",
      numClasses: 4,
      borderWeight: 2,
      borderColor: "#00ff00",
      isLabelShown: true,
      labelColor: "#0000ff",
      labelSize: 16,
      labelFormat: "int",
      field: "pop",
    });
    expect(mgr.state.hasScanned).toBe(true);
    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it("leaves optionals alone when the record omits them, and tolerates a missing hook", () => {
    const mgr = stateLike({ layerId: "keep" });
    applySavedConfig(mgr, {});
    // Nothing applied, but the record existing still consumes the one-shot
    // guard, and the missing invalidate hook is simply skipped.
    expect(mgr.selectedLayerId).toBeNull();
    expect(mgr.state.hasScanned).toBe(true);
    expect(mgr.agg).toBe("sum");
  });

  it("ignores a payload that is not an object", () => {
    const mgr = stateLike();
    applySavedConfig(mgr, asInvalidInput<Parameters<typeof applySavedConfig>[1]>([]));
    expect(mgr.state.hasScanned).toBe(false);
  });
});

describe("saved-config record handle", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("clears the stored record", () => {
    const map = { getContainer: () => ({ id: "handle-map" }) };
    const record = openSavedConfigRecord(map);
    record.save(withState(makeManager(), NON_DEFAULT));
    expect(window.localStorage.getItem(CONST.STORAGE.KEY)).not.toBeNull();
    record.clear();
    expect(window.localStorage.getItem(CONST.STORAGE.KEY)).toBeNull();
    record.dispose();
  });

  it("writes a pending update on flush", () => {
    // `save` canonicalises through the parser and its `?? {}` fallback is not
    // reachable through any ManagerLike: toSavedConfig always returns an
    // object literal and parseSavedConfig returns null only for a non-object
    // payload (the guard at the top of the parser). So this pins the one
    // reachable path: an update made pending by another domain of the same
    // envelope is carried by flush.
    const map = { getContainer: () => ({ id: "flush-map" }) };
    const record = openSavedConfigRecord(map);
    const kernel = persistenceKernelOf(map);
    // A second domain on the same envelope: only the kernel can make the
    // record dirty outside the write-through save, and flush is what carries
    // it to storage.
    kernel
      .registerRecord<{ probe: number }>({
        key: CONST.STORAGE.KEY,
        version: CONST.RECORD_VERSION,
      })
      .domain("probe", {
        parse: (raw: unknown) => raw as number,
        serialize: (value: number) => value,
      })
      .submit(() => 7);
    record.flush();
    expect(
      JSON.parse(window.localStorage.getItem(CONST.STORAGE.KEY)!) as unknown,
    ).toEqual({ version: CONST.RECORD_VERSION, probe: 7 });
    record.dispose();
  });
});
