// test/js/guard/kit/valueTables — value dictionary pins for the PR1 tables.
import type { KindTablePin } from "./kindTablePin.js";

export const VALUE_TABLES: readonly KindTablePin[] = ([] = [
  {
    file: "foliplus/js/control/LayerControl/ui/overlayPanel/menu.ts",
    name: "DELETE_MODE",
    entries: { CLEAR: "clear", DELETE: "delete", ABSENT: "absent" },
  },
  {
    file: "foliplus/js/core/layer/command/presenceState.ts",
    name: "PRESENCE_STATE",
    entries: { PRESENT: "present", DORMANT: "dormant", TOMBSTONE: "tombstone" },
  },
  {
    file: "foliplus/js/core/layer/command/presenceState.ts",
    name: "PRESENCE_COMMAND",
    entries: {
      PRESENT: "present",
      ABSENT: "absent",
      REQUEST_DELETE: "requestDelete",
      RESTORE: "restore",
    },
  },
  {
    file: "foliplus/js/core/layer/command/presenceState.ts",
    name: "PRESENCE_REJECTION",
    entries: {
      UNKNOWN_ID: "unknown_id",
      NOT_A_ROW: "not_a_row",
      UNSUPPORTED: "unsupported",
    },
  },
  {
    file: "foliplus/js/core/event/eventBus.ts",
    name: "LISTENER_PHASE",
    entries: { INTERNAL: "internal", EXTERNAL: "external" },
  },
  {
    file: "foliplus/js/ui/form/form.ts",
    name: "UNIT_KIND",
    entries: { PX: "px", PCT: "pct" },
  },
  {
    file: "foliplus/js/control/SearchControl/logic/owned.ts",
    name: "OWNED_SLOT",
    entries: { MARKER: "marker", DEL_ICON: "delIcon" },
  },
  {
    file: "foliplus/js/control/LayerControl/ui/listPanel/drag.ts",
    name: "DROP_REFUSAL",
    entries: { SAME_ROLE_ONLY: "same_role_only", NO_NEST: "no_nest" },
  },
  {
    file: "foliplus/js/control/LayerControl/folderRefusal.ts",
    name: "FOLDER_REFUSAL_REASON",
    entries: {
      BLANK: "blank",
      DUPLICATE: "duplicate",
      TOO_LONG: "too-long",
      MISSING: "missing",
    },
  },
  {
    file: "foliplus/js/core/layer/command/dimensionRegistry.ts",
    name: "LIVE_RULE",
    entries: {
      ANY: "any",
      BOOLEAN: "boolean",
      STRING: "string",
      NUMBER: "number",
      FINITE_NUMBER: "finiteNumber",
      ARRAY: "array",
      VALUE_CONFIG: "valueConfig",
      STYLE_MODE: "styleMode",
      ICON: "icon",
      HEX7: "hex7",
      PERCENT: "percent",
    },
  },
  {
    file: "foliplus/js/core/persistence/type.ts",
    name: "PATCH_MODE",
    entries: { COMPOSE: "compose", REPLACE: "replace" },
  },
  {
    file: "foliplus/js/ui/listbox/listCursor.ts",
    name: "LIST_CURSOR_MODE",
    entries: { ROVING: "roving", ACTIVE_DESCENDANT: "active-descendant" },
  },
  {
    file: "foliplus/js/core/controlIdentity.ts",
    name: "OWNER_MULTIPLICITY",
    entries: { SINGLE: "single", MULTI: "multi" },
  },
]);
