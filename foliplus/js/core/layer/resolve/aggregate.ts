// core/layer/resolve/aggregate — role tables derived from the resolved view.
//
// The panel used to walk the registry again to count members per role and per
// folder. Here the counts come from the one resolved entry list, so a row and
// its group count cannot disagree about who is in the folder. The control keeps
// its stamp/WeakMap cache; only the pure table builder lives in core.
import { ROLE } from "../const.js";
import { folderBareOf } from "../model/doc.js";
import { ORDER_KIND_DESCRIPTOR, isLeafNode } from "../model/kind.js";
import type { LayerRole } from "../role.js";
import type { OrderView } from "./view.js";

/** One role's visibility aggregates: the role total plus a per-folder map. */
type RoleAggregates = {
  readonly total: number;
  readonly on: number;
  readonly folders: Map<string, { total: number; on: number }>;
};

const emptyAggregates = (): RoleAggregates => ({
  total: 0,
  on: 0,
  folders: new Map(),
});

/** Build every role's table in one pass over the resolved entries. The
 *  visibility reader stays with the caller: core never reaches into intent or
 *  panel state. A folder entry contributes to its bare folder key; a root
 *  layer contributes only to the role total. */
const buildRoleAggregates = (
  view: Pick<OrderView, "entries">,
  isVisible: (id: string) => boolean,
): Map<string, RoleAggregates> => {
  const tables = new Map<string, RoleAggregates>();
  const add = (role: LayerRole, folder: string | null, id: string): void => {
    const prev = tables.get(role) ?? emptyAggregates();
    const on = isVisible(id);
    // The aggregates are readonly: publish a new table per member instead of
    // mutating the old one. The folder map itself stays the mutable index it
    // always was - readonly is the field, not the Map.
    const table: RoleAggregates = {
      total: prev.total + 1,
      on: prev.on + (on ? 1 : 0),
      folders: prev.folders,
    };
    tables.set(role, table);
    if (folder === null) return;
    const agg = table.folders.get(folder) ?? { total: 0, on: 0 };
    table.folders.set(folder, { total: agg.total + 1, on: agg.on + (on ? 1 : 0) });
  };
  const roles = [ROLE.OVERLAY, ROLE.BASE] as const satisfies readonly LayerRole[];
  for (const role of roles) {
    for (const entry of view.entries[role] ?? []) {
      if (isLeafNode(entry)) {
        add(role, null, entry.layer.id);
      } else if (ORDER_KIND_DESCRIPTOR[entry.kind].isRoleScoped) {
        // Only a folder owns a role-scoped doc identity; bare it for the panel
        // aggregate map. Groups have no such identity.
        const folder = folderBareOf(entry.key);
        for (const layerInfo of entry.members) add(role, folder, layerInfo.id);
      }
    }
  }
  // A group's role is a runtime fact of each member, never of its key or of the
  // bucket its row happens to occupy. Process group members once, independent
  // of the role loop, and count them in role totals only — no folder bucket.
  const seenGroupMembers = new Set<string>();
  for (const role of roles) {
    for (const entry of view.entries[role] ?? []) {
      if (isLeafNode(entry)) continue;
      if (ORDER_KIND_DESCRIPTOR[entry.kind].isRoleScoped) continue;
      for (const layerInfo of entry.members) {
        const slot = `${entry.key}|${layerInfo.id}`;
        if (seenGroupMembers.has(slot)) continue;
        seenGroupMembers.add(slot);
        add(layerInfo.role, null, layerInfo.id);
      }
    }
  }
  return tables;
};

export { buildRoleAggregates, emptyAggregates };
export type { RoleAggregates };
