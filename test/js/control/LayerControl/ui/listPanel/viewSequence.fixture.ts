// test/js/control/LayerControl/ui/listPanel/viewSequence.fixture.ts — shared assertion that the DOM row sequence is a projection of the resolved View.
// Test-only: production writers keep one source (order doc → View).
import { attachedPanel } from "../fixture.js";
import { expect } from "vitest";
import { type LayerRole, ORDER_KIND } from "#core/layer/index.js";
import * as CONST from "#control/LayerControl/const.js";
import type { LayerUI } from "#control/LayerControl/ui/index.js";

/** Folder/layer row tokens in DOM order. Toggle-all and role chrome rows carry
 *  no stable row key and are intentionally absent. */
const domTokens = (ui: LayerUI): string[] =>
  Array.from(attachedPanel(ui).children).flatMap(el => {
    const folderKey = el.getAttribute(CONST.DATA.FOLDER_KEY);
    if (folderKey !== null) return [`folder:${folderKey}`];
    const layerId = el.getAttribute(CONST.DATA.LAYER_ID);
    return layerId !== null ? [`layer:${layerId}`] : [];
  });

/** The same tokens from the one View the panel reads. A folder entry is one
 *  row; its members live inside that branch, not as separate top-level rows. */
const viewTokens = (ui: LayerUI): string[] => {
  const view = ui.c.orderView();
  return (["overlay", "base"] as const satisfies readonly LayerRole[]).flatMap(role =>
    (view.entries[role] ?? []).flatMap((entry: any) =>
      entry.kind === ORDER_KIND.FOLDER
        ? [
            `folder:${entry.key}`,
            ...entry.members.map((info: any) => `layer:${info.id}`),
          ]
        : [`layer:${entry.layer.id}`],
    ),
  );
};

const assertPanelMatchesView = (ui: LayerUI): void => {
  expect(
    domTokens(ui),
    "DOM row sequence must equal the resolved View sequence",
  ).toEqual(viewTokens(ui));
};

export { assertPanelMatchesView, domTokens, viewTokens };
