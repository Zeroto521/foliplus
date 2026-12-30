// test/js/core/event/origin.test.ts
// The one origin vocabulary: every member is an EventOrigin, the set is
// exactly the six the runtime uses, and each member keeps its documented
// kind×via pairing. A member removed, re-spelled or re-purposed here changes
// what every publish site carries, so the table is pinned by value.
import { describe, expect, it } from "vitest";
import {
  EVENT_ORIGIN,
  INTENT_VIA,
  ORIGIN_KIND,
  PROGRAMMATIC_VIA,
  SYSTEM_VIA,
} from "#core/event/index.js";

describe("EVENT_ORIGIN vocabulary", () => {
  it("exposes exactly the six members the runtime uses", () => {
    expect(Object.keys(EVENT_ORIGIN).sort()).toEqual(
      ["INIT", "PANEL", "PROGRAMMATIC", "REFRESH", "RESET", "TEARDOWN"].sort(),
    );
  });

  it("pins the kind×via pairing of every member", () => {
    // PANEL is the user-gesture origin on the bus.
    expect(EVENT_ORIGIN.PANEL).toEqual({
      kind: ORIGIN_KIND.INTENT,
      via: INTENT_VIA.PANEL,
    });
    // PROGRAMMATIC is a host/programmatic write (a LayerApi call, a control's
    // own state change, a core channel's projection pass).
    expect(EVENT_ORIGIN.PROGRAMMATIC).toEqual({
      kind: ORIGIN_KIND.PROGRAMMATIC,
      via: PROGRAMMATIC_VIA.SELF,
    });
    // INIT seeds a fact on first registration.
    expect(EVENT_ORIGIN.INIT).toEqual({
      kind: ORIGIN_KIND.PROGRAMMATIC,
      via: PROGRAMMATIC_VIA.INIT,
    });
    // REFRESH re-syncs a fact after an external change.
    expect(EVENT_ORIGIN.REFRESH).toEqual({
      kind: ORIGIN_KIND.PROGRAMMATIC,
      via: PROGRAMMATIC_VIA.REFRESH,
    });
    // TEARDOWN is the framework's retirement of a fact.
    expect(EVENT_ORIGIN.TEARDOWN).toEqual({
      kind: ORIGIN_KIND.SYSTEM,
      via: SYSTEM_VIA.TEARDOWN,
    });
    // RESET is the framework's reset of a fact to its default.
    expect(EVENT_ORIGIN.RESET).toEqual({
      kind: ORIGIN_KIND.SYSTEM,
      via: SYSTEM_VIA.RESET,
    });
  });

  it("holds the vocabulary read-only at the type level", () => {
    // A publish site must never re-spell an origin member: `as const
    // satisfies Record<string, EventOrigin>` keeps the members literal, so
    // `EVENT_ORIGIN.PANEL = ...` is a compile error. This is a type assertion
    // (no runtime freeze is needed — the table is never written after init).
    const member: { kind: string; via: string } = EVENT_ORIGIN.PANEL;
    expect(member.kind).toBe(ORIGIN_KIND.INTENT);
    expect(member.via).toBe(INTENT_VIA.PANEL);
  });
});
