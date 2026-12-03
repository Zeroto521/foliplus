// core/layer/resolve/aggregates — role tables derived from the resolved view.
//
// The panel used to walk the registry again to count members per role and per
// folder. Here the counts come from the one resolved entry list, so a row and
// its group count cannot disagree about who is in the folder. The control keeps
// its stamp/WeakMap cache; only the pure table builder lives in core.
import { ROLE } from "../const.js";
import { folderBareOf } from "../model/doc.js";
import { ORDER_KIND } from "../model/kind.js";
import type { LayerRole } from "../role.js";
import type { OrderView } from "./view.js";

/** One role's visibility aggregates: the role total plus a per-folder map. */
type RoleAggregates = {
  total: number;
  on: number;
  folders: Map<string, { total: number; on: number }>;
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
    let table = tables.get(role);
    if (!table) {
      table = emptyAggregates();
      tables.set(role, table);
    }
    table.total += 1;
    const on = isVisible(id);
    if (on) table.on += 1;
    if (folder === null) return;
    const agg = table.folders.get(folder) ?? { total: 0, on: 0 };
    agg.total += 1;
    if (on) agg.on += 1;
    table.folders.set(folder, agg);
  };
  for (const role of [
    ROLE.OVERLAY,
    ROLE.BASE,
  ] as const satisfies readonly LayerRole[]) {
    for (const entry of view.entries[role] ?? []) {
      if (entry.kind === ORDER_KIND.LAYER) {
        add(role, null, entry.layer.id);
      } else {
        const folder = folderBareOf(entry.key);
        for (const info of entry.members) add(role, folder, info.id);
      }
    }
  }
  return tables;
};

export { buildRoleAggregates };
export type { RoleAggregates };
