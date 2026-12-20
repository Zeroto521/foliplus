// test/js/control/SearchControl/record — the search-history durable record:
// its merge rules, its stored-row validation and its owner handle.
import { describe, expect, it } from "vitest";
import { HISTORY, RECORD_VERSION } from "#control/SearchControl/const.js";
import {
  mergeHistoryEntries,
  openSearchHistoryRecord,
} from "#control/SearchControl/record.js";
import type { SearchHistoryEntry } from "#control/SearchControl/type.js";

/** One stored row with every current-format field, overridable. */
const row = (over: Partial<SearchHistoryEntry> = {}): SearchHistoryEntry => ({
  query: "Paris",
  type: "addr",
  coordDisplay: "2.3, 48.8",
  addrDisplay: "Paris, France",
  lng: 2.3,
  lat: 48.8,
  ts: 100,
  count: 1,
  ...over,
});

/** The stored key is fixed at module load; a fresh map object per test gets a
 *  fresh kernel, so each record reads the storage as this test left it. */
let seed = 0;
const newMap = () => {
  seed += 1;
  return { getContainer: () => ({ id: `search-record-${seed}` }) } as never;
};
const KEY = HISTORY.STORAGE_KEY;

describe("mergeHistoryEntries", () => {
  it("merges duplicate keys, sums counts and fills blank display fields", () => {
    const merged = mergeHistoryEntries([
      row({ ts: 100, count: 2, coordDisplay: "", addrDisplay: "Paris" }),
      row({ ts: 200, count: 3, coordDisplay: "2.3, 48.8", addrDisplay: "" }),
    ]);
    expect(merged).toEqual([
      row({ ts: 200, count: 5, coordDisplay: "2.3, 48.8", addrDisplay: "Paris" }),
    ]);
  });

  it("keeps the newest entry's fields when the older one comes last", () => {
    const merged = mergeHistoryEntries([
      row({ ts: 200, count: 3, addrDisplay: "Newest" }),
      row({ ts: 100, count: 2, addrDisplay: "Older" }),
    ]);
    expect(merged).toEqual([row({ ts: 200, count: 5, addrDisplay: "Newest" })]);
  });

  it("fills a newer entry's blank display from the older one", () => {
    const merged = mergeHistoryEntries([
      row({ ts: 200, coordDisplay: "", addrDisplay: "" }),
      row({ ts: 100, coordDisplay: "1.0, 2.0", addrDisplay: "Older addr" }),
    ]);
    expect(merged).toEqual([
      row({
        ts: 200,
        count: 2,
        coordDisplay: "1.0, 2.0",
        addrDisplay: "Older addr",
      }),
    ]);
  });

  it("keeps first-seen order and distinct type:query keys apart", () => {
    const merged = mergeHistoryEntries([
      row({ query: "120,32", type: "coord" }),
      row({ query: "A" }),
      row({ query: "120,32", type: "addr" }),
    ]);
    expect(merged.map(entry => `${entry.type}:${entry.query}`)).toEqual([
      "coord:120,32",
      "addr:A",
      "addr:120,32",
    ]);
  });
});

describe("search-history record", () => {
  it("reads an untouched record as an empty list", () => {
    window.localStorage.clear();
    const record = openSearchHistoryRecord(newMap(), "SearchControl");
    expect(record.read()).toEqual([]);
    record.dispose();
  });

  it("drops corrupt and legacy rows on read and collapses duplicates", () => {
    window.localStorage.clear();
    window.localStorage.setItem(
      KEY,
      JSON.stringify({
        version: RECORD_VERSION,
        entries: [
          row({ query: "kept" }),
          { label: "legacy", query: "old", type: "addr" },
          {
            query: "bad-type",
            type: "other",
            coordDisplay: "",
            addrDisplay: "",
            lng: 0,
            lat: 0,
            ts: 1,
            count: 1,
          },
          null,
          "string",
          row({ query: "dup", ts: 1, count: 1 }),
          row({ query: "dup", ts: 2, count: 2 }),
        ],
      }),
    );
    const record = openSearchHistoryRecord(newMap(), "SearchControl");
    expect(record.read()).toEqual([
      row({ query: "kept" }),
      row({ query: "dup", ts: 2, count: 3 }),
    ]);
    record.dispose();
  });

  it("treats a non-array payload as a missing domain and drops it on the next write", () => {
    window.localStorage.clear();
    window.localStorage.setItem(
      KEY,
      JSON.stringify({ version: RECORD_VERSION, entries: {} }),
    );
    const record = openSearchHistoryRecord(newMap(), "SearchControl");
    expect(record.read()).toEqual([]);
    expect(record.write([row({ query: "fresh" })])).toBe(true);
    // The unreadable slice is gone from the envelope, not carried along.
    expect(JSON.parse(window.localStorage.getItem(KEY)!)).toEqual({
      version: RECORD_VERSION,
      entries: [row({ query: "fresh" })],
    });
    record.dispose();
  });

  it("writes through immediately and keeps the envelope through flush/dispose", () => {
    window.localStorage.clear();
    const record = openSearchHistoryRecord(newMap(), "SearchControl");
    expect(record.write([row({ query: "first" })])).toBe(true);
    expect(JSON.parse(window.localStorage.getItem(KEY)!)).toEqual({
      version: RECORD_VERSION,
      entries: [row({ query: "first" })],
    });
    record.flush();
    record.dispose();
    expect(JSON.parse(window.localStorage.getItem(KEY)!)).toEqual({
      version: RECORD_VERSION,
      entries: [row({ query: "first" })],
    });
  });
});
