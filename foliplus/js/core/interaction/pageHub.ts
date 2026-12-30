// core/interaction/pageHub — page-level owner of document listeners and the DOM observer.
//
// InteractionManager is per map, but its document-level side effects are not:
// one listener per registered event type and one MutationObserver serve every
// map on the page.
// This hub is the singleton that owns them (reference counted by managers), so
// N maps no longer mean N listeners and N observers. It deliberately knows
// nothing about shortcut matching: each host keeps its own entry list and
// answers the hub's per-event candidate query. The hub owns the one dispatch
// rule for every event type (collect candidates, order them, exactly one
// consumes), so cross-map arbitration is layered on this single point rather
// than being an Escape-only special case inside the hosts.
//
// Scope contract: this is a per-runtime-instance singleton, not a
// per-document one. The foliplus runtime is injected once per page
// (foliplus-common.min.js), so every map sharing that runtime shares this hub;
// an independent figure has its own runtime and therefore its own hub, which is
// the intended isolation (no cross-figure key stealing). The overlay
// registry integration follows the same contract.
/** One host's best matching entry for a document event, with the fields the
 *  page-wide ordering compares. The host decides matching; the hub decides the
 *  single winner. */
interface HubCandidate {
  /** Higher wins. */
  priority: number;
  /** Null for a document-level entry; otherwise the distance from
   *  `document.activeElement` to the entry's container (smaller = deeper =
   *  more specific). */
  containerDepth: number | null;
  /** True when focus lies inside the host map's own container. */
  isMapAttributed: boolean;
  /** Global activation sequence: a later activation wins (LIFO). */
  sequence: number;
  /** Registration order inside the host: the final stable tie-break. */
  order: number;
  /** True when the entry must not disturb the event (`preventDefault: false`).
   *  An observer never claims the event, so it must not starve another map's
   *  observer; an action is the claimer and stays single-consumer. */
  observer: boolean;
  /** Claim the event: preventDefault/stopPropagation per the entry, run handler. */
  consume: (event: Event) => void;
}

interface HubHost {
  /** Best matching document-level entries of this host for one event, for the
   *  page-wide single-consumer arbitration. Empty when the host has none or a
   *  native control owns the key. */
  collectCandidates(event: Event): HubCandidate[];
  /** Drop the shortcuts created by one `register()` call. */
  unregisterRegistration(registration: number): void;
}

interface TrackedElement {
  host: HubHost;
  registration: number;
}

interface PageHub {
  refs: number;
  hosts: Set<HubHost>;
  docCounts: Map<string, number>;
  docHandlers: Map<string, (event: Event) => void>;
  observer: MutationObserver | null;
  tracked: Map<HTMLElement, TrackedElement[]>;
  /** Global activation counter for the cross-host LIFO tie-break. */
  sequence: number;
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
    sequence: 0,
  };
  return hub;
};

/** Next global activation sequence for the cross-host LIFO tie-break. It only
 *  grows within one hub lifetime: releasePageHub drops the hub object, so the
 *  next hub (a later page/runtime instance) starts again from 1. */
const nextActivationSequence = (): number => ++ensureHub().sequence;

/** The one page-wide event order: priority, then container specificity, then
 *  map attribution, then LIFO activation, then registration order. */
const compareCandidates = (a: HubCandidate, b: HubCandidate): number => {
  if (a.priority !== b.priority) return b.priority - a.priority;
  const aBound = a.containerDepth !== null;
  const bBound = b.containerDepth !== null;
  if (aBound !== bBound) return aBound ? -1 : 1;
  if (aBound && bBound && a.containerDepth !== b.containerDepth) {
    return (a.containerDepth as number) - (b.containerDepth as number);
  }
  if (a.isMapAttributed !== b.isMapAttributed) return a.isMapAttributed ? -1 : 1;
  if (a.sequence !== b.sequence) return b.sequence - a.sequence;
  return b.order - a.order;
};

const untrackHost = (host: HubHost): void => {
  const pageHub = hub;
  if (!pageHub) return;
  for (const [el, list] of pageHub.tracked) {
    const kept = list.filter(entry => entry.host !== host);
    if (kept.length === 0) pageHub.tracked.delete(el);
    else pageHub.tracked.set(el, kept);
  }
};

/** Join the page hub (callers guard their own join, so refs stay balanced). */
const acquirePageHub = (host: HubHost): void => {
  const pageHub = ensureHub();
  pageHub.refs++;
  pageHub.hosts.add(host);
};

/** Leave the page hub; the last host tears the listeners and observer down. */
const releasePageHub = (host: HubHost): void => {
  const pageHub = hub;
  if (!pageHub) return;
  untrackHost(host);
  pageHub.hosts.delete(host);
  pageHub.refs--;
  if (pageHub.refs > 0) return;
  for (const [type, handler] of pageHub.docHandlers) {
    // listener-exempt: paired with the refcounted add in addDocumentType; the hub owns both ends.
    document.removeEventListener(type, handler);
  }
  pageHub.observer?.disconnect();
  hub = null;
};

/** Add one document listener reference for `type` (first reference binds it). */
const addDocumentType = (type: string): void => {
  const pageHub = ensureHub();
  const count = (pageHub.docCounts.get(type) ?? 0) + 1;
  pageHub.docCounts.set(type, count);
  if (count > 1) return;
  const handler = (event: Event): void => {
    // Snapshot: a handler may unload a map (and thus leave the hub) mid-dispatch.
    const candidates: HubCandidate[] = [];
    for (const host of [...pageHub.hosts]) {
      candidates.push(...host.collectCandidates(event));
    }
    if (candidates.length === 0) return;
    candidates.sort(compareCandidates);
    // An observer never claims the event, so it must not starve another map's
    // observer: every observer is delivered. It is still a fallback, though:
    // an action that outranks it keeps the event (a panel Escape keeps the
    // first press from also leaving pseudo fullscreen). The best action is the
    // one claimer; with no action at all, every observer is delivered.
    const bestAction = candidates.find(c => !c.observer);
    for (const c of candidates) {
      if (!c.observer) continue;
      if (bestAction && compareCandidates(c, bestAction) > 0) continue;
      c.consume(event);
    }
    bestAction?.consume(event);
  };
  // listener-exempt: the page hub is the single owner of document listeners for every map; the per-type refcount pairs this with removeDocumentType.
  document.addEventListener(type, handler);
  pageHub.docHandlers.set(type, handler);
};

/** Drop one document listener reference for `type` (last reference unbinds it). */
const removeDocumentType = (type: string): void => {
  const pageHub = hub;
  if (!pageHub) return;
  const count = (pageHub.docCounts.get(type) ?? 0) - 1;
  if (count > 0) {
    pageHub.docCounts.set(type, count);
    return;
  }
  pageHub.docCounts.delete(type);
  const handler = pageHub.docHandlers.get(type);
  if (handler) {
    // listener-exempt: pair of the addDocumentType binding, removed only when the last entry for the type goes.
    document.removeEventListener(type, handler);
    pageHub.docHandlers.delete(type);
  }
};

const ensureObserver = (pageHub: PageHub): void => {
  if (pageHub.observer) return;
  pageHub.observer = new MutationObserver(mutations => {
    for (const mutation of mutations) {
      for (const removed of mutation.removedNodes) {
        if (!(removed instanceof HTMLElement)) continue;
        for (const el of [...pageHub.tracked.keys()]) {
          if (document.body.contains(el)) continue;
          const tracked = pageHub.tracked.get(el) ?? [];
          pageHub.tracked.delete(el);
          for (const entry of tracked) {
            entry.host.unregisterRegistration(entry.registration);
          }
        }
      }
    }
  });
  pageHub.observer.observe(document.body, { childList: true, subtree: true });
};

/** Track an element so its removal from the DOM unregisters the host's
 *  registration. The registration, not the component name, is the unit: two
 *  instances of one control own separate tracked entries. */
const trackElement = (host: HubHost, el: HTMLElement, registration: number): void => {
  const pageHub = ensureHub();
  const list = pageHub.tracked.get(el) ?? [];
  if (!list.some(t => t.host === host && t.registration === registration)) {
    list.push({ host, registration });
  }
  pageHub.tracked.set(el, list);
  ensureObserver(pageHub);
};

export {
  acquirePageHub,
  addDocumentType,
  nextActivationSequence,
  releasePageHub,
  removeDocumentType,
  trackElement,
};
export type { HubCandidate };
