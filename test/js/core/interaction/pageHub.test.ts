// test/js/core/interaction/pageHub.test.ts
// Direct unit tests for the page-level hub: per-type listener refcounts,
// fan-out, the shared observer, host untracking, and re-acquisition after the
// last host leaves. The multi-map behavior is pinned by
// interactionManager.test.ts (T7/T8); these cases pin the hub's own contract.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type HubCandidate,
  acquirePageHub,
  addDocumentType,
  releasePageHub,
  removeDocumentType,
  trackElement,
} from "#core/interaction/pageHub.js";

interface Host {
  collectCandidates: ReturnType<typeof vi.fn<(event: Event) => HubCandidate[]>>;
  unregisterRegistration: ReturnType<typeof vi.fn<(registration: number) => void>>;
}

const candidate = (over: Partial<HubCandidate> = {}): HubCandidate => ({
  priority: 0,
  containerDepth: null,
  isMapAttributed: false,
  sequence: 1,
  order: 0,
  observer: false,
  consume: () => {},
  ...over,
});

const makeHost = (candidates: HubCandidate[] = []): Host => ({
  collectCandidates: vi.fn<(event: Event) => HubCandidate[]>(() => candidates),
  unregisterRegistration: vi.fn<(registration: number) => void>(),
});

// Hosts currently joined, so a failed case never leaks a hub into the next one.
const joined: Host[] = [];
const join = (host: Host): Host => {
  acquirePageHub(host);
  joined.push(host);
  return host;
};
const leave = (host: Host): void => {
  releasePageHub(host);
  joined.splice(joined.indexOf(host), 1);
};

afterEach(() => {
  for (const host of joined.splice(0).reverse()) releasePageHub(host);
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("pageHub", () => {
  it("binds one document listener per event type until the last reference goes", () => {
    const add = vi.spyOn(document, "addEventListener");
    const remove = vi.spyOn(document, "removeEventListener");
    join(makeHost());
    join(makeHost());

    addDocumentType("keydown");
    addDocumentType("keydown");
    expect(add.mock.calls.filter(([type]) => type === "keydown")).toHaveLength(1);

    removeDocumentType("keydown");
    expect(remove.mock.calls.filter(([type]) => type === "keydown")).toHaveLength(0);

    removeDocumentType("keydown");
    expect(remove.mock.calls.filter(([type]) => type === "keydown")).toHaveLength(1);
  });

  it("consults every joined host but lets exactly one consume a document event", () => {
    const consumeA = vi.fn();
    const consumeB = vi.fn();
    const a = join(makeHost([candidate({ sequence: 1, consume: consumeA })]));
    const b = join(makeHost([candidate({ sequence: 2, consume: consumeB })]));
    addDocumentType("keydown");

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );

    expect(a.collectCandidates).toHaveBeenCalledTimes(1);
    expect(b.collectCandidates).toHaveBeenCalledTimes(1);
    // LIFO: the later activation wins, and only it runs.
    expect(consumeB).toHaveBeenCalledTimes(1);
    expect(consumeA).not.toHaveBeenCalled();
    removeDocumentType("keydown");
  });

  it("observes removals once, ignores non-HTMLElement nodes and unregisters the owner", async () => {
    const observe = vi.spyOn(MutationObserver.prototype, "observe");
    const disconnect = vi.spyOn(MutationObserver.prototype, "disconnect");
    const host = join(makeHost());
    const wrapper = document.createElement("div");
    document.body.appendChild(wrapper);
    const el = document.createElement("input");
    wrapper.appendChild(el);

    trackElement(host, el, 1);
    trackElement(host, el, 1);
    expect(observe).toHaveBeenCalledTimes(1);

    // A text-node removal is not an element removal: the tracked element stays.
    const text = document.createTextNode("x");
    wrapper.appendChild(text);
    wrapper.removeChild(text);
    await Promise.resolve();
    await Promise.resolve();
    expect(host.unregisterRegistration).not.toHaveBeenCalled();

    wrapper.removeChild(el);
    await Promise.resolve();
    await Promise.resolve();
    expect(host.unregisterRegistration).toHaveBeenCalledWith(1);

    leave(host);
    expect(disconnect).toHaveBeenCalledTimes(1);
    wrapper.remove();
  });

  it("keeps another host's tracked entry when one host leaves", async () => {
    const a = join(makeHost());
    const b = join(makeHost());
    const el = document.createElement("input");
    document.body.appendChild(el);
    trackElement(a, el, 1);
    trackElement(b, el, 2);

    leave(a);
    el.remove();
    await Promise.resolve();
    await Promise.resolve();

    expect(a.unregisterRegistration).not.toHaveBeenCalled();
    expect(b.unregisterRegistration).toHaveBeenCalledWith(2);
    el.remove();
  });

  it("re-creates the hub after the last host left", () => {
    const first = join(makeHost());
    addDocumentType("keydown");
    leave(first);

    const second = join(makeHost());
    addDocumentType("keydown");
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );

    expect(first.collectCandidates).not.toHaveBeenCalled();
    expect(second.collectCandidates).toHaveBeenCalledTimes(1);
    removeDocumentType("keydown");
  });

  // ── Defensive paths: each case drives one branch that the main scenarios
  // never reach. They pin the contract a late/stray caller relies on.
  //
  // pageHub.ts:55 (`if (!h) return;` in untrackHost) is the one branch no test
  // can reach: untrackHost is module-private and its only caller,
  // releasePageHub, already returns at pageHub.ts:73 when there is no hub, so
  // `hub` is non-null inside untrackHost by construction. It is a defensive
  // guard, not a contract; covering it would require deleting it from the
  // production code (a follow-up, not a test change).
  it("a release from a host that never joined is a no-op", () => {
    // A host built by another module instance (or already released) may call
    // release late: it must neither throw nor create a hub.
    releasePageHub(makeHost());
    const host = join(makeHost());
    addDocumentType("keydown");
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    // The stray release left refs at zero, so this join is the first host and
    // the dispatch reaches exactly it.
    expect(host.collectCandidates).toHaveBeenCalledTimes(1);
    removeDocumentType("keydown");
  });

  it("removing a type with no hub and no binding is a no-op", () => {
    // No hub exists yet: the removal must not create one (and must not throw).
    removeDocumentType("keydown");
    const host = join(makeHost());
    addDocumentType("keydown");
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    expect(host.collectCandidates).toHaveBeenCalledTimes(1);
    removeDocumentType("keydown");
  });

  it("removing a type that was never added leaves the bound listener alone", () => {
    const host = join(makeHost());
    addDocumentType("keydown");
    // "mousedown" has no count and no handler: the removal falls through to an
    // absent handler instead of unbinding the keydown listener.
    removeDocumentType("mousedown");
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    expect(host.collectCandidates).toHaveBeenCalledTimes(1);
    removeDocumentType("keydown");
  });

  it("keeps a tracked element that is still mounted when another node is removed", async () => {
    const host = join(makeHost());
    const el = document.createElement("input");
    document.body.appendChild(el);
    trackElement(host, el, 1);
    const other = document.createElement("div");
    document.body.appendChild(other);
    other.remove();
    await Promise.resolve();
    await Promise.resolve();
    // The tracked element is still in the document: the observer pass must
    // skip it, not unregister it.
    expect(host.unregisterRegistration).not.toHaveBeenCalled();
    // It is still tracked, so its real removal still unregisters.
    el.remove();
    await Promise.resolve();
    await Promise.resolve();
    expect(host.unregisterRegistration).toHaveBeenCalledWith(1);
  });

  it("a host that leaves during an unregister callback does not abort the observer pass", async () => {
    const leaving = join(makeHost());
    const other = join(makeHost());
    // A host may unload (and thus release the hub) from inside unregister.
    leaving.unregisterRegistration.mockImplementation(() => releasePageHub(leaving));
    const first = document.createElement("input");
    const second = document.createElement("input");
    const third = document.createElement("input");
    document.body.append(first, second, third);
    trackElement(leaving, first, 1);
    trackElement(leaving, second, 2);
    trackElement(other, third, 3);
    first.remove();
    second.remove();
    third.remove();
    await Promise.resolve();
    await Promise.resolve();
    // The re-entrant release untracked the leaving host's remaining element;
    // the pass skips it and still reaches the next host's element.
    expect(leaving.unregisterRegistration).toHaveBeenCalledWith(1);
    expect(other.unregisterRegistration).toHaveBeenCalledWith(3);
  });

  it("arbitrates Escape across hosts: exactly one candidate consumes", () => {
    const consumeA = vi.fn();
    const consumeB = vi.fn();
    join(makeHost([candidate({ sequence: 1, consume: consumeA })]));
    join(makeHost([candidate({ sequence: 2, consume: consumeB })]));
    addDocumentType("keydown");

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );

    // LIFO: the later activation wins, and only it runs.
    expect(consumeB).toHaveBeenCalledTimes(1);
    expect(consumeA).not.toHaveBeenCalled();
    removeDocumentType("keydown");
  });

  it("broadcasts observer candidates to every host", () => {
    const observeA = vi.fn();
    const observeB = vi.fn();
    join(makeHost([candidate({ observer: true, sequence: 1, consume: observeA })]));
    join(makeHost([candidate({ observer: true, sequence: 2, consume: observeB })]));
    addDocumentType("mousedown");

    document.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));

    expect(observeA).toHaveBeenCalledTimes(1);
    expect(observeB).toHaveBeenCalledTimes(1);
    removeDocumentType("mousedown");
  });

  it("drops an observer that ranks below the best action", () => {
    const observe = vi.fn();
    const act = vi.fn();
    join(makeHost([candidate({ observer: true, priority: -1, consume: observe })]));
    join(makeHost([candidate({ observer: false, priority: 0, consume: act })]));
    addDocumentType("keydown");

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );

    expect(act).toHaveBeenCalledTimes(1);
    expect(observe).not.toHaveBeenCalled();
    removeDocumentType("keydown");
  });

  it("prefers the deeper container when both candidates are container-bound", () => {
    const deep = vi.fn();
    const shallow = vi.fn();
    join(makeHost([candidate({ containerDepth: 3, consume: shallow })]));
    join(makeHost([candidate({ containerDepth: 1, consume: deep })]));
    addDocumentType("keydown");

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );

    expect(deep).toHaveBeenCalledTimes(1);
    expect(shallow).not.toHaveBeenCalled();
    removeDocumentType("keydown");
  });

  it("falls back to registration order when every other field ties", () => {
    const older = vi.fn();
    const newer = vi.fn();
    join(makeHost([candidate({ order: 1, consume: older })]));
    join(makeHost([candidate({ order: 2, consume: newer })]));
    addDocumentType("keydown");

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );

    expect(newer).toHaveBeenCalledTimes(1);
    expect(older).not.toHaveBeenCalled();
    removeDocumentType("keydown");
  });

  it.each([
    ["priority", { priority: 1 }, { priority: 0 }],
    ["container binding", { containerDepth: 2 }, {}],
    ["container depth", { containerDepth: 2 }, { containerDepth: 5 }],
    ["map attribution", { isMapAttributed: true }, { isMapAttributed: false }],
    ["LIFO activation", { sequence: 3 }, { sequence: 2 }],
    ["registration order", { order: 7 }, { order: 4 }],
  ])("orders by %s when every earlier field ties", (_field, winnerOver, loserOver) => {
    const winner = vi.fn();
    const loser = vi.fn();
    join(makeHost([candidate({ ...(loserOver as object), consume: loser })]));
    join(makeHost([candidate({ ...(winnerOver as object), consume: winner })]));
    addDocumentType("keydown");

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );

    expect(winner).toHaveBeenCalledTimes(1);
    expect(loser).not.toHaveBeenCalled();
    removeDocumentType("keydown");
  });
});
