// test/js/control/SearchControl/logic/history.test.ts
// The versioned history storage envelope (the canonical history suite;
// recording and rendering live in history.record / history.render).
import { ctx, resetRequestClock } from "./history.fixture.js";
import { afterEach, describe, expect, it } from "vitest";
import { HISTORY, MODE, RECORD_VERSION } from "#control/SearchControl/const.js";
import {
  disposeHistory,
  flushHistory,
  loadHistory,
  saveHistory,
} from "#control/SearchControl/logic/history.js";
import type { SearchHistoryEntry } from "#control/SearchControl/type.js";

beforeEach(resetRequestClock);
// One record per map is shared across tests through the global map identity:
// release it after each test so the next seed is read at registration.
afterEach(disposeHistory);

describe("SearchControl history — versioned envelope", () => {
  describe("saveHistory — writes { version, entries }", () => {
    it("wraps the entries in a versioned record", () => {
      const entries: SearchHistoryEntry[] = [
        {
          query: "Paris",
          type: MODE.ADDR,
          coordDisplay: "",
          addrDisplay: "Paris, France",
          lng: 0,
          lat: 48.85,
          ts: 1000,
          count: 1,
        },
      ];
      saveHistory(ctx(), entries);
      const stored = JSON.parse(window.localStorage.getItem(HISTORY.STORAGE_KEY)!);
      expect(stored.version).toBe(RECORD_VERSION);
      expect(stored.entries).toEqual(entries);
    });

    it("writes an empty envelope for an empty history (still carries version)", () => {
      saveHistory(ctx(), []);
      const stored = JSON.parse(window.localStorage.getItem(HISTORY.STORAGE_KEY)!);
      expect(stored.version).toBe(RECORD_VERSION);
      expect(stored.entries).toEqual([]);
    });
  });

  describe("loadHistory — envelope + legacy bare array + corrupt", () => {
    it("reads the new { version, entries } envelope", () => {
      const entries: SearchHistoryEntry[] = [
        {
          query: "Paris",
          type: MODE.ADDR,
          coordDisplay: "",
          addrDisplay: "Paris",
          lng: 0,
          lat: 48.85,
          ts: 1000,
          count: 1,
        },
      ];
      window.localStorage.setItem(
        HISTORY.STORAGE_KEY,
        JSON.stringify({ version: RECORD_VERSION, entries }),
      );
      expect(loadHistory(ctx())).toEqual(entries);
    });

    it("discards an older/unknown version value instead of migrating", () => {
      const entries: SearchHistoryEntry[] = [
        {
          query: "Paris",
          type: MODE.ADDR,
          coordDisplay: "",
          addrDisplay: "Paris",
          lng: 0,
          lat: 48.85,
          ts: 1000,
          count: 1,
        },
      ];
      window.localStorage.setItem(
        HISTORY.STORAGE_KEY,
        JSON.stringify({ version: 999, entries }),
      );
      expect(loadHistory(ctx())).toEqual([]);
    });

    it("discards the legacy bare-array shape (no compatibility branch)", () => {
      // Pre-envelope shape: a bare array of complete current-format rows. It is
      // not a record of this generation, so it is dropped once rather than
      // re-read.
      const row: SearchHistoryEntry = {
        query: "",
        type: MODE.ADDR,
        coordDisplay: "",
        addrDisplay: "Paris",
        lng: 0,
        lat: 0,
        ts: 1000,
        count: 1,
      };
      window.localStorage.setItem(HISTORY.STORAGE_KEY, JSON.stringify([row]));
      expect(loadHistory(ctx())).toEqual([]);
    });

    it("returns [] for a corrupt envelope (entries missing)", () => {
      window.localStorage.setItem(
        HISTORY.STORAGE_KEY,
        JSON.stringify({ version: RECORD_VERSION }),
      );
      expect(loadHistory(ctx())).toEqual([]);
    });

    it("returns [] for an envelope whose entries is not an array", () => {
      window.localStorage.setItem(
        HISTORY.STORAGE_KEY,
        JSON.stringify({ version: RECORD_VERSION, entries: { not: "array" } }),
      );
      expect(loadHistory(ctx())).toEqual([]);
    });

    it("returns [] for a plain non-array value", () => {
      window.localStorage.setItem(HISTORY.STORAGE_KEY, JSON.stringify("string"));
      expect(loadHistory(ctx())).toEqual([]);
    });

    it("returns [] for malformed JSON (falls through to empty history)", () => {
      window.localStorage.setItem(HISTORY.STORAGE_KEY, "not-json");
      expect(loadHistory(ctx())).toEqual([]);
    });

    it("returns [] when storage is empty", () => {
      expect(loadHistory(ctx())).toEqual([]);
    });
  });

  describe("round-trip", () => {
    it("save then load returns the same entries (envelope is transparent)", () => {
      const entries: SearchHistoryEntry[] = [
        {
          query: "Paris",
          type: MODE.ADDR,
          coordDisplay: "",
          addrDisplay: "Paris",
          lng: 0,
          lat: 48.85,
          ts: 1000,
          count: 1,
        },
      ];
      saveHistory(ctx(), entries);
      expect(loadHistory(ctx())).toEqual(entries);
    });

    it("a bare-array record is discarded and the next save writes the envelope", () => {
      const row: SearchHistoryEntry = {
        query: "",
        type: MODE.ADDR,
        coordDisplay: "",
        addrDisplay: "Paris",
        lng: 0,
        lat: 0,
        ts: 1000,
        count: 1,
      };
      window.localStorage.setItem(HISTORY.STORAGE_KEY, JSON.stringify([row]));
      // Read: the old shape carries no record, so it reads empty and is
      // replaced by the new envelope on the next save.
      const loaded = loadHistory(ctx());
      expect(loaded).toEqual([]);
      saveHistory(ctx(), loaded);
      const stored = JSON.parse(window.localStorage.getItem(HISTORY.STORAGE_KEY)!);
      expect(stored.version).toBe(RECORD_VERSION);
      expect(Array.isArray(stored.entries)).toBe(true);
      expect(stored.entries).toEqual([]);
    });
  });

  describe("flushHistory — teardown safety", () => {
    it("entries survive the destroy() flush → reset sequence", () => {
      // Mirrors SearchControl.destroy(): flushHistory(ctx()) writes the current
      // history before the in-memory array is reset. With debounceMs=0 the
      // write is already durable at saveHistory time, so flushHistory is a
      // no-op safety net — but the flush-before-reset order is the convention
      // that keeps this teardown safe if the debounce window ever changes.
      const entries: SearchHistoryEntry[] = [
        {
          query: "Paris",
          type: MODE.ADDR,
          coordDisplay: "121.4700, 31.2300",
          addrDisplay: "Paris",
          lng: 121.47,
          lat: 31.23,
          ts: 2000,
          count: 1,
        },
      ];

      saveHistory(ctx(), entries);
      flushHistory();

      const stored = JSON.parse(window.localStorage.getItem(HISTORY.STORAGE_KEY)!);
      expect(stored.version).toBe(RECORD_VERSION);
      expect(Array.isArray(stored.entries)).toBe(true);
      expect(stored.entries).toEqual(entries);
    });

    it("is a no-op when nothing is pending since the last write", () => {
      // Conditional-flush semantic: flush only writes when a schedule() is
      // pending. A teardown that has nothing to save must not rewrite the
      // record — the disk copy stays untouched, so a later reset of memory
      // state cannot leak through a stale flush.
      const entries: SearchHistoryEntry[] = [
        {
          query: "Tokyo",
          type: MODE.ADDR,
          coordDisplay: "",
          addrDisplay: "Tokyo",
          lng: 139.69,
          lat: 35.68,
          ts: 1000,
          count: 1,
        },
      ];
      saveHistory(ctx(), entries);
      flushHistory();
      const afterFirst = window.localStorage.getItem(HISTORY.STORAGE_KEY);
      flushHistory();
      expect(window.localStorage.getItem(HISTORY.STORAGE_KEY)).toBe(afterFirst);
    });
  });
  describe("loadHistory / saveHistory — legacy bare-array rows", () => {
    /** Rows a post-scoped build writes, under the per-map key. */
    const scopedRows: SearchHistoryEntry[] = [
      {
        query: "",
        type: MODE.ADDR,
        coordDisplay: "",
        addrDisplay: "Scoped",
        lng: 1.0,
        lat: 50.0,
        ts: 1,
        count: 1,
      },
    ];

    /** Write one stored envelope. The kernel reads once per registration, so
     *  a second seed in the same test gets a fresh mount. */
    const store = (entries: object[]): void => {
      disposeHistory();
      localStorage.setItem(
        HISTORY.STORAGE_KEY,
        JSON.stringify({ version: RECORD_VERSION, entries }),
      );
    };

    it("drops partial rows an older version wrote instead of filling defaults", () => {
      // C7: old-version tolerance removed — a row missing any current-format
      // field is old data and is dropped, not defaulted.
      store([{ type: MODE.ADDR, addrDisplay: "Paris", lng: 0, lat: 0 }]);
      expect(loadHistory(ctx())).toEqual([]);
    });

    it("drops a partial coord entry with no display fields", () => {
      store([{ query: "120, 32", type: MODE.COORD, ts: 1000 }]);
      expect(loadHistory(ctx())).toEqual([]);
    });

    it("drops partial rows whose display fields are missing", () => {
      store([
        {
          query: "120,32",
          type: MODE.COORD,
          coordDisplay: "120.000000, 32.000000",
          ts: 500,
        },
        { query: "120,32", type: MODE.COORD, coordDisplay: "", ts: 900 },
      ]);
      expect(loadHistory(ctx())).toEqual([]);
    });

    it("drops null, non-object, and partial rows instead of crashing", () => {
      store([null, "text", 42, { type: MODE.ADDR, ts: 1000 }] as unknown as object[]);
      expect(loadHistory(ctx())).toEqual([]);
    });

    it("drops a row with no usable fields", () => {
      store([{}]);
      expect(loadHistory(ctx())).toEqual([]);
    });

    it("loads empty array when nothing is stored", () => {
      const entries = loadHistory(ctx());
      expect(entries).toEqual([]);
    });

    it("loads entries from localStorage", () => {
      const entries: SearchHistoryEntry[] = [
        {
          query: "Paris",
          type: "addr",
          coordDisplay: "121.4700, 31.2300",
          addrDisplay: "Paris",
          lng: 2.3,
          lat: 48.8,
          ts: 1000,
          count: 1,
        },
        {
          query: "121.47,31.23",
          type: "coord",
          coordDisplay: "121.4700, 31.2300",
          addrDisplay: "",
          lng: 121.47,
          lat: 31.23,
          ts: 2000,
          count: 1,
        },
      ];
      saveHistory(ctx(), entries);
      expect(loadHistory(ctx())).toEqual(entries);
    });

    it("returns empty array for corrupt data", () => {
      localStorage.setItem(HISTORY.STORAGE_KEY, "not json");
      expect(loadHistory(ctx())).toEqual([]);
    });

    it("reads history from the scoped key only", () => {
      store(scopedRows);
      const otherRows: SearchHistoryEntry[] = [
        {
          query: "",
          type: MODE.ADDR,
          coordDisplay: "",
          addrDisplay: "Other",
          lng: 9,
          lat: 9,
          ts: 1,
          count: 1,
        },
      ];
      localStorage.setItem(
        "foliplus_search_map-other",
        JSON.stringify({ version: RECORD_VERSION, entries: otherRows }),
      );
      expect(loadHistory(ctx()).map(e => e.addrDisplay)).toEqual(
        scopedRows.map(r => r.addrDisplay),
      );
    });

    it("keeps history separate per map container", () => {
      const rowsA = [scopedRows[0]];
      const rowsB: SearchHistoryEntry[] = [
        {
          query: "",
          type: MODE.ADDR,
          coordDisplay: "",
          addrDisplay: "Tokyo",
          lng: 0,
          lat: 0,
          ts: 1,
          count: 1,
        },
      ];
      localStorage.setItem(
        "foliplus_search_map-a",
        JSON.stringify({ version: RECORD_VERSION, entries: rowsA }),
      );
      localStorage.setItem(
        "foliplus_search_map-b",
        JSON.stringify({ version: RECORD_VERSION, entries: rowsB }),
      );
      // The container id feeds the scoped key directly; a second map must not
      // inherit the first map's row.
      Object.defineProperty(HISTORY, "STORAGE_KEY", { value: "foliplus_search_map-a" });
      window.map = { ...window.map };
      const mapA = loadHistory(ctx());
      expect(mapA.map(e => e.addrDisplay)).toEqual(["Scoped"]);
      disposeHistory();
      Object.defineProperty(HISTORY, "STORAGE_KEY", { value: "foliplus_search_map-b" });
      window.map = { ...window.map };
      const mapB = loadHistory(ctx());
      expect(mapB.map(e => e.addrDisplay)).toEqual(["Tokyo"]);
      // map-a's store survives map-b's read.
      expect(
        JSON.parse(localStorage.getItem("foliplus_search_map-a")!).entries.length,
      ).toBe(1);
    });

    it("returns empty array for non-array data", () => {
      localStorage.setItem(HISTORY.STORAGE_KEY, '"string"');
      expect(loadHistory(ctx())).toEqual([]);
    });

    it("drops old label-field rows instead of migrating them", () => {
      // C7: label was an old-format display field; rows carrying it are old
      // data and are dropped, not rewritten into coordDisplay/addrDisplay.
      store([
        {
          query: "Paris",
          type: "addr",
          label: "Paris, France",
          lng: 2.3,
          lat: 48.8,
          ts: 1000,
        },
        {
          query: "121.47,31.23",
          type: "coord",
          label: "121.4700, 31.2300",
          lng: 121.47,
          lat: 31.23,
          ts: 2000,
        },
      ]);
      expect(loadHistory(ctx())).toEqual([]);
    });

    it("saves an empty array when history is cleared", () => {
      const entries: SearchHistoryEntry[] = [
        {
          query: "A",
          type: "addr",
          coordDisplay: "",
          addrDisplay: "A",
          lng: 0,
          lat: 0,
          ts: 1,
          count: 1,
        },
      ];
      saveHistory(ctx(), entries);
      expect(loadHistory(ctx())).toHaveLength(1);
      saveHistory(ctx(), []);
      expect(loadHistory(ctx())).toEqual([]);
    });

    it("keeps complete rows with non-canonical coord keys distinct", () => {
      // C7: the load path no longer canonicalizes legacy raw-input keys, so
      // complete rows with distinct key strings stay distinct (only exact
      // type:query duplicates merge). Old rows with partial fields were already
      // dropped, but complete rows are kept verbatim.
      store([
        {
          query: "120, 32",
          type: "coord",
          coordDisplay: "120.000000, 32.000000",
          addrDisplay: "",
          lng: 120,
          lat: 32,
          ts: 111,
          count: 1,
        },
        {
          query: "120，32",
          type: "coord",
          coordDisplay: "120.000000, 32.000000",
          addrDisplay: "",
          lng: 120,
          lat: 32,
          ts: 222,
          count: 1,
        },
        {
          query: "120,32",
          type: "coord",
          coordDisplay: "120.000000, 32.000000",
          addrDisplay: "Hangzhou, China",
          lng: 120,
          lat: 32,
          ts: 333,
          count: 2,
        },
      ]);
      const loaded = loadHistory(ctx());
      expect(loaded).toHaveLength(3);
      expect(loaded.map(e => e.query)).toEqual(["120, 32", "120，32", "120,32"]);
    });

    it("keeps a coord key exactly as stored (no load-time canonicalization)", () => {
      store([
        {
          query: "121.47 , 31.23",
          type: "coord",
          coordDisplay: "",
          addrDisplay: "",
          lng: 121.47,
          lat: 31.23,
          ts: 1,
          count: 1,
        },
        {
          query: "Paris",
          type: "addr",
          coordDisplay: "",
          addrDisplay: "Paris, France",
          lng: 2.3,
          lat: 48.8,
          ts: 2,
          count: 1,
        },
      ]);
      const loaded = loadHistory(ctx());
      expect(loaded).toHaveLength(2);
      expect(loaded[0].query).toBe("121.47 , 31.23");
      // Address queries are never rewritten either.
      expect(loaded.find(e => e.type === "addr")?.query).toBe("Paris");
    });

    it("does not collapse out-of-range coord keys that fail to validate", () => {
      // Out-of-range values pass parseCoord's shape check but fail range validation,
      // so their keys stay as typed and distinct entries stay distinct.
      store([
        {
          query: "200,32",
          type: "coord",
          coordDisplay: "1.000000, 1.000000",
          addrDisplay: "",
          lng: 1,
          lat: 1,
          ts: 1,
          count: 1,
        },
        {
          query: "999,32",
          type: "coord",
          coordDisplay: "2.000000, 2.000000",
          addrDisplay: "",
          lng: 2,
          lat: 2,
          ts: 2,
          count: 1,
        },
      ]);
      const loaded = loadHistory(ctx());
      expect(loaded).toHaveLength(2);
      // Stored in insertion order, as loadHistory preserves it
      expect(loaded.map(e => e.lng)).toEqual([1, 2]);
      // Keys that fail to parse are never rewritten
      expect(loaded.map(e => e.query)).toEqual(["200,32", "999,32"]);
    });

    it("does not collapse a coord and an addr entry that share a key string", () => {
      store([
        {
          query: "120,32",
          type: "coord",
          coordDisplay: "120.000000, 32.000000",
          addrDisplay: "",
          lng: 120,
          lat: 32,
          ts: 1,
          count: 1,
        },
        {
          query: "120,32",
          type: "addr",
          coordDisplay: "120.000000, 32.000000",
          addrDisplay: "Somewhere",
          lng: 120,
          lat: 32,
          ts: 2,
          count: 1,
        },
      ]);
      const loaded = loadHistory(ctx());
      expect(loaded).toHaveLength(2);
      expect(loaded.filter(e => e.type === "coord")).toHaveLength(1);
      expect(loaded.filter(e => e.type === "addr")).toHaveLength(1);
    });

    it("keeps the newest-first order for non-duplicate entries", () => {
      const entries: SearchHistoryEntry[] = [
        {
          query: "Paris",
          type: "addr",
          coordDisplay: "",
          addrDisplay: "Paris",
          lng: 0,
          lat: 0,
          ts: 1,
          count: 1,
        },
        {
          query: "Berlin",
          type: "addr",
          coordDisplay: "",
          addrDisplay: "Berlin",
          lng: 0,
          lat: 0,
          ts: 2,
          count: 1,
        },
      ];
      saveHistory(ctx(), entries);
      expect(loadHistory(ctx())).toEqual(entries);
    });
  });

  describe("one record per map", () => {
    it("shares the authority across mounts and keeps the slice after release", () => {
      const entries: SearchHistoryEntry[] = [
        {
          query: "Paris",
          type: MODE.ADDR,
          coordDisplay: "",
          addrDisplay: "Paris",
          lng: 0,
          lat: 48.85,
          ts: 1000,
          count: 1,
        },
      ];
      saveHistory(ctx(), entries);
      // A second mount of the same map reads the same authority.
      expect(loadHistory(ctx())).toEqual(entries);
      disposeHistory();
      // A remount parses the stored slice again.
      expect(loadHistory(ctx())).toEqual(entries);
    });

    it("merges a same-key row whose incoming timestamp is newer", () => {
      disposeHistory();
      window.localStorage.setItem(
        HISTORY.STORAGE_KEY,
        JSON.stringify({
          version: RECORD_VERSION,
          entries: [
            {
              query: "Paris",
              type: MODE.ADDR,
              coordDisplay: "",
              addrDisplay: "",
              lng: 0,
              lat: 0,
              ts: 1,
              count: 1,
            },
            {
              query: "Paris",
              type: MODE.ADDR,
              coordDisplay: "1.0, 2.0",
              addrDisplay: "Paris",
              lng: 1,
              lat: 2,
              ts: 9,
              count: 2,
            },
          ],
        }),
      );
      const loaded = loadHistory(ctx());
      expect(loaded).toHaveLength(1);
      // The newer row wins timestamp/coordinates, counts are summed and the
      // missing display field falls back to the older row's value.
      expect(loaded[0]).toMatchObject({
        ts: 9,
        lng: 1,
        count: 3,
        addrDisplay: "Paris",
      });
    });
  });
});
