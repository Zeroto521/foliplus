// test/js/guard/shared/guardHygiene — a guard proves it can fail, not only that it passes.
//
// A guard that scans an empty set, or whose checker can never report, is green
// for the wrong reason. Each guard registers one probe: an injected bad input
// plus the checker it runs. guardHygiene.test.ts executes every probe and
// requires at least one violation, so "has teeth" is machine-checked instead
// of a review convention.
type GuardProbe = {
  /** Stable "<guard>:<case>" id; duplicates are rejected. */
  readonly name: string;
  /** The violations the guard's own checker reports for one injected input. */
  readonly violations: () => readonly string[];
};

const probes: GuardProbe[] = [];

/** Fail closed on an empty scan: a guard may not compare an empty set. */
const nonVacuous = <T>(items: readonly T[], label: string): readonly T[] => {
  if (items.length === 0) throw new Error(`vacuous scan: ${label} matched nothing`);
  return items;
};

const registerGuardProbe = (probe: GuardProbe): void => {
  if (probes.some(existing => existing.name === probe.name)) {
    throw new Error(`duplicate guard probe: ${probe.name}`);
  }
  probes.push(Object.freeze(probe));
};

/** A frozen copy: a caller can neither append to the registry nor rewrite one
 *  of its probes, so reads are safe against accidental mutation. */
const registeredGuardProbes = (): readonly GuardProbe[] =>
  Object.freeze(probes.map(probe => Object.freeze({ ...probe })));

/** Every probe must report on its injected input, otherwise it proves nothing. */
const assertProbesReport = (candidates: readonly GuardProbe[]): void => {
  for (const probe of nonVacuous(candidates, "registered guard probes")) {
    nonVacuous(probe.violations(), probe.name);
  }
};

export { assertProbesReport, nonVacuous, registerGuardProbe, registeredGuardProbes };
export type { GuardProbe };
