// core/layer/command/dispatch — command vocabulary and the single dispatch entry.
//
// Control-side callers describe the intent with a Command and hand it to
// dispatchCommand; the pure apply pipeline stays in apply.ts. Validation and the
// intent stamp live here so no caller can skip either, and the order doc has
// exactly one assignment site outside the controller's boot seed.
import { layerKeyOf } from "../model/default.js";
import { isOrderDoc } from "../model/doc.js";
import type { OrderDoc } from "../model/type.js";
import { LAYER_REASON } from "../query/public.js";
import type { LayerReason } from "../query/type.js";
import type { LayerRole } from "../role.js";
import {
  type ApplyPorts,
  type ApplyResult,
  PERSIST_MODE,
  type PersistMode,
  applyOrder,
} from "./apply.js";
import { restore, suppress } from "./operation.js";
import { PRESENCE_KIND, presenceStateOf, transitionOf } from "./presenceState.js";
import { PRESENT_BASE, markIntentPlacement, presentDeclared } from "./present.js";

type CommandOptions = { persistMode: PersistMode; force?: boolean };

const COMMAND_TYPES = {
  REAPPLY: "reapply",
  FOLDER_MOVE: "folder-move",
  MOVE: "move",
  CREATE_FOLDER: "create-folder",
  RENAME_FOLDER: "rename-folder",
  DROP_SLOT: "drop-slot",
  PRESENT: "present",
  ABSENT: "absent",
  REQUEST_DELETE: "request-delete",
} as const;

type CommandType = (typeof COMMAND_TYPES)[keyof typeof COMMAND_TYPES];

/** Commands whose doc is derived by the caller (reorder/rename/filter). */
type DocCommand = {
  kind: Exclude<
    CommandType,
    | typeof COMMAND_TYPES.PRESENT
    | typeof COMMAND_TYPES.ABSENT
    | typeof COMMAND_TYPES.REQUEST_DELETE
  >;
  doc: OrderDoc;
  options: CommandOptions;
};

/** Presence commands carry runtime facts; the pure doctodoc builder runs here,
 *  in the same funnel as every other write. */
type PresenceCommand =
  | {
      kind: typeof COMMAND_TYPES.PRESENT;
      input: {
        id: string;
        role: LayerRole;
        folder?: string | null;
        baseInsert?: "top" | "bottom";
        registryRole?: LayerRole | null;
      };
      options: CommandOptions;
    }
  | { kind: typeof COMMAND_TYPES.ABSENT; options: CommandOptions }
  | {
      kind: typeof COMMAND_TYPES.REQUEST_DELETE;
      input: { id: string };
      options: CommandOptions;
    };

type Command = DocCommand | PresenceCommand;

/** One dispatch answer: the apply result (null = same-reference no-op) or the
 *  rejection that kept every port from running. */
type CommandOutcome =
  { ok: true; result: ApplyResult } | { ok: false; reason: LayerReason };

const validateCommand = (cmd: Command): LayerReason | null => {
  if (!Object.values(COMMAND_TYPES).includes(cmd.kind)) {
    return LAYER_REASON.commandRejection.UNKNOWN_TYPE;
  }
  if ("doc" in cmd && !isOrderDoc(cmd.doc)) {
    return LAYER_REASON.commandRejection.INVALID_DOC;
  }
  if (
    typeof cmd.options?.persistMode !== "boolean" &&
    cmd.options?.persistMode !== PERSIST_MODE.AUTO
  ) {
    return LAYER_REASON.commandRejection.INVALID_PERSIST;
  }
  return null;
};

/** The single run step: intent in, next doc out. Presence no longer lets a
 *  controller build a doc, so registration/retirement/delete share one rule. */
const runCommand = (cmd: Command, current: OrderDoc): OrderDoc => {
  if (cmd.kind === COMMAND_TYPES.PRESENT) {
    const key = layerKeyOf(cmd.input.id);
    const placed = presentDeclared(
      current,
      cmd.input.id,
      cmd.input.role,
      cmd.input.folder ?? null,
      {
        base: cmd.input.baseInsert ?? PRESENT_BASE.TOP,
        registryRole: cmd.input.registryRole,
      },
    );
    return placed.nodes[key]?.tombstone ? restore(placed, key) : placed;
  }
  if (cmd.kind === COMMAND_TYPES.ABSENT) return current;
  if (cmd.kind === COMMAND_TYPES.REQUEST_DELETE) {
    const key = layerKeyOf(cmd.input.id);
    const state = presenceStateOf(current.nodes[key], true);
    const transition =
      state === null ? null : transitionOf(state.kind, "requestDelete");
    // Every known state lands on the tombstone; an unknown id keeps the doc.
    return transition !== null &&
      "to" in transition &&
      transition.to === PRESENCE_KIND.TOMBSTONE
      ? suppress(current, key)
      : current;
  }
  return cmd.doc;
};

/** The single dispatch entry. A command that fails validation is answered with
 *  its rejection code and no port runs; a valid one is stamped, applied and
 *  answered with the apply result. The intent stamp and apply order are
 *  identical to the pre-funnel controller path: force skips the stamp,
 *  every other command marks moved nodes intent before the one resolve. */
const dispatchCommand = (cmd: Command, ports: ApplyPorts): CommandOutcome => {
  const reason = validateCommand(cmd);
  if (reason !== null) return { ok: false, reason };
  const next = runCommand(cmd, ports.current);
  const stamped =
    cmd.options.force === true ? next : markIntentPlacement(next, ports.current);
  return { ok: true, result: applyOrder(stamped, cmd.options, ports) };
};

export type { Command, CommandOutcome };
export { COMMAND_TYPES, dispatchCommand };
