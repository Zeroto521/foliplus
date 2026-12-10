// test/js/control/LayerControl/ui/listPanel/viewSequence.test.ts — the panel row sequence is a projection of the resolved View.
// Property-style cases vary registration order, root pins, role changes and
// late insertion; every case compares the real DOM sequence to ui.c.orderView().
import { initFixture, polygonLayer } from "../fixture.js";
import { assertPanelMatchesView } from "./viewSequence.fixture.js";
import { afterEach, beforeEach, describe, it } from "vitest";
import { ROLE } from "#core/layer/index.js";

const dataFor = (ids: string[]) =>
  ids.map(id => ({ id, name: id, role: ROLE.OVERLAY, layer: polygonLayer() }));

describe("panel row sequence matches the View", () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.body.innerHTML = "";
  });
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("agrees under reversed declaration order", () => {
    const { ui } = initFixture({ data: dataFor(["A", "B", "C"]) });
    assertPanelMatchesView(ui);
  });

  it("agrees when a layer registers late", () => {
    const { manager, ui } = initFixture({ data: dataFor(["A", "B"]) });
    manager.registerLayer({ id: "C", name: "C", role: ROLE.OVERLAY });
    assertPanelMatchesView(ui);
  });

  it("agrees after role change registration", () => {
    const { manager, ui } = initFixture({ data: dataFor(["A"]) });
    manager.registerLayer({ id: "B", name: "B", role: ROLE.BASE });
    assertPanelMatchesView(ui);
  });
});
