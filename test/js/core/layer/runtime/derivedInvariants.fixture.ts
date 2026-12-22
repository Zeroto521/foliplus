// test/js/core/layer/runtime/derivedInvariants.fixture — shared invariants for list-backed derived indexes.
//
// The shape #2483 introduced (one ordered source list plus byId / position /
// base-boundary projections rebuilt by one commit point) recurs in every
// module that keeps an index beside a list. A test that only checks the
// happy-path getters after each mutator can miss a projection that a mutator
// forgot to rebuild; this helper compares every projection to the list and,
// optionally, to a full rebuild of the same list through the real constructor.
// It lives on the test side: production code stays free of assertion
// scaffolding, and a failure prints every mismatching field with both values
// instead of one opaque throw.

/** One ordered source list plus the projections derived from it. Every
 *  projection is optional so a caller asserts only what its module owns. */
export type DerivedIndexSnapshot<T> = {
  /** The ordered source list. */
  list: readonly T[];
  /** id → the entry at that id. */
  byId: ReadonlyMap<string, T>;
  /** Frozen id projection, when the module keeps one. */
  idsView?: readonly string[];
  /** id → live array position, when the module keeps one. */
  positionById?: ReadonlyMap<string, number>;
  /** First base position (or -1), when the module keeps a role boundary. */
  firstBaseIdx?: number;
};

/** Options for {@link assertDerivedAgree}. */
export type DerivedAgreeOptions<T> = {
  /** Failure label, e.g. "after moveToFront(o2)". */
  label?: string;
  /** Role predicate for the base boundary. Defaults to `entry.role === "base"`. */
  isBase?: (entry: T) => boolean;
  /** Full rebuild from the same list; every projection is also compared to it. */
  rebuild?: (list: readonly T[]) => DerivedIndexSnapshot<T>;
};

const quote = (value: unknown): string => JSON.stringify(value) ?? String(value);

const showIds = (ids: Iterable<string>): string =>
  `[${[...ids].map(quote).join(", ")}]`;

/** `role === "base"` without requiring the caller's entry type to declare it. */
const defaultIsBase = (entry: unknown): boolean =>
  (entry as { role?: unknown }).role === "base";

/** Every projection must agree with `snapshot.list` itself. */
function snapshotProblems<T extends { id: string }>(
  snapshot: DerivedIndexSnapshot<T>,
  isBase: (entry: T) => boolean,
): string[] {
  const problems: string[] = [];
  const ids = snapshot.list.map(entry => entry.id);

  const indexIds = [...snapshot.byId.keys()];
  if (indexIds.length !== ids.length) {
    problems.push(`byId has ${indexIds.length} rows for ${ids.length} list entries`);
  } else if (indexIds.some((id, i) => id !== ids[i])) {
    problems.push(`byId keys ${showIds(indexIds)} != list ids ${showIds(ids)}`);
  }
  snapshot.list.forEach((entry, i) => {
    const indexed = snapshot.byId.get(entry.id);
    if (indexed !== entry) {
      problems.push(
        `byId.get(${quote(entry.id)}) is ${indexed ? "another object" : "undefined"}, not list[${i}]`,
      );
    }
  });

  if (snapshot.idsView) {
    const view = snapshot.idsView;
    if (view.length !== ids.length || view.some((id, i) => id !== ids[i])) {
      problems.push(`idsView ${showIds(view)} != list ids ${showIds(ids)}`);
    }
  }

  if (snapshot.positionById) {
    const positions = snapshot.positionById;
    if (positions.size !== ids.length) {
      problems.push(
        `positionById has ${positions.size} rows for ${ids.length} list entries`,
      );
    }
    ids.forEach((id, i) => {
      const actual = positions.get(id);
      if (actual !== i) {
        problems.push(`positionById[${quote(id)}] = ${String(actual)}, expected ${i}`);
      }
    });
    for (const id of positions.keys()) {
      if (!ids.includes(id)) {
        problems.push(`positionById keeps a stale row for ${quote(id)}`);
      }
    }
  }

  if (snapshot.firstBaseIdx !== undefined) {
    const expected = snapshot.list.findIndex(isBase);
    if (snapshot.firstBaseIdx !== expected) {
      problems.push(`firstBaseIdx = ${snapshot.firstBaseIdx}, expected ${expected}`);
    }
  }
  return problems;
}

/** The live projections must equal the ones a full rebuild produces. */
function referenceProblems<T extends { id: string }>(
  actual: DerivedIndexSnapshot<T>,
  reference: DerivedIndexSnapshot<T>,
): string[] {
  const problems: string[] = [];
  const ids = actual.list.map(entry => entry.id);
  const referenceIds = reference.list.map(entry => entry.id);
  if (
    referenceIds.length !== ids.length ||
    referenceIds.some((id, i) => id !== ids[i])
  ) {
    problems.push(`list order ${showIds(ids)} != rebuilt ${showIds(referenceIds)}`);
  }
  if (reference.byId.size !== actual.byId.size) {
    problems.push(`byId size ${actual.byId.size} != rebuilt ${reference.byId.size}`);
  }
  if (actual.idsView && reference.idsView) {
    const live = actual.idsView;
    const rebuilt = reference.idsView;
    if (rebuilt.length !== live.length || rebuilt.some((id, i) => id !== live[i])) {
      problems.push(`idsView ${showIds(live)} != rebuilt ${showIds(rebuilt)}`);
    }
  }
  if (actual.positionById && reference.positionById) {
    const live = actual.positionById;
    const rebuilt = reference.positionById;
    if (rebuilt.size !== live.size) {
      problems.push(`positionById size ${live.size} != rebuilt ${rebuilt.size}`);
    }
    for (const [id, index] of rebuilt) {
      const actualIndex = live.get(id);
      if (actualIndex !== index) {
        problems.push(
          `positionById[${quote(id)}] = ${String(actualIndex)}, rebuilt ${index}`,
        );
      }
    }
  }
  if (
    actual.firstBaseIdx !== undefined &&
    reference.firstBaseIdx !== undefined &&
    actual.firstBaseIdx !== reference.firstBaseIdx
  ) {
    problems.push(
      `firstBaseIdx = ${actual.firstBaseIdx}, rebuilt ${reference.firstBaseIdx}`,
    );
  }
  return problems;
}

/** Assert that every projection agrees with `snapshot.list` and, when
 *  `rebuild` is given, with a full rebuild of that list. Throws one Error
 *  listing every mismatch; a consistent snapshot returns silently. */
export function assertDerivedAgree<T extends { id: string }>(
  actual: DerivedIndexSnapshot<T>,
  options: DerivedAgreeOptions<T> = {},
): void {
  const isBase = options.isBase ?? defaultIsBase;
  const problems = snapshotProblems(actual, isBase);
  if (options.rebuild) {
    const reference = options.rebuild(actual.list);
    problems.push(
      ...snapshotProblems(reference, isBase).map(p => `rebuilt reference: ${p}`),
    );
    problems.push(...referenceProblems(actual, reference));
  }
  if (problems.length > 0) {
    const label = options.label ? ` ${options.label}` : "";
    throw new Error(
      `derived index invariants failed${label}:\n  - ${problems.join("\n  - ")}`,
    );
  }
}
