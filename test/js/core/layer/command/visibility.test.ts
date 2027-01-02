// test/js/core/layer/command/visibility - the core visibility commit:
// intent/policy/effective resolution, authorization, carrier outcome, failure
// and the intent-write order.
import { describe, expect, it, vi } from "vitest";
import {
  type LayerRecord,
  type VisibilityCarrier,
  commitVisibility,
  resolveShown,
  writeVisibilityIntent,
} from "#core/layer/index.js";

type CommitPorts = Parameters<typeof commitVisibility>[1];
type IntentPorts = Parameters<typeof writeVisibilityIntent>[2];

const entry = (id = "a"): LayerRecord => ({ id, kind: "vector" }) as LayerRecord;

const carrier = (current: boolean | null, isLanded = true) => {
  const write = vi.fn(() => isLanded);
  const read = vi.fn(() => current);
  return { carrier: { read, write } as VisibilityCarrier, read, write };
};

const baseline = (isMoved = false) => {
  const record = vi.fn(() => isMoved);
  return { change: { record } as CommitPorts["change"], record };
};

const ports = (overrides: Partial<CommitPorts> = {}) => ({
  intentOf: () => ({ value: undefined as boolean | undefined, isOwned: false }),
  authorVisibleOf: () => true,
  policyOf: () => true,
  carrierOf: () => carrier(false).carrier,
  change: baseline().change,
  ...overrides,
});

describe("resolveShown", () => {
  it("lets the user's own choice win over the author default", () => {
    expect(resolveShown({ value: true, isOwned: true }, false, true)).toEqual({
      isIntentVisible: true,
      isAuthorised: true,
      isEffectiveShown: true,
    });
  });

  it("reads a stored value as a user choice even without provenance", () => {
    expect(resolveShown({ value: false, isOwned: false }, true, true)).toEqual({
      isIntentVisible: false,
      isAuthorised: true,
      isEffectiveShown: false,
    });
  });

  it("falls back to the author default", () => {
    expect(resolveShown({ value: undefined, isOwned: false }, false, true)).toEqual({
      isIntentVisible: false,
      isAuthorised: true,
      isEffectiveShown: false,
    });
  });

  it("does not authorize a write with no observed author default", () => {
    expect(resolveShown({ value: undefined, isOwned: false }, undefined, true)).toEqual(
      {
        isIntentVisible: true,
        isAuthorised: false,
        isEffectiveShown: true,
      },
    );
  });

  it("folds policy into the effective value, never into intent", () => {
    expect(resolveShown({ value: true, isOwned: true }, true, false)).toEqual({
      isIntentVisible: true,
      isAuthorised: true,
      isEffectiveShown: false,
    });
  });
});

describe("commitVisibility", () => {
  it("writes the carrier when the effective value differs", () => {
    const { carrier: face, write } = carrier(true);
    const { change, record } = baseline(true);
    const result = commitVisibility(
      entry(),
      ports({
        intentOf: () => ({ value: false, isOwned: true }),
        carrierOf: () => face,
        change,
      }),
    );
    expect(write).toHaveBeenCalledWith(false);
    expect(record).toHaveBeenCalledWith("a", false);
    expect(result).toEqual({
      ok: true,
      commit: {
        id: "a",
        kind: "vector",
        entry: entry(),
        hasWrittenVisible: true,
        hasIntentMoved: true,
        isIntentVisible: false,
      },
    });
  });

  it("does not write when the carrier already matches", () => {
    const { carrier: face, write } = carrier(true);
    const result = commitVisibility(entry(), ports({ carrierOf: () => face }));
    expect(write).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: true, commit: { hasWrittenVisible: false } });
  });

  it("does not write without authorization", () => {
    const { carrier: face, write } = carrier(false);
    commitVisibility(
      entry(),
      ports({
        intentOf: () => ({ value: undefined, isOwned: false }),
        authorVisibleOf: () => undefined,
        carrierOf: () => face,
      }),
    );
    expect(write).not.toHaveBeenCalled();
  });

  it("does not write without a carrier", () => {
    const { carrier: face, write } = carrier(null);
    const result = commitVisibility(entry(), ports({ carrierOf: () => face }));
    expect(write).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: true, commit: { hasWrittenVisible: false } });
  });

  it("keeps a write that reported no real change out of the outcome", () => {
    const { carrier: face } = carrier(false, false);
    const result = commitVisibility(entry(), ports({ carrierOf: () => face }));
    expect(result).toMatchObject({ ok: true, commit: { hasWrittenVisible: false } });
  });

  it("turns a throwing carrier into a failure with no baseline move", () => {
    const { change, record } = baseline();
    const error = new Error("carrier failed");
    const result = commitVisibility(
      entry(),
      ports({
        carrierOf: () => ({
          read: () => false,
          write: () => {
            throw error;
          },
        }),
        change,
      }),
    );
    expect(result).toEqual({ ok: false, error });
    expect(record).not.toHaveBeenCalled();
  });
});

describe("writeVisibilityIntent", () => {
  const intentPorts = () => {
    const calls: string[] = [];
    const ports: IntentPorts = {
      has: vi.fn(() => true),
      setIntent: vi.fn((id: string, isVisible: boolean) => {
        calls.push(`intent:${id}:${isVisible}`);
      }),
      setHiddenFact: vi.fn((id: string, isHidden: boolean) => {
        calls.push(`hidden:${id}:${isHidden}`);
      }),
      bumpVersion: vi.fn(() => {
        calls.push("version");
      }),
      persist: vi.fn(() => {
        calls.push("persist");
      }),
    };
    return { ports, calls };
  };

  it("writes the value, the provenance-backed hidden fact, the version and the save in order", () => {
    const { ports: face, calls } = intentPorts();
    expect(writeVisibilityIntent("a", false, face)).toBe(true);
    expect(calls).toEqual(["intent:a:false", "hidden:a:true", "version", "persist"]);
  });

  it("refuses an unknown id before any write", () => {
    const { ports: face, calls } = intentPorts();
    face.has = () => false;
    expect(writeVisibilityIntent("missing", true, face)).toBe(false);
    expect(calls).toEqual([]);
  });
});
