// test/js/guard/shared/guardHygiene.test.ts — every teeth-bearing guard registers a probe that reports.
import {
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

  it("rejects a probe that cannot fail (negative fixture)", () => {
    expect(() =>
      assertProbesReport([{ name: "probe:toothless", violations: () => [] }]),
    ).toThrow(/vacuous scan: probe:toothless/);
  });

  it("rejects a duplicate probe name without changing the registry (negative fixture)", () => {
    const names = registeredGuardProbes().map(probe => probe.name);
    expect(() =>
      registerGuardProbe({ name: names[0], violations: () => ["injected"] }),
    ).toThrow(/duplicate guard probe/);
    expect(registeredGuardProbes().map(probe => probe.name)).toEqual(names);
  });

  it("hands out a fresh copy, never the internal probe array", () => {
    expect(registeredGuardProbes()).not.toBe(registeredGuardProbes());
    expect(registeredGuardProbes()).toEqual(registeredGuardProbes());
  });
});
