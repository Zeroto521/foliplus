// test/js/core/layer/z.transient — a transient entry extends the same layer
// ladder at its top instead of getting a second arithmetic.
import { describe, expect, it } from "vitest";
import { ROLE, entryTopZ, zFor, zForEntry } from "#core/layer/index.js";

const ordinarySlot = (index: number, count: number) => ({
  index,
  count,
  role: ROLE.OVERLAY,
});

const transientSlot = (ordinal: number, count: number, transientCount: number) => ({
  index: 0,
  count,
  role: ROLE.OVERLAY,
  transient: true,
  transientIndex: ordinal,
  transientCount,
});

describe("zForEntry transient slots", () => {
  it("prices an ordinary entry exactly as the existing ladder does", () => {
    for (const [index, count] of [
      [0, 1],
      [2, 5],
    ] as const) {
      expect(zForEntry(ordinarySlot(index, count))).toBe(zFor({ index, count }));
    }
  });

  it("keeps the entry index out of the transient price", () => {
    const a = zForEntry({ ...transientSlot(0, 2, 1), index: 0 });
    const b = zForEntry({ ...transientSlot(0, 2, 1), index: 7 });
    expect(a).toBe(b);
  });

  it("sits every transient above every ordinary entry", () => {
    for (const count of [0, 1, 3]) {
      for (let transientCount = 1; transientCount <= 3; transientCount++) {
        const topOrdinary =
          count === 0 ? zFor({ index: 0, count: 0 }) : zFor({ index: 0, count });
        for (let ordinal = 0; ordinal < transientCount; ordinal++) {
          expect(
            zForEntry(transientSlot(ordinal, count, transientCount)),
          ).toBeGreaterThan(topOrdinary);
        }
      }
    }
  });

  it("orders transients by ordinal: the newest (0) paints on top", () => {
    const newest = zForEntry(transientSlot(0, 2, 3));
    const middle = zForEntry(transientSlot(1, 2, 3));
    const oldest = zForEntry(transientSlot(2, 2, 3));
    expect(newest).toBeGreaterThan(middle);
    expect(middle).toBeGreaterThan(oldest);
  });

  it("defaults the transient tail width to one entry when unstated", () => {
    // A slot built outside the ordering pass may omit the tail counters: one
    // transient is the whole tail, so it sits exactly on the tail base.
    const bare = {
      index: -1,
      count: 2,
      role: ROLE.OVERLAY,
      transient: true,
    } as const;
    expect(zForEntry(bare)).toBe(zFor({ index: -1, count: 2 }));
    expect(zForEntry({ ...bare, transientIndex: 0 })).toBe(
      zFor({ index: -1, count: 2 }),
    );
  });

  it("prices the native-pane base above every entry, transient included", () => {
    const top = entryTopZ(2, 3);
    expect(top).toBe(zFor({ index: -1, count: 5 }));
    expect(top).toBeGreaterThan(zForEntry(transientSlot(0, 2, 3)));
    expect(top).toBeGreaterThan(zForEntry(ordinarySlot(0, 2)));
  });
});
