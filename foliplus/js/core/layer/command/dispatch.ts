// core/layer/command/dispatch — command vocabulary and the single dispatch entry.
//
// Control-side callers describe the intent with a Command and hand it to
// dispatchCommand; the pure apply pipeline stays in apply.ts. Validation and the
// intent stamp live here so no caller can skip either, and the order doc has
// exactly one assignment site outside the controller's boot seed.
import { layerKeyOf } from "../model/default.js";
import { type OrderDoc, isOrderDoc } from "../model/doc.js";
import type { LayerRole } from "../role.js";
import { type ApplyPorts, type ApplyResult, applyOrder } from "./apply.js";
import { restore, suppress } from "./operation.js";
import { presenceStateOf, transitionOf } from "./presenceState.js";
import { markIntentPlacement, presentDeclared } from "./present.js";

type CommandOpts = { persist: boolean | "auto"; force?: boolean };

const COMMAND_TYPES = {
  REAPPLY: "reapply",
  FOLDER_MOVE: "folder-move",
  MOVE: "move",
  CREATE_FOLDER: "create-folder",
  RENAME_FOLDER: "rename-folder",
  DROP_SLOT: "drop-slot",
  FILTER_WRITE: "filter-write",
  PRESENT: "present",
  ABSENT: "absent",
  REQUEST_DELETE: "request-delete",
} as const;

type CommandType = (typeof COMMAND_TYPES)[keyof typeof COMMAND_TYPES];

/** Why the command funnel refused a command before any port ran. A closed set:
 *  callers branch on the code, never on a message. */
const COMMAND_REJECTION = {
  UNKNOWN_TYPE: "unknown-type",
  INVALID_DOC: "invalid-doc",
  INVALID_PERSIST: "invalid-persist",
  /** A reentrant dispatch: the command was queued behind the apply that is
   *  still running, so no synchronous outcome exists yet. The command still
   *  runs exactly once when the outer apply drains; callers must not retry. */
  REENTRANT: "reentrant",
} as const;

type CommandRejection = (typeof COMMAND_REJECTION)[keyof typeof COMMAND_REJECTION];

/** Commands whose doc is derived by the caller (reorder/rename/filter). */
type DocCommand = {
  type: Exclude<
    CommandType,
    | typeof COMMAND_TYPES.PRESENT
    | typeof COMMAND_TYPES.ABSENT
    | typeof COMMAND_TYPES.REQUEST_DELETE
  >;
  doc: OrderDoc;
  opts: CommandOpts;
};

/** Presence commands carry runtime facts; the pure doctodoc builder runs here,
 *  in the same funnel as every other write. */
type PresenceCommand =
  | {
      type: typeof COMMAND_TYPES.PRESENT;
      input: {
        id: string;
        role: LayerRole;
        folder?: string | null;
        baseInsert?: "top" | "bottom";
        registryRole?: LayerRole | null;
      };
      opts: CommandOpts;
    }
  | { type: typeof COMMAND_TYPES.ABSENT; opts: CommandOpts }
  | {
      type: typeof COMMAND_TYPES.REQUEST_DELETE;
      input: { id: string };
      opts: CommandOpts;
    };

type Command = DocCommand | PresenceCommand;

/** One dispatch answer: the apply result (null = same-reference no-op) or the
 *  rejection that kept every port from running. */
type CommandOutcome =
  { ok: true; result: ApplyResult } | { ok: false; reason: CommandRejection };

const validateCommand = (cmd: Command): CommandRejection | null => {
  if (!Object.values(COMMAND_TYPES).includes(cmd.type)) {
    return COMMAND_REJECTION.UNKNOWN_TYPE;
  }
  if ("doc" in cmd && !isOrderDoc(cmd.doc)) {
    return COMMAND_REJECTION.INVALID_DOC;
  }
  if (typeof cmd.opts?.persist !== "boolean" && cmd.opts?.persist !== "auto") {
    return COMMAND_REJECTION.INVALID_PERSIST;
  }
  return null;
};

/** The single run step: intent in, next doc out. Presence no longer lets a
 *  controller build a doc, so registration/retirement/delete share one rule. */
const runCommand = (cmd: Command, current: OrderDoc): OrderDoc => {
  if (cmd.type === COMMAND_TYPES.PRESENT) {
    const key = layerKeyOf(cmd.input.id);
    const placed = presentDeclared(
      current,
      cmd.input.id,
      cmd.input.role,
      cmd.input.folder ?? null,
      {
        base: cmd.input.baseInsert ?? "top",
        registryRole: cmd.input.registryRole,
      },
    );
    return placed.nodes[key]?.tombstone ? restore(placed, key) : placed;
  }
  if (cmd.type === COMMAND_TYPES.ABSENT) return current;
  if (cmd.type === COMMAND_TYPES.REQUEST_DELETE) {
    const key = layerKeyOf(cmd.input.id);
    const state = presenceStateOf(current.nodes[key], true);
    const transition =
      state === null ? null : transitionOf(state.kind, "requestDelete");
    // Every known state lands on the tombstone; an unknown id keeps the doc.
    return transition !== null && "to" in transition && transition.to === "tombstone"
      ? suppress(current, key)
      : current;
  }
  return cmd.doc;
};

/** The single dispatch entry. A command that fails validation is answered with
 *  its rejection code and no port runs; a valid one is stamped, applied and
 *  answered with the apply result. The intent stamp and apply order are
 *  identical to the previous controller-side applyDoc: force skips the stamp,
 *  every other command marks moved nodes intent before the one resolve. */
const dispatchCommand = (cmd: Command, ports: ApplyPorts): CommandOutcome => {
  const reason = validateCommand(cmd);
  if (reason !== null) return { ok: false, reason };
  const next = runCommand(cmd, ports.current);
  const stamped =
    cmd.opts.force === true ? next : markIntentPlacement(next, ports.current);
  return { ok: true, result: applyOrder(stamped, cmd.opts, ports) };
};

export type { Command, CommandOutcome };
export { COMMAND_REJECTION, COMMAND_TYPES, dispatchCommand };
