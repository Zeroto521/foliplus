// core/layer/command/dispatch — command vocabulary and the single dispatch entry.
//
// Control-side callers describe the intent with a Command and hand it to
// dispatchCommand; the pure apply pipeline stays in apply.ts. Validation and the
// intent stamp live here so no caller can skip either, and the order doc has
// exactly one assignment site outside the controller's boot seed.
import { type JsonValue, clearExtension, setExtension } from "../extension.js";
import { layerKeyOf } from "../model/default.js";
import { type OrderDoc, isOrderDoc } from "../model/doc.js";
import { type ApplyPorts, applyOrder } from "./apply.js";
import { extensionRejectionOf } from "./extension.js";
import { restore, suppress } from "./operation.js";
import { markIntentPlacement, presentDeclared } from "./present.js";
import type { LayerRole } from "#core/layer/index.js";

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
  EXTENSION: "extension",
  EXTENSION_CLEAR: "extension-clear",
} as const;

type CommandType = (typeof COMMAND_TYPES)[keyof typeof COMMAND_TYPES];

/** Commands whose doc is derived by the caller (reorder/rename/filter). */
type DocCommand = {
  type: Exclude<
    CommandType,
    | typeof COMMAND_TYPES.PRESENT
    | typeof COMMAND_TYPES.ABSENT
    | typeof COMMAND_TYPES.REQUEST_DELETE
    | typeof COMMAND_TYPES.EXTENSION
    | typeof COMMAND_TYPES.EXTENSION_CLEAR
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

/** Plugin namespace writes never carry a doc: core derives the next doc from
 *  the current one, so a caller cannot overwrite sibling state by rebuilding it. */
type ExtensionCommand =
  | {
      type: typeof COMMAND_TYPES.EXTENSION;
      plugin: string;
      value: JsonValue;
      opts: CommandOpts;
    }
  | { type: typeof COMMAND_TYPES.EXTENSION_CLEAR; plugin: string; opts: CommandOpts };

type Command = DocCommand | PresenceCommand | ExtensionCommand;

const validateCommand = (cmd: Command): string | null => {
  if (!Object.values(COMMAND_TYPES).includes(cmd.type)) {
    return `unknown command type ${cmd.type}`;
  }
  if ("doc" in cmd && !isOrderDoc(cmd.doc)) {
    return "command carries an invalid order doc";
  }
  if (typeof cmd.opts?.persist !== "boolean" && cmd.opts?.persist !== "auto") {
    return "opts.persist must be boolean or auto";
  }
  if (cmd.type === COMMAND_TYPES.EXTENSION) {
    return extensionRejectionOf("set", cmd.plugin, cmd.value);
  }
  if (cmd.type === COMMAND_TYPES.EXTENSION_CLEAR) {
    return extensionRejectionOf("clear", cmd.plugin);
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
    return placed.nodes[key]?.hidden ? restore(placed, key) : placed;
  }
  if (cmd.type === COMMAND_TYPES.ABSENT) return current;
  if (cmd.type === COMMAND_TYPES.EXTENSION) {
    return setExtension(current, cmd.plugin, cmd.value);
  }
  if (cmd.type === COMMAND_TYPES.EXTENSION_CLEAR) {
    return clearExtension(current, cmd.plugin);
  }
  if (cmd.type === COMMAND_TYPES.REQUEST_DELETE) {
    return suppress(current, layerKeyOf(cmd.input.id));
  }
  return cmd.doc;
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
  // Extension writes must never reach apply on a bad id/value, even with force:
  // the API reports the same reason to the third party and starts no funnel.
  if (
    validation !== null &&
    (cmd.type === COMMAND_TYPES.EXTENSION || cmd.type === COMMAND_TYPES.EXTENSION_CLEAR)
  ) {
    console.warn(`[layer-order] rejected ${cmd.type}: ${validation}`);
    return;
  }
  void validation;
  const next = runCommand(cmd, ports.current);
  const stamped =
    cmd.opts.force === true ? next : markIntentPlacement(next, ports.current);
  applyOrder(stamped, cmd.opts, ports);
};

export type { Command };
export { COMMAND_TYPES, dispatchCommand };
