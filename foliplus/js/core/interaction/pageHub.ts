// core/interaction/pageHub — page-level owner of document listeners and the DOM observer.
//
// InteractionManager is per map, but its document-level side effects are not:
// one keydown listener and one MutationObserver serve every map on the page.
// This hub is the singleton that owns them (reference counted by managers), so
// N maps no longer mean N listeners and N observers. It deliberately knows
// nothing about shortcut matching: each host keeps its own entry list and the
// hub only forwards events and element-removal cleanups. Cross-map arbitration
// is layered on top of this single dispatch point, not inside the hosts.
//
// Scope contract: this is a per-runtime-instance singleton, not a
// per-document one. The foliplus runtime is injected once per page
// (foliplus-common.min.js), so every map sharing that runtime shares this hub;
// an independent figure has its own runtime and therefore its own hub, which is
// the intended isolation (no cross-figure key stealing). The S3e overlay
// registry integration follows the same contract.
interface HubHost {
  /** Receive one document-level event (the host filters it against its entries). */
  handleDocumentEvent(event: Event): void;
  /** Drop every shortcut registered by this host under `component`. */
  unregister(component: string): void;
}

interface TrackedElement {
  host: HubHost;
  component: string;
}

interface PageHub {
  refs: number;
  hosts: Set<HubHost>;
  docCounts: Map<string, number>;
  docHandlers: Map<string, (event: Event) => void>;
  observer: MutationObserver | null;
  tracked: Map<HTMLElement, TrackedElement[]>;
}

let hub: PageHub | null = null;

const ensureHub = (): PageHub => {
  if (hub) return hub;
  hub = {
    refs: 0,
    hosts: new Set(),
    docCounts: new Map(),
    docHandlers: new Map(),
    observer: null,
    tracked: new Map(),
  };
  return hub;
};

const untrackHost = (host: HubHost): void => {
  const h = hub;
  if (!h) return;
  for (const [el, list] of h.tracked) {
    const kept = list.filter(entry => entry.host !== host);
    if (kept.length === 0) h.tracked.delete(el);
    else h.tracked.set(el, kept);
  }
};

/** Join the page hub (callers guard their own join, so refs stay balanced). */
const acquirePageHub = (host: HubHost): void => {
  const h = ensureHub();
  h.refs++;
  h.hosts.add(host);
};

/** Leave the page hub; the last host tears the listeners and observer down. */
const releasePageHub = (host: HubHost): void => {
  const h = hub;
  if (!h) return;
  untrackHost(host);
  h.hosts.delete(host);
  h.refs--;
  if (h.refs > 0) return;
  for (const [type, handler] of h.docHandlers) {
    // listener-exempt: paired with the refcounted add in addDocumentType; the hub owns both ends.
    document.removeEventListener(type, handler);
  }
  h.observer?.disconnect();
  hub = null;
};

/** Add one document listener reference for `type` (first reference binds it). */
const addDocumentType = (type: string): void => {
  const h = ensureHub();
  const count = (h.docCounts.get(type) ?? 0) + 1;
  h.docCounts.set(type, count);
  if (count > 1) return;
  const handler = (event: Event): void => {
    // Snapshot: a handler may unload a map (and thus leave the hub) mid-dispatch.
    for (const host of [...h.hosts]) host.handleDocumentEvent(event);
  };
  // listener-exempt: the page hub is the single owner of document listeners for every map; the per-type refcount pairs this with removeDocumentType.
  document.addEventListener(type, handler);
  h.docHandlers.set(type, handler);
};

/** Drop one document listener reference for `type` (last reference unbinds it). */
const removeDocumentType = (type: string): void => {
  const h = hub;
  if (!h) return;
  const count = (h.docCounts.get(type) ?? 0) - 1;
  if (count > 0) {
    h.docCounts.set(type, count);
    return;
  }
  h.docCounts.delete(type);
  const handler = h.docHandlers.get(type);
  if (handler) {
    // listener-exempt: pair of the addDocumentType binding, removed only when the last entry for the type goes.
    document.removeEventListener(type, handler);
    h.docHandlers.delete(type);
  }
};

const ensureObserver = (h: PageHub): void => {
  if (h.observer) return;
  h.observer = new MutationObserver(mutations => {
    for (const mutation of mutations) {
      for (const removed of mutation.removedNodes) {
        if (!(removed instanceof HTMLElement)) continue;
        for (const el of [...h.tracked.keys()]) {
          if (document.body.contains(el)) continue;
          const tracked = h.tracked.get(el) ?? [];
          h.tracked.delete(el);
          for (const entry of tracked) entry.host.unregister(entry.component);
        }
      }
    }
  });
  h.observer.observe(document.body, { childList: true, subtree: true });
};

/** Track an element so its removal from the DOM unregisters the host's entries. */
const trackElement = (host: HubHost, el: HTMLElement, component: string): void => {
  const h = ensureHub();
  const list = h.tracked.get(el) ?? [];
  if (!list.some(t => t.host === host && t.component === component)) {
    list.push({ host, component });
  }
  h.tracked.set(el, list);
  ensureObserver(h);
};

export {
  acquirePageHub,
  addDocumentType,
  releasePageHub,
  removeDocumentType,
  trackElement,
};
