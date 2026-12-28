// control/LayerControl/ui/listPanel/rolesWithHeader — single source for the role header gate.
import type { FolderView, LayerRole } from "#core/layer/index.js";

/** A role keeps its header while it owns a live layer or an ordered entry key.
 *  The latter keeps the empty-folder cleanup button reachable after the role's
 *  layers are gone (hard constraint 1). Shared by the DOM renderer and the pure
 *  row model: adding a second local copy silently desynchronises keyed commits. */
interface HeaderGateInput {
  readonly layers: readonly { readonly role: LayerRole }[];
  readonly folderView: FolderView | null | undefined;
}

const rolesWithHeader = (input: HeaderGateInput, role: LayerRole): boolean =>
  input.layers.some(layer => layer.role === role) ||
  Boolean(input.folderView?.order[role]?.length);

export { rolesWithHeader };
