import { installDomEventStub, resetDom } from "./panelHost.fixture.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registerPortalRoot } from "#platform/portalRoot.js";
import { bindOutsideCollapse } from "#ui/index.js";

beforeEach(installDomEventStub);
afterEach(resetDom);

describe("bindOutsideCollapse", () => {
  function makePanel() {
    const container = document.createElement("div");
    container.className = "foliplus-panel foliplus-is-expanded";
    document.body.appendChild(container);
    return container;
  }

  // bindOutsideCollapse watches document.body for removal; stub the observer
  // so a callback never leaks past jsdom unloading globals.
  function withObserverStub<T>(fn: () => T): T {
    const real = globalThis.MutationObserver;
    (globalThis as any).MutationObserver = class {
      observe() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    };
    try {
      return fn();
    } finally {
      (globalThis as any).MutationObserver = real;
    }
  }

  it("collapses when clicking outside an expanded panel", () => {
    const container = makePanel();
    bindOutsideCollapse({ container });
    const outside = document.createElement("div");
    document.body.appendChild(outside);
    outside.click();
    expect(container.classList.contains("foliplus-is-collapsed")).toBe(true);
    expect(container.classList.contains("foliplus-is-expanded")).toBe(false);
  });

  it("does not collapse when clicking inside", () => {
    const container = makePanel();
    bindOutsideCollapse({ container });
    container.click();
    expect(container.classList.contains("foliplus-is-expanded")).toBe(true);
  });

  it("does not collapse when the click detaches its own target (fold rebuild)", () => {
    // LayerControl's fold click rebuilds the list and detaches the clicked
    // row before the event reaches document. The capture-phase check runs
    // before any handler can rebuild the tree, so the node is still attached
    // and this must NOT count as an outside click.
    const container = makePanel();
    bindOutsideCollapse({ container });
    const inside = document.createElement("button");
    container.appendChild(inside);
    inside.addEventListener("click", () => inside.remove());
    inside.click();
    expect(container.classList.contains("foliplus-is-expanded")).toBe(true);
  });

  it("keeps the panel open for a press on a registered portal root", () => {
    // The shared dropdown mounts its open list on <body> and registers that
    // node under the trigger it was mounted for. A press on a row is then an
    // inside press for the panel that owns that trigger, even though the node
    // is not a descendant of the panel. (Attribution itself — and the fact
    // that one overlay's list is *not* inside another's — is asserted in
    // platform/portalRoot.test.ts, where the predicate is the unit under test;
    // bindOutsideCollapse deliberately shares one "inside" verdict per event
    // across its bindings, so nested/sister panels cannot collapse each
    // other.)
    const container = makePanel();
    const portalList = document.createElement("div");
    const row = document.createElement("button");
    portalList.appendChild(row);
    document.body.appendChild(portalList);
    const release = registerPortalRoot(portalList, container);
    try {
      bindOutsideCollapse({ container });
      row.click();
      expect(container.classList.contains("foliplus-is-expanded")).toBe(true);
      expect(container.classList.contains("foliplus-is-collapsed")).toBe(false);
    } finally {
      release();
    }
    // Once released the same node is ordinary page furniture again.
    row.click();
    expect(container.classList.contains("foliplus-is-collapsed")).toBe(true);
  });

  it("skips collapse when skipCheck returns true", () => {
    const container = makePanel();
    bindOutsideCollapse({ container, skipCheck: () => true });
    const outside = document.createElement("div");
    document.body.appendChild(outside);
    outside.click();
    expect(container.classList.contains("foliplus-is-expanded")).toBe(true);
  });

  it("does nothing for collapsed panel when clicking outside", () => {
    const container = makePanel();
    container.classList.remove("foliplus-is-expanded");
    container.classList.add("foliplus-is-collapsed");
    bindOutsideCollapse({ container });
    const outside = document.createElement("div");
    document.body.appendChild(outside);
    outside.click();
    expect(container.classList.contains("foliplus-is-collapsed")).toBe(true);
  });

  it("returns cleanup that removes the listener", () => {
    const container = makePanel();
    const cleanup = bindOutsideCollapse({ container });
    cleanup();
    const outside = document.createElement("div");
    document.body.appendChild(outside);
    outside.click();
    expect(container.classList.contains("foliplus-is-expanded")).toBe(true);
  });

  it("cleanup detaches the capture listener as well as the bubble one", () => {
    // A stale capture listener would leave insidePress true and swallow the
    // real outside press, so the panel would wrongly stay open.
    const container = makePanel();
    const inside = document.createElement("div");
    container.appendChild(inside);
    const cleanup = bindOutsideCollapse({ container });
    cleanup();

    inside.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    const outside = document.createElement("div");
    document.body.appendChild(outside);
    outside.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(container.classList.contains("foliplus-is-expanded")).toBe(true);
    outside.remove();
  });

  it("keeps the panel open when the pressed node is detached before bubble", () => {
    withObserverStub(() => {
      // Minimal fixture, not createPanelControl: this case must fail on the old
      // bubble-phase handler, which would also keep the panel open via a factory.
      const ctrl = document.createElement("div");
      ctrl.className = "foliplus-panel foliplus-ctrl-fold foliplus-is-expanded";
      document.body.appendChild(ctrl);
      const content = document.createElement("div");
      ctrl.appendChild(content);
      const btn = document.createElement("button");
      content.appendChild(btn);
      const cleanup = bindOutsideCollapse({ container: ctrl });

      // LayerControl's fold click replaces the list, so the pressed button is
      // gone by the time the document-level handler runs.
      btn.addEventListener("click", () => {
        content.innerHTML = "";
      });
      btn.dispatchEvent(new MouseEvent("click", { bubbles: true }));

      expect(ctrl.classList.contains("foliplus-is-expanded")).toBe(true);
      expect(ctrl.classList.contains("foliplus-is-collapsed")).toBe(false);

      cleanup();
      ctrl.remove();
    });
  });

  it("still collapses on an outside click", () => {
    withObserverStub(() => {
      const ctrl = document.createElement("div");
      ctrl.className = "foliplus-panel foliplus-ctrl-fold foliplus-is-expanded";
      document.body.appendChild(ctrl);
      const cleanup = bindOutsideCollapse({ container: ctrl });

      const outside = document.createElement("div");
      document.body.appendChild(outside);
      outside.dispatchEvent(new MouseEvent("click", { bubbles: true }));

      expect(ctrl.classList.contains("foliplus-is-collapsed")).toBe(true);
      expect(ctrl.classList.contains("foliplus-is-expanded")).toBe(false);

      cleanup();
      ctrl.remove();
      outside.remove();
    });
  });

  it("several panels share one document without leaking state", () => {
    // Two open panels coexist on one map (LayerControl + HeatmapControl); an
    // outside press must close both, not just the binding that happens to run
    // second. The verdict is recorded on a module-level WeakSet, so every
    // binding reads the same answer keyed by the event.
    withObserverStub(() => {
      const a = document.createElement("div");
      a.className = "foliplus-panel foliplus-ctrl-fold foliplus-is-expanded";
      const b = document.createElement("div");
      b.className = "foliplus-panel foliplus-ctrl-fold foliplus-is-expanded";
      document.body.appendChild(a);
      document.body.appendChild(b);
      const cleanupA = bindOutsideCollapse({ container: a });
      const cleanupB = bindOutsideCollapse({ container: b });

      // Both stay open: no press has happened yet.
      expect(a.classList.contains("foliplus-is-expanded")).toBe(true);
      expect(b.classList.contains("foliplus-is-expanded")).toBe(true);

      const outside = document.createElement("div");
      document.body.appendChild(outside);
      outside.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      expect(a.classList.contains("foliplus-is-collapsed")).toBe(true);
      expect(b.classList.contains("foliplus-is-collapsed")).toBe(true);

      cleanupA();
      cleanupB();
      a.remove();
      b.remove();
      outside.remove();
    });
  });

  it("several panels: an inside press must not collapse the other one", () => {
    // The capture listeners on document all run before any bubble handler, so a
    // per-binding snapshot would let panel B read "outside" for a press that
    // panel A already claimed and collapse B on the way past. Sharing the
    // verdict per event is what keeps a press inside *any* panel inside all of
    // them.
    withObserverStub(() => {
      const a = document.createElement("div");
      a.className = "foliplus-panel foliplus-ctrl-fold foliplus-is-expanded";
      const b = document.createElement("div");
      b.className = "foliplus-panel foliplus-ctrl-fold foliplus-is-expanded";
      const insideA = document.createElement("div");
      a.appendChild(insideA);
      document.body.appendChild(a);
      document.body.appendChild(b);
      const cleanupA = bindOutsideCollapse({ container: a });
      const cleanupB = bindOutsideCollapse({ container: b });

      insideA.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      expect(a.classList.contains("foliplus-is-expanded")).toBe(true);
      expect(b.classList.contains("foliplus-is-expanded")).toBe(true);

      // A later, genuinely outside press still closes both: the verdict is
      // per event, so the previous inside press must not bleed into it.
      const outside = document.createElement("div");
      document.body.appendChild(outside);
      outside.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      expect(a.classList.contains("foliplus-is-collapsed")).toBe(true);
      expect(b.classList.contains("foliplus-is-collapsed")).toBe(true);

      cleanupA();
      cleanupB();
      a.remove();
      b.remove();
      outside.remove();
    });
  });

  it("skips the capture snapshot too when skipCheck returns true", () => {
    // skipCheck is per press, so answering it only in the bubble handler would
    // record a press the caller asked to ignore; the next real outside click
    // would then find itself already marked inside and be swallowed.
    withObserverStub(() => {
      let skip = true;
      const container = makePanel();
      bindOutsideCollapse({ container, skipCheck: () => skip });

      const outside = document.createElement("div");
      document.body.appendChild(outside);
      outside.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      expect(container.classList.contains("foliplus-is-expanded")).toBe(true);

      skip = false;
      outside.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      expect(container.classList.contains("foliplus-is-collapsed")).toBe(true);
    });
  });
});
