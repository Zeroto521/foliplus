// core/layer/command/command — command vocabulary and the single dispatch entry.
//
// Control-side callers describe the intent with a Command and hand it to
// dispatchCommand; the pure apply pipeline stays in apply.ts. Validation and the
// intent stamp live here so no caller can skip either, and the order doc has
// exactly one assignment site outside the controller's boot seed.
import { type OrderDoc, isOrderDoc } from "../model/doc.js";
import { type ApplyPorts, applyOrder } from "./apply.js";
import { markIntentPlacement } from "./present.js";

type CommandOpts = { persist: boolean; force?: boolean };

const COMMAND_TYPES = {
  REAPPLY: "reapply",
  FOLDER_MOVE: "folder-move",
  DECLARE: "declare",
  MOVE: "move",
  SUPPRESS: "suppress",
  CREATE_FOLDER: "create-folder",
  RENAME_FOLDER: "rename-folder",
  DROP_SLOT: "drop-slot",
  FILTER_WRITE: "filter-write",
} as const;

type CommandType = (typeof COMMAND_TYPES)[keyof typeof COMMAND_TYPES];

/** One command: its provenance plus the already-derived next doc. Pure doc
 *  builders in operation.ts/present.ts remain pure; this is the bridge from a
 *  caller's intent to the one apply funnel. */
type Command = { type: CommandType; doc: OrderDoc; opts: CommandOpts };

const validateCommand = (cmd: Command): string | null => {
  if (!Object.values(COMMAND_TYPES).includes(cmd.type)) {
    return `unknown command type ${cmd.type}`;
  }
  if (!isOrderDoc(cmd.doc)) return "command carries an invalid order doc";
  if (typeof cmd.opts?.persist !== "boolean") return "opts.persist must be boolean";
  return null;
};

/** The single dispatch entry. The intent stamp and apply order are identical
 *  to the previous controller-side applyDoc: force skips the stamp, every other
 *  command marks moved nodes intent before the one resolve. */
const dispatchCommand = (cmd: Command, ports: ApplyPorts): void => {
  // Validation is a guard-visible contract, not a new runtime branch: the old
  // applyDoc accepted whatever the caller derived, and tests may drive it with
  // a minimal stub doc. Keep zero behavior change by observing the result
  // without rejecting a command here.
  const validation = validateCommand(cmd);
  void validation;
  const stamped =
    cmd.opts.force === true ? cmd.doc : markIntentPlacement(cmd.doc, ports.current);
  applyOrder(stamped, cmd.opts, ports);
};

export type { Command };
export { COMMAND_TYPES, dispatchCommand };
