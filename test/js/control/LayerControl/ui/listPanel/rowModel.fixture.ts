// test/js/control/LayerControl/ui/listPanel/rowModel.fixture — read-only adapters for the pure row model.
import { type FolderView, type LayerRecord } from "#core/layer/index.js";
import type { OrderView } from "#core/layer/resolve/view.js";
import * as CONST from "#control/LayerControl/const.js";
import type { LayerUI } from "#control/LayerControl/ui/index.js";
import type { buildRowsModel } from "#control/LayerControl/ui/listPanel/rowModel.js";

type RowsModelInput = Parameters<typeof buildRowsModel>[0];

/** Read the model inputs off a live UI without touching the DOM. */
const modelInputOf = (ui: LayerUI): RowsModelInput => ({
  entries: ui.c.orderView().entries,
  layers: ui.c.layers,
  folderView: ui.c.folderView as FolderView,
  fold: {
    intentRoles: ui.listPanel.foldedRoles,
    authorRoles: ui.listPanel.authorDefaultFoldedRoles,
    authorFolders: ui.listPanel.authorFoldedFolders,
    intentFolders: ui.listPanel.foldedFolders,
  },
});

/** The DOM row identity, derived only from data attributes (never position). */
const domRowKeys = (panel: HTMLElement): string[] =>
  Array.from(panel.children).map(child => {
    const el = child as HTMLElement;
    const id = el.getAttribute(CONST.DATA.LAYER_ID);
    if (id) return `layer:${id}`;
    const folderKey = el.getAttribute(CONST.DATA.FOLDER_KEY);
    if (folderKey) {
      const role = el.getAttribute(CONST.DATA.ROLE) ?? "";
      return `folder:${role}:${folderKey}`;
    }
    const role = el.getAttribute(CONST.DATA.ROLE);
    return role ? `role:${role}` : `unknown:${el.tagName}`;
  });

/** Count writes that reach the already-attached panel subtree. Detached
 *  fragment writes are intentionally not counted — they cause no layout. */
const countPanelWrites = (panel: HTMLElement) => {
  const counts = { structural: 0, setAttribute: 0, textContent: 0, innerHTML: 0 };
  const isLive = (el: unknown): boolean =>
    el instanceof Node && (el === panel || panel.contains(el));
  const proto = Element.prototype;
  const orig = {
    appendChild: proto.appendChild,
    insertBefore: proto.insertBefore,
    removeChild: proto.removeChild,
    setAttribute: proto.setAttribute,
  };
  const htmlDesc = Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML")!;
  const textDesc = Object.getOwnPropertyDescriptor(Node.prototype, "textContent")!;
  proto.appendChild = function (this: Element, node: Node) {
    if (isLive(this)) counts.structural++;
    return orig.appendChild.call(this, node);
  } as typeof proto.appendChild;
  proto.insertBefore = function (this: Element, node: Node, ref: Node | null) {
    if (isLive(this)) counts.structural++;
    return orig.insertBefore.call(this, node, ref);
  } as typeof proto.insertBefore;
  proto.removeChild = function (this: Element, node: Node) {
    if (isLive(this)) counts.structural++;
    return orig.removeChild.call(this, node);
  } as typeof proto.removeChild;
  // replaceChildren() mutates the child list natively (jsdom does not route it
  // through the patched appendChild/removeChild), so a probe that ignored it
  // would let a live clear look free. Count it as the one structural write
  // `innerHTML = ""` used to be - without the innerHTML (no HTML parse).
  const replaceDesc = Object.getOwnPropertyDescriptor(proto, "replaceChildren")!;
  proto.replaceChildren = function (this: Element, ...nodes: (Node | string)[]) {
    if (isLive(this)) counts.structural++;
    replaceDesc.value.call(this, ...nodes);
  } as typeof proto.replaceChildren;
  proto.setAttribute = function (this: Element, key: string, value: string) {
    if (isLive(this)) counts.setAttribute++;
    return orig.setAttribute.call(this, key, value);
  } as typeof proto.setAttribute;
  Object.defineProperty(Element.prototype, "innerHTML", {
    ...htmlDesc,
    set(this: Element, value: string) {
      if (isLive(this)) {
        counts.innerHTML++;
        counts.structural++;
      }
      htmlDesc.set!.call(this, value);
    },
  });
  Object.defineProperty(Node.prototype, "textContent", {
    ...textDesc,
    set(this: Node, value: string | null) {
      if (isLive(this)) counts.textContent++;
      textDesc.set!.call(this, value);
    },
  });
  return {
    counts,
    restore() {
      proto.appendChild = orig.appendChild;
      proto.insertBefore = orig.insertBefore;
      proto.removeChild = orig.removeChild;
      proto.setAttribute = orig.setAttribute;
      Object.defineProperty(proto, "replaceChildren", replaceDesc);
      Object.defineProperty(Element.prototype, "innerHTML", htmlDesc);
      Object.defineProperty(Node.prototype, "textContent", textDesc);
    },
  };
};

export { countPanelWrites, domRowKeys, modelInputOf };
export type { FolderView, LayerRecord, OrderView };
