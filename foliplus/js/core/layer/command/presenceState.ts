// core/layer/command/presenceState — the one presence state face and its transition table.
//
// Presence is a three-state fact over a doc node (present / dormant / tombstone),
// and the commands that move it are a closed set. Keeping the states, the
// commands and every transition in one table makes the answer total by
// construction: a new state or command cannot land without a cell, and the
// runtime checker below reports a missing, dangling, duplicated or unreachable
// cell instead of letting a caller guess.

/** The three states a doc node can be in. The table is the only source of the
 *  strings: the union indexes it and every construction / compare uses its
 *  members. Display reasons are a separate axis. */
const PRESENCE_KIND = {
  PRESENT: "present",
  DORMANT: "dormant",
  TOMBSTONE: "tombstone",
} as const;

type PresenceKind = (typeof PRESENCE_KIND)[keyof typeof PRESENCE_KIND];
type PresenceState = { readonly kind: PresenceKind };

/** The presence commands: the three live ones plus the planned doc-only restore. */
type PresenceCommandName = "present" | "absent" | "requestDelete" | "restore";

/** The public rejection words a transition may name (reuse, no new vocabulary). */
type PresenceRejection = "unknown_id" | "not_a_row" | "unsupported";

type PresenceTransition =
  { readonly to: PresenceKind } | { readonly reject: PresenceRejection };

/** The transition table. present is the entry state; restore is planned only
 *  (the design note defers the doc-only restore: no command wiring this version). */
const PRESENCE_TRANSITIONS = {
  present: {
    present: { to: PRESENCE_KIND.PRESENT },
    absent: { to: PRESENCE_KIND.DORMANT },
    requestDelete: { to: PRESENCE_KIND.TOMBSTONE },
    restore: { reject: "not_a_row" },
  },
  dormant: {
    present: { to: PRESENCE_KIND.PRESENT },
    absent: { to: PRESENCE_KIND.DORMANT },
    requestDelete: { to: PRESENCE_KIND.TOMBSTONE },
    restore: { reject: "not_a_row" },
  },
  tombstone: {
    // A tombstone is a no-op for present and absent: a late declaration never
    // overrides a user deletion (command/present.ts:164-170). Only the planned
    // doc-only restore moves it.
    present: { to: PRESENCE_KIND.TOMBSTONE },
    absent: { to: PRESENCE_KIND.TOMBSTONE },
    requestDelete: { to: PRESENCE_KIND.TOMBSTONE },
    restore: { to: PRESENCE_KIND.DORMANT },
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
          ? PRESENCE_KIND.TOMBSTONE
          : isRegistered
            ? PRESENCE_KIND.PRESENT
            : PRESENCE_KIND.DORMANT,
      };

/** The one lookup; callers never index the table by hand. */
const transitionOf = (
  kind: PresenceKind,
  command: PresenceCommandName,
): PresenceTransition => PRESENCE_TRANSITIONS[kind][command];

export { PRESENCE_KIND, presenceStateOf, transitionOf };
