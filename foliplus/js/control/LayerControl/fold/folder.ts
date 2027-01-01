// control/LayerControl/fold/folder — author-declared default fold state + the
// effective fold resolution the panel renders with.
//
// The author writes LayerControl(folders={"overlay": [{"name": "业务数据",
// "isFolded": True}], ...}) in Python; this module derives the author's default
// folded-folder key set from that CONF payload, and resolves the effective
// fold state a folder row renders with. The derivation is pure (DOM-free,
// storage-free) so it is unit-testable in isolation.
//
// The priority chain (frozen by the folder design):
//   built-in (expanded) < author default (this module) < user override
// (the persisted foldedRoles set). A user's manual FOLD always wins and
// then stops the author default from affecting that folder; Reset clears
// the user override and falls back to the author default.
//
// The user override is a tri-state map (absent | true | false), the same shape
// the role fold uses: an explicit EXPAND over an author default fold has to be
// distinguishable from "never touched", or an author-folded folder can never
// be opened by hand.
import {
  NODE_KEY_PREFIX,
  type OrderDoc,
  ROLE_ORDER,
  normalizeFolderName,
} from "#core/layer/index.js";
import { isString } from "#core/value/index.js";
import type { FolderDefaults } from "#foliplus/config-schema.js";

/** Build the persisted folder-fold key from the folder's stable identity.
 *  The identity is the order doc's node key (`folder:<role>:<bare key>`):
 *  the rename command rewrites only the display name and keeps the key, so
 *  keying on the name would drop the user's opinion on every rename. The bare
 *  key still folds case/whitespace for the author-default fallback, where a
 *  CONF name may not name a stored folder yet. This is the ONE place the key
 *  is built: the toggle primitive and the author derivation must agree, or a
 *  toggle writes a key the renderer never reads. */
const folderFoldKey = (role: string, key: string): string =>
  `${NODE_KEY_PREFIX.FOLDER}${role}:${normalizeFolderName(key)}`;

/** Resolve a declared folder (role + display name) to the bare doc key it
 *  currently renders as, or null when no branch displays that name. */
type FolderIdentityOf = (role: string, name: string) => string | null;

/** Derive the author's default folded-folder key set from the CONF payload.
 *
 *  `folders` is the Python LayerControl(folders=...) config (already
 *  normalized on the Python side). A section key outside overlay/base is
 *  impossible (the Python normaliser drops it), but the type is the contract
 *  and this derivation is tolerant: an unknown section is skipped, an entry
 *  without `folded: true` is expanded (the built-in default), and a
 *  missing name is skipped. The returned set uses the same doc-key identity
 *  the toggle primitive writes, so the author default and the user override
 *  compare on one vocabulary.
 *
 *  A CONF entry names a folder by its DISPLAY name, while the record is keyed
 *  by identity. `identityOf` resolves the name to the bare doc key the panel
 *  renders (a rename leaves the two apart); when it answers null the name is
 *  used as the canonical candidate, so a declared folder that does not exist
 *  yet still matches the key a later creation under that name will take.
 *
 *  @param {FolderDefaults | null | undefined} folders - The CONF.folders
 *    payload, or null when the author declared none.
 *  @param {FolderIdentityOf} identityOf - Display name -> bare doc key.
 *  @returns {Set<string>} The author-folded key set (empty when none).
 */
const authorFoldedKeys = (
  folders: FolderDefaults | null | undefined,
  identityOf?: FolderIdentityOf,
): Set<string> => {
  const keys = new Set<string>();
  if (!folders) return keys;
  // Only the two declared sections are folder roles; the Python normaliser
  // drops anything else, and this derivation mirrors that (a stray key in a
  // hand-built CONF must not become a fold state).
  for (const role of ROLE_ORDER) {
    const entries = folders[role];
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (!entry || !isString(entry.name) || entry.isFolded !== true) {
        continue;
      }
      keys.add(folderFoldKey(role, identityOf?.(role, entry.name) ?? entry.name));
    }
  }
  return keys;
};

/** Resolve the effective fold state a folder row renders with.
 *
 *  Priority: user opinion (either direction) > author default > expanded.
 *  The user opinion is the persisted `foldedFolders` map, written by the
 *  panel's own toggle and by expand-all/collapse-all; the author default is
 *  {@link authorFoldedKeys}. A user's explicit EXPAND therefore wins over an
 *  author default fold — without that, an author-folded folder could never be
 *  opened by hand.
 *
 *  @param {ReadonlySet<string>} authorKeys - The author default folded keys.
 *  @param {Readonly<Record<string, boolean>>} intentOpinion - The user override.
 *  @param {string} role - A LayerRole ("base" | "overlay").
 *  @param {string} name - The folder's bare doc key (its stable identity).
 *  @returns {boolean} True when the folder renders folded.
 */
const effectiveFolderFolded = (
  authorKeys: ReadonlySet<string>,
  intentOpinion: Readonly<Record<string, boolean>>,
  role: string,
  name: string,
): boolean => {
  const key = folderFoldKey(role, name);
  return intentOpinion[key] ?? authorKeys.has(key);
};

/** Drop persisted opinions that no longer address a folder node: a renamed
 *  folder's old key, a deleted folder's key, a hand-edited or legacy key, or a
 *  layer key. The folder doc is the identity source, so a key it does not hold
 *  can never be read again; keeping it would only grow the record forever.
 *  This is the cleanup half of the doc-key identity - no compatibility reader
 *  is added for the dropped keys (an upgrade loses the old opinions once). */
const canonicalFolderFoldKey = (key: string): string | null => {
  // The prefix check lives here, not in the caller: a key outside the folder
  // namespace must never be sliced into a folder identity.
  if (!key.startsWith(NODE_KEY_PREFIX.FOLDER)) return null;
  const rest = key.slice(NODE_KEY_PREFIX.FOLDER.length);
  const separator = rest.indexOf(":");
  // A malformed key names no folder identity: return null so the caller
  // drops it instead of keeping a key no reader can ever produce.
  if (separator < 0) return null;
  return folderFoldKey(rest.slice(0, separator), rest.slice(separator + 1));
};

const pruneFolderFolds = (
  opinions: Readonly<Record<string, boolean>>,
  doc: OrderDoc,
): Record<string, boolean> => {
  const out: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(opinions)) {
    // The record is written through folderFoldKey, so a stored key is
    // normally canonical already. A hand-edited or legacy key may carry a
    // differently-spelled name; rebuilding it through the same one key
    // builder keeps a live opinion instead of pruning it as stale.
    const canonical = canonicalFolderFoldKey(key);
    if (canonical !== null && doc.nodes[canonical] !== undefined) {
      out[canonical] = value;
    }
  }
  return out;
};

export { folderFoldKey, authorFoldedKeys, effectiveFolderFolded, pruneFolderFolds };
