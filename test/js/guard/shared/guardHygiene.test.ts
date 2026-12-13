// test/js/guard/shared/guardHygiene.test.ts — every teeth-bearing guard registers a probe that reports.
import {
  type GuardProbe,
  assertProbesReport,
  registerGuardProbe,
  registeredGuardProbes,
} from "./guardHygiene.js";
import "./guardProbes.js";
import { describe, expect, it } from "vitest";

/** One entry per guard that already carries a counter-proof or negative
 *  fixture. A removed probe fails here (stale), a new one must be added here. */
const EXPECTED = [
  "author-name-single-write:second-write",
  "nested-depth-clamp:over-depth-input",
  "style-provenance-literal:bare-literal",
  "invariant-registry:priority-chain-reorg",
];

describe("guard hygiene probes", () => {
  it("registers exactly the probes of the teeth-bearing guards", () => {
    const names = registeredGuardProbes().map(probe => probe.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual(EXPECTED);
  });

  it("every registered probe reports a violation", () => {
    assertProbesReport(registeredGuardProbes());
  });

  it("hands out frozen probe objects, not only a frozen array", () => {
    const probes = registeredGuardProbes();
    expect(probes.length).toBeGreaterThan(0);
    for (const probe of probes) expect(Object.isFrozen(probe)).toBe(true);
  });

  it("rejects a probe that cannot fail (negative fixture)", () => {
    expect(() =>
      assertProbesReport([{ name: "probe:toothless", violations: () => [] }]),
    ).toThrow(/vacuous scan: probe:toothless/);
  });

  it("rejects a duplicate probe name without touching the registry", () => {
    const before = registeredGuardProbes().length;
    expect(() =>
      registerGuardProbe({ name: EXPECTED[0], violations: () => ["duplicate"] }),
    ).toThrow(/duplicate guard probe/);
    expect(registeredGuardProbes()).toHaveLength(before);
  });

  it("hands out a frozen copy, so a caller cannot mutate the registry", () => {
    const list = registeredGuardProbes();
    expect(Object.isFrozen(list)).toBe(true);
    expect(() =>
      (list as GuardProbe[]).push({
        name: "probe:injected",
        violations: () => ["x"],
      }),
    ).toThrow();
    expect(registeredGuardProbes().map(probe => probe.name)).toEqual(EXPECTED);
  });
});
