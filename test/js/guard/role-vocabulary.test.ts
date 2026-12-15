// test/js/guard/role-vocabulary -- the role vocabulary is exactly overlay/base.
//
// ROLE is persisted in the order document and read by the panel, so a third
// value (or a renamed key) must fail here instead of drifting between the JS
// table, its derived LayerRole type and every consumer.
import { describe, expect, it } from "vitest";
import { ROLE } from "#core/layer/index.js";

const ROLE_VALUES = Object.values(ROLE);

describe("role vocabulary", () => {
  it("has exactly the two role values, overlay and base", () => {
    expect([...ROLE_VALUES].sort()).toEqual(["base", "overlay"]);
  });

  it("names each value once under the two expected keys", () => {
    expect(Object.keys(ROLE).sort()).toEqual(["BASE", "OVERLAY"]);
    expect(new Set(ROLE_VALUES).size).toBe(ROLE_VALUES.length);
  });
});
