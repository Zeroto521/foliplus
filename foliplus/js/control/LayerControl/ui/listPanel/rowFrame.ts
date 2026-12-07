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
import { applyRowView, buildRowCell, countTooltip, writeRoleCount } from "./rowView.js";
import { roleAggregates } from "./visibility.js";
import {
  type LayerInfo,
  type LayerRole,
  NODE_KEY_PREFIX,
  ORDER_KIND,
  type ProjectedEntry,
  ROLE,
  ROLE_ORDER,
  layerIdOf,
} from "#core/layer/index.js";
import { dom } from "#platform/dom.js";
import { applyExpandedA11y } from "#ui/index.js";
import * as CONST from "#control/LayerControl/const.js";
import { readFoldFacts } from "#control/LayerControl/fold/index.js";

interface RowFrameDomIndex {
  readonly rows: Map<string, HTMLElement>;
  readonly anchors: Map<string, HTMLElement>;
  readonly folders: Map<string, HTMLElement>;
  readonly groups: Map<string, HTMLElement>;
  keys: string[];
}

/** One committed row frame: the pure model sequence plus the identity-only
 *  DOM index scanIndex already builds. Drag never reads attributes; this is
 *  the panel's one identity read face, reused instead of a second index. */
interface RowFrameView {
  readonly rows: readonly RowModel[];
  readonly rowAt: (element: Element | null) => RowModel | null;
  readonly nodeOf: (rowKey: string) => HTMLElement | null;
  readonly byKey: Map<string, RowModel>;
}

const createRowFrameView = (
  rows: readonly RowModel[],
  index: RowFrameDomIndex,
): RowFrameView => {
  const byKey = new Map(rows.map(row => [row.key, row]));
  return {
    rows,
    byKey,
    rowAt: element => {
      const key = element?.getAttribute(CONST.DATA.ORDER_KEY);
      return key ? (byKey.get(key) ?? null) : null;
    },
    nodeOf: rowKey => nodeByKey(rowKey, index),
  };
};

/** Identity facts from the one DOM scan, for diagnostics (never a second index). */
interface RowFrameScan {
  readonly layerIds: readonly string[];
  readonly roleKeys: readonly string[];
}

interface RowFrameCallbacks {
  readonly createNode?: (row: RowModel) => HTMLElement | null;
  readonly shouldCreate?: (row: RowModel) => boolean;
  readonly needsMove: (node: HTMLElement, settled: HTMLElement | null) => boolean;
  readonly beforeRemove?: (node: HTMLElement) => void;
  /** Observe the scan's identity outcome (duplicates already repaired). */
  readonly onScan?: (scan: RowFrameScan) => void;
  readonly onDuplicate?: (
    previous: HTMLElement,
    survivor: HTMLElement,
    fallback: () => HTMLElement | null,
  ) => void;
  readonly duplicateFallback?: (survivor: HTMLElement) => () => HTMLElement | null;
  readonly warnDuplicate?: (key: string) => void;
}

const buildRowFrame = (
  ui: LayerUI,
  lateLayer?: LayerInfo,
  opts: {
    content?: boolean;
    contentFor?: {
      layers?: ReadonlySet<string>;
      roles?: ReadonlySet<string>;
    };
  } = {},
): RowModel[] => {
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
  // One aggregate read per role per frame, shared by that role's header and
  // its folder rows. Layer content reuses the panel's one cell builder, so the
  // model carries the same values the incremental painters write.
  const aggregatesByRole = new Map<string, ReturnType<typeof roleAggregates>>();
  const aggregatesOf = (role: LayerRole) => {
    let aggregates = aggregatesByRole.get(role);
    if (!aggregates) {
      aggregates = roleAggregates(ui, role);
      aggregatesByRole.set(role, aggregates);
    }
    return aggregates;
  };
  return buildRowsModel({
    entries,
    layers,
    folderView: ui.c.folderView,
    fold: readFoldFacts(ui.listPanel),
    roleOrder: ROLE_ORDER,
    ...(opts.content === false
      ? {}
      : {
          contentFor: opts.contentFor,
          contentOf: (layer: LayerInfo) => buildRowCell(ui, layer),
          countsOf: ({
            kind,
            role,
            key,
          }: {
            kind: typeof ROW_KIND.ROLE | typeof ROW_KIND.FOLDER;
            role: LayerRole;
            key: string | null;
          }) => {
            const aggregates = aggregatesOf(role);
            const vis =
              kind === ROW_KIND.FOLDER && key
                ? (aggregates.folders.get(key) ?? { total: 0, on: 0 })
                : aggregates;
            return {
              total: vis.total,
              on: vis.on,
              tooltip: countTooltip(ui, "layers_count_tooltip", vis.on, vis.total),
            };
          },
        }),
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
  const id = layerIdOf(key);
  return (
    (id === null ? undefined : index.rows.get(id)) ??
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
    const expanded = row.ariaExpanded;
    const button = node.querySelector<HTMLElement>(`.${CONST.CLASSES.FOLD_BTN}`);
    if (button) applyExpandedA11y(button, expanded);
    // The row is itself an option in the listbox and mirrors the fold state
    // for assistive tech (the folder row sets it at render time); repaint it
    // from the same fact so an in-place fold cannot leave a stale
    // aria-expanded.
    if (node.hasAttribute("aria-expanded")) applyExpandedA11y(node, expanded);
    // A thin test stub may carry no translator; the titles are then left as
    // the render path wrote them.
    if (typeof ui.T === "function") {
      // Action title: folded offers unfold and vice versa. Repaint it on the
      // node the render path owns it on - a folder row's fold control is its
      // button, a role header's is the row itself - and never create one on
      // the other node.
      const title = ui.T(expanded ? "fold_tooltip" : "unfold_tooltip");
      if (button?.hasAttribute("title") && button.title !== title) {
        button.title = title;
      }
      if (node.hasAttribute("title") && node.title !== title) node.title = title;
    }
  }
  const paint = row.paint?.();
  if (!paint) return;
  if (paint.kind === ROW_KIND.LAYER) {
    applyRowView(ui, node, paint.cell);
    return;
  }
  // The type cell's sentence names the row the same way its render path does:
  // role headers by their role label, folder rows by the folder name.
  const label =
    row.kind === ROW_KIND.ROLE
      ? ui.T(row.role === ROLE.BASE ? "base_map_label" : "data_layer_label")
      : row.kind === ROW_KIND.FOLDER && row.entry && "name" in row.entry
        ? row.entry.name
        : undefined;
  writeRoleCount(node, paint.total, paint.on, paint.tooltip, label);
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
  cb.onScan?.({
    layerIds: [...index.rows.keys()],
    roleKeys: [...index.anchors.keys()],
  });
  const plan = computeRowPatch(index.keys, desired);
  const targets = applyRowPatch(ui, plan, index, cb);
  // Publish after the commit, never before: a frame that names nodes the
  // commit has not placed would let a gesture resolve a stale row. A surface
  // with no container (teardown, stubs) mounts nothing, so it has no frame to
  // publish and may not even carry the panel record.
  if (ui.uiContainer) {
    ui.listPanel.rowFrame = createRowFrameView(desired, index);
  }
  return targets;
};

/** Publish the frame for a pass that rendered rows directly (the full rebuild
 *  paints a fragment before appending). The model still owns identity and
 *  order; this read only fills the element index, so the section is a passive
 *  projector, not a second row source. */
const publishRowFrame = (ui: LayerUI): void => {
  const container = ui.uiContainer;
  if (!container) return;
  ui.listPanel.rowFrame = createRowFrameView(
    buildRowFrame(ui),
    // scanIndex only reads the optional identity callbacks; needsMove is a
    // commit-only channel, so this publish pass has none to supply.
    scanIndex(ui, {} as RowFrameCallbacks),
  );
};

/** The committed model rows, visual order. Empty before the first commit. */
const frameRows = (ui: LayerUI): readonly RowModel[] =>
  ui.listPanel.rowFrame?.rows ?? [];

/** The model row a mounted element carries, or null when it is not a row of
 *  the committed frame. */
const rowAt = (ui: LayerUI, element: Element | null): RowModel | null =>
  element ? (ui.listPanel.rowFrame?.rowAt(element) ?? null) : null;

/** The mounted element for one model row key, or null when it is not mounted. */
const rowNode = (ui: LayerUI, rowKey: string): HTMLElement | null =>
  ui.listPanel.rowFrame?.nodeOf(rowKey) ?? null;

export { buildRowFrame, commitRowFrame, frameRows, publishRowFrame, rowAt, rowNode };
export type { RowFrameView };
