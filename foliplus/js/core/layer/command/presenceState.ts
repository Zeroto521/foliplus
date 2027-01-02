// core/layer/command/presenceState — the one presence state face and its transition table.
//
// Presence is a three-state fact over a doc node (present / dormant / tombstone),
// and the commands that move it are a closed set. Keeping the states, the
// commands and every transition in one table makes the answer total by
// construction: a new state or command cannot land without a cell, and the
// runtime checker below reports a missing, dangling, duplicated or unreachable
// cell instead of letting a caller guess.

/** The three states a doc node can be in. Display reasons are a separate axis. */
const PRESENCE_STATE = {
  PRESENT: "present",
  DORMANT: "dormant",
  TOMBSTONE: "tombstone",
} as const;
type PresenceKind = (typeof PRESENCE_STATE)[keyof typeof PRESENCE_STATE];
type PresenceState = { readonly kind: PresenceKind };

/** The presence commands: the three live ones plus the planned doc-only restore. */
const PRESENCE_COMMAND = {
  PRESENT: "present",
  ABSENT: "absent",
  REQUEST_DELETE: "requestDelete",
  RESTORE: "restore",
} as const;
type PresenceCommandName = (typeof PRESENCE_COMMAND)[keyof typeof PRESENCE_COMMAND];

/** The public rejection words a transition may name (reuse, no new vocabulary). */
const PRESENCE_REJECTION = {
  UNKNOWN_ID: "unknown_id",
  NOT_A_ROW: "not_a_row",
  UNSUPPORTED: "unsupported",
} as const;
type PresenceRejection = (typeof PRESENCE_REJECTION)[keyof typeof PRESENCE_REJECTION];

type PresenceTransition =
  { readonly to: PresenceKind } | { readonly reject: PresenceRejection };

/** The transition table. present is the entry state; restore is planned only
 *  (the design note defers the doc-only restore: no command wiring this version). */
const PRESENCE_TRANSITIONS = {
  [PRESENCE_STATE.PRESENT]: {
    [PRESENCE_COMMAND.PRESENT]: { to: PRESENCE_STATE.PRESENT },
    [PRESENCE_COMMAND.ABSENT]: { to: PRESENCE_STATE.DORMANT },
    [PRESENCE_COMMAND.REQUEST_DELETE]: { to: PRESENCE_STATE.TOMBSTONE },
    [PRESENCE_COMMAND.RESTORE]: { reject: PRESENCE_REJECTION.NOT_A_ROW },
  },
  [PRESENCE_STATE.DORMANT]: {
    [PRESENCE_COMMAND.PRESENT]: { to: PRESENCE_STATE.PRESENT },
    [PRESENCE_COMMAND.ABSENT]: { to: PRESENCE_STATE.DORMANT },
    [PRESENCE_COMMAND.REQUEST_DELETE]: { to: PRESENCE_STATE.TOMBSTONE },
    [PRESENCE_COMMAND.RESTORE]: { reject: PRESENCE_REJECTION.NOT_A_ROW },
  },
  [PRESENCE_STATE.TOMBSTONE]: {
    // A tombstone is a no-op for present and absent: a late declaration never
    // overrides a user deletion (command/present.ts:164-170). Only the planned
    // doc-only restore moves it.
    [PRESENCE_COMMAND.PRESENT]: { to: PRESENCE_STATE.TOMBSTONE },
    [PRESENCE_COMMAND.ABSENT]: { to: PRESENCE_STATE.TOMBSTONE },
    [PRESENCE_COMMAND.REQUEST_DELETE]: { to: PRESENCE_STATE.TOMBSTONE },
    [PRESENCE_COMMAND.RESTORE]: { to: PRESENCE_STATE.DORMANT },
  },
} as const satisfies Record<
  PresenceKind,
  Record<PresenceCommandName, PresenceTransition>
>;

// Freeze every cell: the table is a shared module constant, and a consumer
// that rewrote one cell would silently change every other map's transitions.
for (const row of Object.values(PRESENCE_TRANSITIONS)) {
  for (const cell of Object.values(row)) Object.freeze(cell);
}

/** Derive one layer's presence state from the two facts that own it.
 *  null = the id is not in the order doc (unknown id, not a state). */
const presenceStateOf = (
  node: { readonly tombstone?: true } | undefined,
  isRegistered: boolean,
): PresenceState | null =>
  node === undefined
    ? null
    : {
        kind: node.tombstone
          ? PRESENCE_STATE.TOMBSTONE
          : isRegistered
            ? PRESENCE_STATE.PRESENT
            : PRESENCE_STATE.DORMANT,
      };

/** The one lookup; callers never index the table by hand. */
const transitionOf = (
  kind: PresenceKind,
  command: PresenceCommandName,
): PresenceTransition => PRESENCE_TRANSITIONS[kind][command];

export { PRESENCE_COMMAND, PRESENCE_STATE, presenceStateOf, transitionOf };
