// test/js/control/LayerControl/ui/listPanel/list.order — the panel's row and
// header order have one source: the resolved View and ROLE_ORDER. A direct
// registry splice (the old second projection) must not change either.
import { attachedPanel, initFixture } from "../fixture.js";
import { folderFixture } from "./drag.fixture.js";
import { describe, expect, it, vi } from "vitest";
import { LayerRegistry, ROLE } from "#core/layer/index.js";
import * as CONST from "#control/LayerControl/const.js";
import { syncRowOrder } from "#control/LayerControl/ui/listPanel/index.js";

/** DOM row sequence: folder rows and layer rows both carry an order key. */
const domIds = (ui: any, role: string): string[] =>
  Array.from(attachedPanel(ui).querySelectorAll<HTMLElement>("[data-order-key]"))
    .filter(
      row =>
        (row.getAttribute(CONST.DATA.ROLE) ??
          row.getAttribute(CONST.DATA.LAYER_TYPE)) === role,
    )
    .map(row => row.getAttribute(CONST.DATA.ORDER_KEY) ?? "");

/** The same sequence from the one resolved View (mirror of the order guard). */
const viewIds = (ui: any, role: string): string[] => {
  const view = ui.c.orderView();
  const rows = view.rows[role] ?? [];
  const entries = view.entries[role] ?? [];
  const out: string[] = [];
  for (const row of rows) {
    out.push(row.key);
    if (row.kind === "layer") continue;
    const domEntry = attachedPanel(ui).querySelector<HTMLElement>(
      `[${CONST.DATA.ORDER_KEY}="${CSS.escape(row.key)}"]`,
    );
    const branchKey =
      domEntry?.getAttribute(CONST.DATA.FOLDER_KEY) ??
      domEntry?.getAttribute(CONST.DATA.MEMBER_OF);
    if (!branchKey) continue;
    const entry = entries.find((e: any) => "members" in e && e.key === branchKey);
    for (const member of entry?.members ?? []) out.push(`layer:${member.id}`);
  }
  return out;
};

describe("panel row order survives registry corruption", () => {
  it("keeps DOM rows equal to View rows after a direct registry splice", () => {
    const { ui } = folderFixture(["a", "b"]);
    const before = domIds(ui, "overlay");
    expect(before).toEqual(viewIds(ui, "overlay"));
    expect(before.length).toBeGreaterThan(2);

    // The registry list is read-only; the constructor is the one entry that
    // accepts a reversed (registration-order) layout, which is exactly the
    // corruption that would invent a second row-order source if rows were
    // sequenced from the registry instead of the View.
    ui.c.layerRegistry = new LayerRegistry([...ui.c.layerRegistry.layers].reverse());
    syncRowOrder(ui);

    expect(domIds(ui, "overlay")).toEqual(before);
    expect(domIds(ui, "overlay")).toEqual(viewIds(ui, "overlay"));
  });

  it("reads the View once per pass, not once per row", () => {
    const { ui } = folderFixture(["a", "b", "c"]);
    const spy = vi.spyOn(ui.c, "orderView");
    try {
      syncRowOrder(ui);
      // A fixed upper bound (not an exact count): extra reads are cheap
      // today but every one is a chance to reintroduce a second source.
      expect(spy.mock.calls.length).toBeLessThanOrEqual(4);
      expect(spy.mock.calls.length).toBeGreaterThan(0);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("role headers stay in the fixed role order", () => {
  const { ui } = initFixture({
    data: [
      {
        id: "o1",
        name: "o1",
        role: "overlay",
        layer: { options: {}, eachLayer: vi.fn() },
      },
      {
        id: "b1",
        name: "b1",
        role: "base",
        layer: { options: {}, eachLayer: vi.fn() },
      },
    ],
  });
  const headers = () =>
    Array.from(
      attachedPanel(ui).querySelectorAll<HTMLElement>(CONST.SEL.TOGGLE_ALL),
    ).map(el => el.dataset.role);

  it("starts with overlay before base", () => {
    expect(headers()).toEqual([ROLE.OVERLAY, ROLE.BASE]);
  });

  it("keeps overlay before base even when the registry is reversed", () => {
    ui.c.layerRegistry = new LayerRegistry([...ui.c.layerRegistry.layers].reverse());
    syncRowOrder(ui);
    expect(headers()).toEqual([ROLE.OVERLAY, ROLE.BASE]);
    // Each header still sits ahead of its own rows.
    const seq = Array.from(attachedPanel(ui).children).map(el => {
      const node = el as HTMLElement;
      if (node.classList.contains(CONST.CLASSES.TOGGLE_ALL)) {
        return `header:${node.dataset.role}`;
      }
      if (node.getAttribute(CONST.DATA.LAYER_ID)) {
        return `row:${node.getAttribute(CONST.DATA.LAYER_TYPE)}`;
      }
      return null;
    });
    const pos = (s: string) => seq.indexOf(s);
    const firstRow = (role: string) => seq.findIndex(x => x === `row:${role}`);
    const lastRow = (role: string) => seq.lastIndexOf(`row:${role}`);
    expect(pos("header:overlay")).toBeLessThan(firstRow("overlay"));
    expect(pos("header:base")).toBeLessThan(firstRow("base"));
    expect(lastRow("overlay")).toBeLessThan(pos("header:base"));
  });
});
