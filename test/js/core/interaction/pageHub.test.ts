// test/js/core/interaction/pageHub.test.ts
// Direct unit tests for the page-level hub: per-type listener refcounts,
// fan-out, the shared observer, host untracking, and re-acquisition after the
// last host leaves. The multi-map behaviour is pinned by
// interactionManager.test.ts (T7/T8); these cases pin the hub's own contract.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  acquirePageHub,
  addDocumentType,
  releasePageHub,
  removeDocumentType,
  trackElement,
} from "#core/interaction/pageHub.js";

interface Host {
  handleDocumentEvent: ReturnType<typeof vi.fn<(event: Event) => void>>;
  unregister: ReturnType<typeof vi.fn<(component: string) => void>>;
}

const makeHost = (): Host => ({
  handleDocumentEvent: vi.fn<(event: Event) => void>(),
  unregister: vi.fn<(component: string) => void>(),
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

  it("forwards one document event to every joined host", () => {
    const a = join(makeHost());
    const b = join(makeHost());
    addDocumentType("keydown");

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );

    expect(a.handleDocumentEvent).toHaveBeenCalledTimes(1);
    expect(b.handleDocumentEvent).toHaveBeenCalledTimes(1);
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

    trackElement(host, el, "A");
    trackElement(host, el, "A");
    expect(observe).toHaveBeenCalledTimes(1);

    // A text-node removal is not an element removal: the tracked element stays.
    const text = document.createTextNode("x");
    wrapper.appendChild(text);
    wrapper.removeChild(text);
    await Promise.resolve();
    await Promise.resolve();
    expect(host.unregister).not.toHaveBeenCalled();

    wrapper.removeChild(el);
    await Promise.resolve();
    await Promise.resolve();
    expect(host.unregister).toHaveBeenCalledWith("A");

    leave(host);
    expect(disconnect).toHaveBeenCalledTimes(1);
    wrapper.remove();
  });

  it("keeps another host's tracked entry when one host leaves", async () => {
    const a = join(makeHost());
    const b = join(makeHost());
    const el = document.createElement("input");
    document.body.appendChild(el);
    trackElement(a, el, "A");
    trackElement(b, el, "B");

    leave(a);
    el.remove();
    await Promise.resolve();
    await Promise.resolve();

    expect(a.unregister).not.toHaveBeenCalled();
    expect(b.unregister).toHaveBeenCalledWith("B");
    el.remove();
  });

  it("re-creates the hub after the last host left", () => {
    const first = join(makeHost());
    addDocumentType("keydown");
    leave(first);

    const second = join(makeHost());
    addDocumentType("keydown");
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );

    expect(first.handleDocumentEvent).not.toHaveBeenCalled();
    expect(second.handleDocumentEvent).toHaveBeenCalledTimes(1);
    removeDocumentType("keydown");
  });
});
