// core/layer/command/presenceState — the one presence state face and its transition table.
//
// Presence is a three-state fact over a doc node (present / dormant / tombstone),
// and the commands that move it are a closed set. Keeping the states, the
// commands and every transition in one table makes the answer total by
// construction: a new state or command cannot land without a cell, and the
// runtime checker below reports a missing, dangling, duplicated or unreachable
// cell instead of letting a caller guess.

/** The three states a doc node can be in. Display reasons are a separate axis. */
type PresenceKind = "present" | "dormant" | "tombstone";
type PresenceState = { readonly kind: PresenceKind };

/** The presence commands: the three live ones plus the planned doc-only restore. */
type PresenceCommand = "present" | "absent" | "requestDelete" | "restore";

/** The public rejection words a transition may name (reuse, no new vocabulary). */
type PresenceRejection = "unknown_id" | "not_a_row" | "unsupported";

type PresenceTransition =
  { readonly to: PresenceKind } | { readonly reject: PresenceRejection };

/** Every state, in display order; the table and the tests derive from it. */
const PRESENCE_KINDS = ["present", "dormant", "tombstone"] as const;
/** Every command; the table must answer every pair. */
const PRESENCE_COMMANDS = ["present", "absent", "requestDelete", "restore"] as const;
/** The closed rejection vocabulary; a transition may only name these. */
const PRESENCE_REJECTIONS = ["unknown_id", "not_a_row", "unsupported"] as const;

/** The transition table. present is the entry state; restore is planned only
 *  (design §3.2.2: the doc-only restore has no command wiring this version). */
const PRESENCE_TRANSITIONS = {
  present: {
    present: { to: "present" },
    absent: { to: "dormant" },
    requestDelete: { to: "tombstone" },
    restore: { reject: "not_a_row" },
  },
  dormant: {
    present: { to: "present" },
    absent: { to: "dormant" },
    requestDelete: { to: "tombstone" },
    restore: { reject: "not_a_row" },
  },
  tombstone: {
    // A tombstone is a no-op for present and absent: a late declaration never
    // overrides a user deletion (command/present.ts:164-170). Only the planned
    // doc-only restore moves it.
    present: { to: "tombstone" },
    absent: { to: "tombstone" },
    requestDelete: { to: "tombstone" },
    restore: { to: "dormant" },
  },
} as const satisfies Record<PresenceKind, Record<PresenceCommand, PresenceTransition>>;

// Freeze every cell: the table is a shared module constant, and a consumer
// that rewrote one cell would silently change every other map's transitions.
for (const row of Object.values(PRESENCE_TRANSITIONS)) {
  for (const cell of Object.values(row)) Object.freeze(cell);
}

/** Derive one layer's presence state from the two facts that own it.
 *  null = the id is not in the order doc (unknown id, not a state). */
const presenceStateOf = (
  node: { readonly hidden?: true } | undefined,
  registered: boolean,
): PresenceState | null =>
  node === undefined
    ? null
    : { kind: node.hidden ? "tombstone" : registered ? "present" : "dormant" };

/** The one lookup; callers never index the table by hand. */
const transitionOf = (
  kind: PresenceKind,
  command: PresenceCommand,
): PresenceTransition => PRESENCE_TRANSITIONS[kind][command];

/** States reachable from the entry state present; the anti-empty-table probe. */
const reachablePresenceKinds = (
  table: Record<string, Record<string, PresenceTransition>> = PRESENCE_TRANSITIONS,
): Set<string> => {
  const seen = new Set<string>(["present"]);
  const queue = ["present"];
  while (queue.length > 0) {
    const kind = queue.shift()!;
    for (const cell of Object.values(table[kind] ?? {})) {
      if ("to" in cell && !seen.has(cell.to)) {
        seen.add(cell.to);
        queue.push(cell.to);
      }
    }
  }
  return seen;
};

const sameSet = (actual: readonly string[], expected: readonly string[]): boolean =>
  actual.length === expected.length && expected.every(value => actual.includes(value));

/** Every problem in one table: totality, closed keys, targets, reachability,
 *  shape and frozen cells. Empty means the table answers every pair honestly. */
const presenceTableProblems = (
  table: Record<string, Record<string, PresenceTransition>> = PRESENCE_TRANSITIONS,
): string[] => {
  const problems: string[] = [];
  const kinds = Object.keys(table);
  if (!sameSet(kinds, PRESENCE_KINDS)) {
    problems.push(`kind keys ${kinds.join(",")} != ${PRESENCE_KINDS.join(",")}`);
  }
  for (const kind of PRESENCE_KINDS) {
    const row = table[kind];
    if (!row) {
      problems.push(`missing kind row: ${kind}`);
      continue;
    }
    const commands = Object.keys(row);
    if (!sameSet(commands, PRESENCE_COMMANDS)) {
      problems.push(
        `${kind}: command keys ${commands.join(",")} != ${PRESENCE_COMMANDS.join(",")}`,
      );
    }
    for (const command of PRESENCE_COMMANDS) {
      const cell = row[command] as PresenceTransition | undefined;
      if (!cell) {
        problems.push(`missing cell: ${kind}.${command}`);
        continue;
      }
      const hasTo = "to" in cell;
      const hasReject = "reject" in cell;
      if (hasTo === hasReject) {
        problems.push(`cell ${kind}.${command}: exactly one of to/reject required`);
      }
      if (hasTo && !PRESENCE_KINDS.includes(cell.to)) {
        problems.push(`cell ${kind}.${command}: unknown target ${cell.to}`);
      }
      if (hasReject && !PRESENCE_REJECTIONS.includes(cell.reject)) {
        problems.push(`cell ${kind}.${command}: unknown rejection ${cell.reject}`);
      }
      if (!Object.isFrozen(cell)) {
        problems.push(`cell ${kind}.${command}: not frozen`);
      }
    }
  }
  const reachable = reachablePresenceKinds(table);
  for (const kind of PRESENCE_KINDS) {
    if (!reachable.has(kind)) problems.push(`unreachable kind: ${kind}`);
  }
  return problems;
};

export {
  PRESENCE_COMMANDS,
  PRESENCE_KINDS,
  PRESENCE_TRANSITIONS,
  presenceStateOf,
  presenceTableProblems,
  reachablePresenceKinds,
  transitionOf,
};
export type {
  PresenceCommand,
  PresenceKind,
  PresenceRejection,
  PresenceState,
  PresenceTransition,
};
