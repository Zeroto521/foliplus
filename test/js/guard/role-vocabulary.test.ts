// test/js/guard/role-vocabulary -- the role vocabulary is exactly overlay/base.
//
// ROLE is persisted in the order document and read by the panel, so a third
// value (or a renamed key) must fail here instead of drifting between the JS
// table, its derived LayerRole type and every consumer.
import { describe, expect, expectTypeOf, it } from "vitest";
import { type LayerRole, ROLE } from "#core/layer/index.js";

const EXPECTED_KEYS = ["BASE", "OVERLAY"] as const;
const EXPECTED_VALUES = ["base", "overlay"] as const;

/** Every problem with one role table: the closed key set, the closed value set
 *  and one value per key. Pure, so a fake table can prove each rule fails. */
const roleProblems = (table: Readonly<Record<string, string>>): string[] => {
  const problems: string[] = [];
  const keys = Object.keys(table).sort();
  const values = Object.values(table).sort();
  if (keys.join() !== [...EXPECTED_KEYS].sort().join()) {
    problems.push(`keys ${keys.join()} != ${[...EXPECTED_KEYS].sort().join()}`);
  }
  if (values.join() !== EXPECTED_VALUES.join()) {
    problems.push(`values ${values.join()} != ${EXPECTED_VALUES.join()}`);
  }
  if (new Set(values).size !== values.length) {
    problems.push("duplicate role value");
  }
  return problems;
};

describe("role vocabulary", () => {
  it("has exactly the two role values, overlay and base", () => {
    expect(roleProblems(ROLE)).toEqual([]);
  });

  it("names each value once under the two expected keys", () => {
    expect(Object.keys(ROLE).sort()).toEqual([...EXPECTED_KEYS].sort());
    expect(new Set(Object.values(ROLE)).size).toBe(Object.values(ROLE).length);
  });

  it("keeps LayerRole derived from the table", () => {
    expectTypeOf<LayerRole>().toEqualTypeOf<"overlay" | "base">();
  });

  // Negative controls: the real table above must not be the only input the
  // checker ever sees, otherwise a checker that always returns [] passes too.
  it("rejects a third role value (negative fixture)", () => {
    expect(roleProblems({ ...ROLE, THIRD: "third" })).toEqual([
      expect.stringContaining("keys "),
      expect.stringContaining("values "),
    ]);
  });

  it("rejects a renamed key (negative fixture)", () => {
    expect(roleProblems({ OVERLAY: "overlay", BOTTOM: "base" })).toEqual([
      expect.stringContaining("keys "),
    ]);
  });

  it("rejects a duplicated value (negative fixture)", () => {
    // The value-set rule also fires here, so pin the uniqueness message itself:
    // deleting the `new Set(values)` check must turn this case red.
    expect(roleProblems({ BASE: "base", OVERLAY: "base" })).toEqual([
      expect.stringContaining("values "),
      "duplicate role value",
    ]);
  });
});
