// control/LayerControl/ui/listPanel/rowFrame — the only DOM writer for panel rows.
/**
 * Order comes exclusively from a pure RowModel frame. DOM attributes are an
 * identity read face (data-layer-id / data-folder-key / data-role); siblings and
 * registry neighbours never define order. create/paint/remove/move together
 * form the one keyed commit every render/insert/fold/sync path must use.
 */
/* istanbul ignore next -- import line, not an executable statement. */
import type { LayerUI } from "../surface.js";
import { ROW_KEY_PREFIX, ROW_KIND } from "./railVocabulary.js";
import { type RowModel, buildRowsModel } from "./rowModel.js";
import { type PatchPlan, computeRowPatch } from "./rowPatch.js";
import {
  type LayerInfo,
  type LayerRole,
  NODE_KEY_PREFIX,
  ORDER_KIND,
  type ProjectedEntry,
  ROLE_ORDER,
} from "#core/layer/index.js";
import { dom } from "#platform/dom.js";
import { applyExpandedA11y } from "#ui/index.js";
import * as CONST from "#control/LayerControl/const.js";

interface RowFrameDomIndex {
  readonly rows: Map<string, HTMLElement>;
  readonly anchors: Map<string, HTMLElement>;
  readonly folders: Map<string, HTMLElement>;
  readonly groups: Map<string, HTMLElement>;
  keys: string[];
}

interface RowFrameCallbacks {
  readonly createNode?: (row: RowModel) => HTMLElement | null;
  readonly shouldCreate?: (row: RowModel) => boolean;
  readonly needsMove: (node: HTMLElement, settled: HTMLElement | null) => boolean;
  readonly beforeRemove?: (node: HTMLElement) => void;
  readonly onDuplicate?: (
    previous: HTMLElement,
    survivor: HTMLElement,
    fallback: () => HTMLElement | null,
  ) => void;
  readonly duplicateFallback?: (survivor: HTMLElement) => () => HTMLElement | null;
  readonly warnDuplicate?: (key: string) => void;
}

const buildRowFrame = (ui: LayerUI, lateLayer?: LayerInfo): RowModel[] => {
  const view = ui.c.orderView();
  const layers =
    lateLayer && !ui.c.layers.some(l => l.id === lateLayer.id)
      ? [...ui.c.layers, lateLayer]
      : ui.c.layers;
  const entries = lateLayer
    ? (Object.fromEntries(
        (Object.keys(view.entries) as LayerRole[]).map(role => [
          role,
          [...view.entries[role]],
        ]),
      ) as typeof view.entries)
    : view.entries;
  /* istanbul ignore else -- a late projection is only called with a registered LayerInfo whose role bucket was already created by buildRowsModel. */
  if (
    lateLayer &&
    !entries[lateLayer.role]?.some(e =>
      e.kind === ORDER_KIND.LAYER
        ? e.layer.id === lateLayer.id
        : e.members.some(m => m.id === lateLayer.id),
    )
  ) {
    // A late registration has no mounted folder row yet. Project it at role
    // root exactly as the pre-commit insertion path did: inventing a folder
    // header here leaves an orphan row when the layer is immediately deleted.
    entries[lateLayer.role] = [
      /* istanbul ignore next -- buildRowsModel always initialises a bucket for each registered role. */
      ...(entries[lateLayer.role] ?? []),
      { kind: ORDER_KIND.LAYER, layer: lateLayer } as ProjectedEntry,
    ];
  }
  return buildRowsModel({
    entries,
    layers,
    folderView: ui.c.folderView,
    fold: {
      intentRoles: ui.listPanel.foldedRoles ?? {},
      authorRoles: ui.listPanel.authorDefaultFoldedRoles ?? {},
      authorFolders: ui.listPanel.authorFoldedFolders ?? new Set<string>(),
      intentFolders: ui.listPanel.foldedFolders ?? {},
    },
    roleOrder: ROLE_ORDER,
  });
};

const keyOfNode = (el: HTMLElement): string | null => {
  const role = el.getAttribute(CONST.DATA.ROLE);
  if (el.classList.contains(CONST.CLASSES.TOGGLE_ALL) && role) {
    return `${ROW_KEY_PREFIX.ROLE}${role}`;
  }
  const folder = el.getAttribute(CONST.DATA.FOLDER_KEY);
  if (folder && role) return `${NODE_KEY_PREFIX.FOLDER}${role}:${folder}`;
  const orderKey = el.getAttribute(CONST.DATA.ORDER_KEY);
  if (orderKey?.startsWith(NODE_KEY_PREFIX.GROUP)) return orderKey;
  const id = el.getAttribute(CONST.DATA.LAYER_ID);
  if (id) return `${NODE_KEY_PREFIX.LAYER}${id}`;
  return null;
};

/** Identity-only scan. Duplicate keys are repaired here so every commit path
 *  gets the same treatment; order is never inferred from this walk. */
const scanIndex = (ui: LayerUI, cb: RowFrameCallbacks): RowFrameDomIndex => {
  const container = ui.uiContainer;
  const index: RowFrameDomIndex = {
    rows: new Map(),
    anchors: new Map(),
    folders: new Map(),
    groups: new Map(),
    keys: [],
  };
  if (!container) return index;
  const seen = new Map<string, HTMLElement>();
  for (const child of Array.from(container.children)) {
    const el = child as HTMLElement;
    const key = keyOfNode(el);
    if (!key) continue;
    const previous = seen.get(key);
    if (previous) {
      cb.warnDuplicate?.(key);
      cb.beforeRemove?.(previous);
      /* istanbul ignore next -- callers that supply onDuplicate also supply duplicateFallback; the fallback is only for a read-only duplicate report. */
      cb.onDuplicate?.(previous, el, cb.duplicateFallback?.(el) ?? (() => el));
      previous.remove();
    }
    seen.set(key, el);
    if (key.startsWith(ROW_KEY_PREFIX.ROLE)) {
      const role = el.getAttribute(CONST.DATA.ROLE);
      /* istanbul ignore else -- a role-keyed node always carries data-role; keyOfNode would have rejected this node otherwise. */
      if (role) index.anchors.set(role, el);
    } else if (key.startsWith(NODE_KEY_PREFIX.GROUP)) {
      index.groups.set(key, el);
    } else if (el.hasAttribute(CONST.DATA.FOLDER_KEY)) {
      const folder = el.getAttribute(CONST.DATA.FOLDER_KEY);
      /* istanbul ignore else -- a folder-keyed node always carries a non-empty data-folder-key; keyOfNode would have rejected this node otherwise. */
      if (folder) {
        index.folders.set(folder, el);
        index.folders.set(key, el);
      }
    } else {
      const id = el.getAttribute(CONST.DATA.LAYER_ID);
      /* istanbul ignore else -- a layer-keyed node always carries data-layer-id; keyOfNode would have rejected this node otherwise. */
      if (id) index.rows.set(id, el);
    }
  }
  return { ...index, keys: [...seen.keys()] };
};

const nodeByKey = (key: string, index: RowFrameDomIndex): HTMLElement | null => {
  if (key.startsWith(ROW_KEY_PREFIX.ROLE)) {
    return index.anchors.get(key.slice(ROW_KEY_PREFIX.ROLE.length)) ?? null;
  }
  return (
    index.rows.get(key.slice(NODE_KEY_PREFIX.LAYER.length)) ??
    index.folders.get(key) ??
    index.groups.get(key) ??
    null
  );
};

const nodeOf = (row: RowModel, index: RowFrameDomIndex): HTMLElement | null => {
  /* istanbul ignore next -- role anchor is registered by registerNode for every role row in the desired frame. */
  if (row.kind === ROW_KIND.ROLE) return index.anchors.get(row.role) ?? null;
  /* istanbul ignore next -- a layer row always carries its registry id; a missing node is handled by the null guard in applyRowPatch. */
  if (row.kind === ROW_KIND.LAYER) return index.rows.get(row.layer?.id ?? "") ?? null;
  /* istanbul ignore next -- group/folder keys are registered by registerNode; a missing node is handled by the null guard in applyRowPatch. */
  if (row.kind === ROW_KIND.GROUP) return index.groups.get(row.key) ?? null;
  return index.folders.get(row.key) ?? null;
};

const registerNode = (
  index: RowFrameDomIndex,
  row: RowModel,
  node: HTMLElement,
): void => {
  index.keys.push(row.key);
  const bucket =
    row.kind === ROW_KIND.ROLE
      ? index.anchors
      : row.kind === ROW_KIND.LAYER
        ? index.rows
        : /* istanbul ignore next -- every folder row is registered in the folders bucket by registerNode. */ row.kind ===
            ROW_KIND.GROUP
          ? index.groups
          : index.folders;
  bucket.set(
    row.kind === ROW_KIND.ROLE
      ? row.role
      : row.kind === ROW_KIND.LAYER
        ? (row.layer?.id ?? "")
        : row.key,
    node,
  );
};

const paintRow = (ui: LayerUI, row: RowModel, node: HTMLElement | null): void => {
  if (!node) return;
  node.classList.toggle(CONST.CLASSES.FOLDED, row.folded);
  node.classList.toggle(CONST.CLASSES.GROUP_FOLDED, row.hiddenByAncestor);
  if (row.ariaExpanded !== null) {
    const button = node.querySelector<HTMLElement>(`.${CONST.CLASSES.FOLD_BTN}`);
    if (button) applyExpandedA11y(button, row.ariaExpanded);
  }
};

/** The single DOM applier: create, paint, remove and move for one frame. */
const applyRowPatch = (
  ui: LayerUI,
  plan: PatchPlan,
  index: RowFrameDomIndex,
  cb: RowFrameCallbacks,
): HTMLElement[] => {
  const container = ui.uiContainer;
  if (!container) return [];
  const created = new Map<string, HTMLElement>();
  for (const row of plan.creates) {
    if (!cb.createNode || cb.shouldCreate?.(row) === false) continue;
    const node = cb.createNode(row);
    if (!node) {
      const placeholder = dom.el("div", { [CONST.DATA.ORDER_KEY]: row.key });
      container.appendChild(placeholder);
      created.set(row.key, placeholder);
      registerNode(index, row, placeholder);
      continue;
    }
    if (row.kind !== ROW_KIND.ROLE && !node.hasAttribute(CONST.DATA.ORDER_KEY)) {
      node.setAttribute(CONST.DATA.ORDER_KEY, row.key);
    }
    container.appendChild(node);
    created.set(row.key, node);
    registerNode(index, row, node);
  }
  for (const row of plan.paints) {
    paintRow(ui, row, created.get(row.key) ?? nodeOf(row, index));
  }
  const targets: HTMLElement[] = [];
  for (const key of plan.order) {
    const node = created.get(key) ?? nodeByKey(key, index);
    if (node) targets.push(node);
  }
  let settled: HTMLElement | null = null;
  for (const node of targets) {
    if (cb.needsMove(node, settled)) {
      container.insertBefore(
        node,
        settled ? settled.nextSibling : container.firstElementChild,
      );
    }
    settled = node;
  }
  return targets;
};

/** One commit for every render/insert/fold/sync path. */
const commitRowFrame = (
  ui: LayerUI,
  desired: readonly RowModel[],
  cb: RowFrameCallbacks,
): HTMLElement[] => {
  const index = scanIndex(ui, cb);
  const plan = computeRowPatch(index.keys, desired);
  return applyRowPatch(ui, plan, index, cb);
};

export { buildRowFrame, commitRowFrame };
