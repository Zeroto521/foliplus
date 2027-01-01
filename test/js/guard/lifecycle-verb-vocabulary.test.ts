// test/js/guard/lifecycle-verb-vocabulary - the five lifecycle verbs are the only vocabulary, and their exact production name set is pinned.
//
// The lifecycle rule splits lifecycle words: remove (DOM/attributes/listeners), delete
// (user data), destroy (control/object lifecycle end), dispose (resources,
// rows, handles) and retire (presence/registry exit). This guard pins the exact
// production name set for each verb, so a new lifecycle name is a reviewed
// change, and it pins the legacy synonyms so a sixth verb cannot appear
// unnoticed. A name alone cannot prove intent: OWNER_REVIEW records the names
// whose lifecycle meaning is not yet decided, instead of pretending they are convicted.
//
// `invalidate`/`revalidate` are NOT lifecycle verbs —
// they are the cache-invalidation verb family (invalidate = mark/drop a cache
// entry so the old value is stale) and are intentionally kept out of the five.
// The test below pins that they never enter the lifecycle contract.
import { productionSources } from "./kit/sourceScan.js";
import { codeOnly } from "./kit/vocabularyScan.js";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();

/** The five verbs and their exact production names. A new name or a vanished
 *  one is RED; the reason is the lifecycle contract for that verb. */
const VERB_CONTRACT = {
  remove: {
    reason: "DOM, attribute or listener unbind only",
    names: [
      "removeAttribute",
      "removeCanvas",
      "removeChild",
      "removeContentChangeListener",
      "removeControl",
      "removeCropBox",
      "removeDocumentType",
      "removeDom",
      "removeDuplicateNode",
      "removeEntry",
      "removeEscapeListener",
      "removeEventListener",
      "removeExportListener",
      "removeExportOverlay",
      "removeInlineEditInput",
      "removeInteractiveTarget",
      "removeItem",
      "removeItemLeaves",
      "removeLayer",
      "removeLayerChangeListener",
      "removeLayerDeletedListener",
      "removeLayers",
      "removeMarker",
      "removeMarkerIcons",
      "removeMarkerLayers",
      "removeOwnedLayers",
      "removePanel",
      "removePlan",
      "removePressListener",
      "removePreview",
      "removeProperty",
      "removeViewChangeListener",
    ],
  },
  delete: {
    reason: "user-deleted data or branch only",
    names: [
      "deleteApplied",
      "deleteBranch",
      "deleteChildOwnership",
      "deleteElement",
      "deleteRecord",
      "deleteByLayer",
      "deleteByStamp",
      "deleteConfig",
      "deleteConfirmKey",
      "deleteEntry",
      "deleteFeatures",
      "deleteFn",
      "deleteFolder",
      "deleteLayer",
      "deleteMeasurement",
      "deleteMode",
      "deleteModeFor",
      "deleteNode",
      "deleteOrderSlot",
      "deletePersistedLayerState",
      "deleteProperty",
      "deleteRecordState",
      "deleteRow",
      "deleteSource",
      "deleteSourceCondition",
      "deleteStaleFilter",
    ],
  },
  destroy: {
    reason: "control or object lifecycle end only",
    names: [
      "destroyControl",
      "destroyLayer",
      "destroyManager",
      "destroyOwnPane",
      "destroyPane",
      "destroyParkedBubble",
    ],
  },
  dispose: {
    reason: "resource, row or handle release only",
    names: [
      "disposeAdapter",
      "disposeAllHandles",
      "disposeAllStyleDimApplies",
      "disposeBorderRow",
      "disposeDomain",
      "disposeEventProducer",
      "disposeFillRow",
      "disposeFilterFrame",
      "disposeHistory",
      "disposeHost",
      "disposeHosts",
      "disposeHostsOf",
      "disposeOwnerPaths",
      "disposePersistence",
      "disposePseudo",
      "disposeRailAdapter",
      "disposeSavedBounds",
      "disposeStyleApplies",
      "disposeStyleApplyOwner",
      "disposeStyleDimApplies",
    ],
  },
  retire: {
    reason: "presence or registry exit only",
    names: [
      "retireAll",
      "retireEntry",
      "retireHostEntry",
      "retireNativeSession",
      "retireOwner",
      "retirePane",
      "retireRequest",
      "retireRequests",
      "retireRow",
    ],
  },
} as const;

type Verb = keyof typeof VERB_CONTRACT;

const VERBS = Object.keys(VERB_CONTRACT) as Verb[];

/** Synonyms that predate the five-verb contract. Exact sets: a new teardownX /
 *  cleanupX / unmountX / releaseX is a sixth verb and RED. */
const LEGACY_SYNONYMS = {
  teardown: ["teardownFold", "teardownStepName"],
  cleanup: ["cleanupPin"],
  unmount: ["unmountMapApi"],
  release: [
    "releaseClaim",
    "releaseGestures",
    "releaseId",
    "releasePageHub",
    "releasePointerCapture",
    "releasePortalRoot",
    "releaseTarget",
  ],
} as const;

type Synonym = keyof typeof LEGACY_SYNONYMS;

const SYNONYMS = Object.keys(LEGACY_SYNONYMS) as Synonym[];

/** Names the verb cannot convict: each stays pending until decided. The guard only
 *  keeps them listed and their reason non-empty; it never renames them. */
const OWNER_REVIEW: Readonly<Record<string, string>> = {
  destroyLayer:
    "object teardown for a Leaflet layer; must never mean the user deleted data - owner confirms",
  destroyPane:
    "destroys a pane object; destroyOwnPane only destroys the pane this layer owns - owner confirms the split",
  destroyOwnPane:
    "own-pane teardown; a shared pane belongs to its owner - owner confirms",
  destroyControl:
    "control lifecycle end (listeners, DOM, state); removeControl is Leaflet DOM removal - owner confirms no overlap",
  removeControl:
    "Leaflet map.removeControl: DOM/control detach, not destroy - owner confirms it is not used as a lifecycle end",
};

/** The exact owner-review set: deleting one entry is RED, not silent. */
const OWNER_REVIEW_NAMES = [
  "destroyControl",
  "destroyLayer",
  "destroyOwnPane",
  "destroyPane",
  "removeControl",
] as const;

interface Scanned {
  readonly verbs: ReadonlyMap<Verb, ReadonlySet<string>>;
  readonly synonyms: ReadonlyMap<Synonym, ReadonlySet<string>>;
}

const scanLifecycle = (sources: ReadonlyMap<string, string>): Scanned => {
  const verbs = new Map<Verb, Set<string>>(
    VERBS.map(verb => [verb, new Set<string>()]),
  );
  const synonyms = new Map<Synonym, Set<string>>(
    SYNONYMS.map(prefix => [prefix, new Set<string>()]),
  );
  for (const src of sources.values()) {
    const code = codeOnly(src);
    for (const verb of VERBS) {
      for (const match of code.matchAll(
        new RegExp(`\\b${verb}([A-Z][A-Za-z0-9]*)`, "g"),
      )) {
        verbs.get(verb)!.add(`${verb}${match[1]}`);
      }
    }
    for (const prefix of SYNONYMS) {
      for (const match of code.matchAll(
        new RegExp(`\\b${prefix}([A-Z][A-Za-z0-9]*)`, "g"),
      )) {
        synonyms.get(prefix)!.add(`${prefix}${match[1]}`);
      }
    }
  }
  return { verbs, synonyms };
};

/** Exact per-verb inventory: a missing name is stale, a new one is unreviewed. */
const verbProblems = (scanned: Scanned): string[] => {
  const problems: string[] = [];
  for (const verb of VERBS) {
    const actual = [...(scanned.verbs.get(verb) ?? [])].sort();
    const expected: string[] = [...VERB_CONTRACT[verb].names].sort();
    const missing = expected.filter(name => !actual.includes(name));
    const added = actual.filter(name => !expected.includes(name));
    if (missing.length > 0) problems.push(`${verb}: missing ${missing.join(", ")}`);
    if (added.length > 0) {
      problems.push(
        `${verb}: new ${added.join(", ")} - classify it under the five verbs`,
      );
    }
  }
  return problems;
};

/** No new synonym: the legacy sets are exact, so a sixth verb is visible. */
const synonymProblems = (scanned: Scanned): string[] => {
  const problems: string[] = [];
  for (const prefix of SYNONYMS) {
    const actual = [...(scanned.synonyms.get(prefix) ?? [])].sort();
    const expected: string[] = [...LEGACY_SYNONYMS[prefix]].sort();
    const missing = expected.filter(name => !actual.includes(name));
    const added = actual.filter(name => !expected.includes(name));
    if (missing.length > 0) problems.push(`${prefix}: missing ${missing.join(", ")}`);
    if (added.length > 0) {
      problems.push(`${prefix}: new ${added.join(", ")} - use a five-verb name`);
    }
  }
  return problems;
};

/** One bucket per name, and every owner-review name still exists. */
/** One bucket per name, and every owner-review name still exists. The review
 *  map is a parameter so a missing name and a short reason are injected RED. */
const structureProblems = (
  scanned: Scanned,
  ownerReview: Readonly<Record<string, string>> = OWNER_REVIEW,
): string[] => {
  const problems: string[] = [];
  const seen = new Map<string, Verb>();
  for (const verb of VERBS) {
    for (const name of scanned.verbs.get(verb) ?? []) {
      const first = seen.get(name);
      if (first && first !== verb) problems.push(`${name}: in ${first} and ${verb}`);
      seen.set(name, verb);
    }
  }
  for (const [name, reason] of Object.entries(ownerReview)) {
    if (!seen.has(name)) problems.push(`${name}: owner-review name is gone`);
    if (reason.trim().length < 20) {
      problems.push(`${name}: owner-review reason is too short`);
    }
  }
  return problems;
};

/** The public LayerApi method first-verb whitelist.
 *
 *  This is the EXACT set of first camelCase words across the LayerApi
 *  interface's function members, derived from the current surface. A new
 *  public method whose first word is outside this set is RED, so adding a
 *  verb (or renaming one) is a reviewed change. Data properties
 *  (`capabilities` / `layerIds` / `isLayerControlMounted`) are not methods
 *  and are not scanned. `view()` is a verb like the rest, not a `get`
 *  misspelling. */
const LAYER_API_METHOD_VERBS = [
  "can",
  "clear",
  "create",
  "delete",
  "dispatch",
  "forEach",
  "get",
  "mark",
  "move",
  "notify",
  "register",
  "set",
  "unregister",
  "view",
] as const;

const LAYER_API_FILE = "foliplus/js/core/layer/query/type.ts";

/** The first lowercase run of a method name, for a readable problem message. */
const firstToken = (name: string): string => name.match(/^[a-z]+/)?.[0] ?? name;

/** Whether `name` starts with `verb` at a camelCase word boundary. `forEach`
 *  is one word, so `forEachFeature` matches `forEach`, not `for`. */
const startsWithVerb = (name: string, verb: string): boolean =>
  name === verb ||
  (name.startsWith(verb) &&
    name.length > verb.length &&
    /[A-Z]/.test(name[verb.length] ?? ""));

/** The method names of a LayerApi interface text (function members only: a
 *  `readonly` line is a data property, and a 4-space-indented line is a
 *  method parameter, not a member). */
const layerApiMethodNames = (interfaceText: string): string[] => {
  const names: string[] = [];
  for (const raw of interfaceText.split("\n")) {
    if (raw.startsWith("  readonly ")) continue;
    const m = raw.match(/^ {2}([a-zA-Z][a-zA-Z0-9]*)\s*[:(]/);
    if (m) names.push(m[1]);
  }
  return names;
};

/** The LayerApi interface block from a comment-stripped source. */
const layerApiBlock = (code: string): string => {
  const marker = "interface LayerApi {";
  const start = code.indexOf(marker);
  if (start < 0) throw new Error(`${LAYER_API_FILE}: LayerApi interface not found`);
  let depth = 0;
  for (let i = start; i < code.length; i++) {
    if (code[i] === "{") depth += 1;
    else if (code[i] === "}") {
      depth -= 1;
      if (depth === 0) return code.slice(start, i + 1);
    }
  }
  throw new Error(`${LAYER_API_FILE}: LayerApi interface not closed`);
};

/** Methods whose first word is not a whitelisted LayerApi verb. */
const layerApiMethodProblems = (interfaceText: string): string[] => {
  const problems: string[] = [];
  for (const name of layerApiMethodNames(interfaceText)) {
    const verb = LAYER_API_METHOD_VERBS.find(v => startsWithVerb(name, v));
    if (!verb) {
      problems.push(
        `${name}: first word '${firstToken(name)}' is not a whitelisted LayerApi verb`,
      );
    }
  }
  return problems;
};

describe("lifecycle verb vocabulary", () => {
  const sources = productionSources(ROOT);
  const scanned = scanLifecycle(sources);
  const total = VERBS.reduce(
    (sum, verb) => sum + (scanned.verbs.get(verb)?.size ?? 0),
    0,
  );

  it("scans the real production tree", () => {
    expect(sources.size).toBeGreaterThan(300);
    expect(total).toBeGreaterThan(40);
    for (const verb of VERBS) {
      expect(scanned.verbs.get(verb)!.size).toBeGreaterThan(0);
      // Each verb carries the lifecycle contract, not an empty placeholder.
      expect(VERB_CONTRACT[verb].reason.length).toBeGreaterThan(20);
    }
  });

  it("keeps the exact five-verb inventory", () => {
    expect(verbProblems(scanned)).toEqual([]);
  });

  it("keeps invalidate/revalidate out of the lifecycle contract (cache-invalidation verbs)", () => {
    // Contract: invalidate/revalidate are the cache-invalidation family and
    // never become a lifecycle verb. Pinning the absence here is what stops a
    // future editor from adding them as a sixth/seventh lifecycle verb, and the
    // presence check is what keeps the contract honest (the family is real).
    expect(VERBS).not.toContain("invalidate");
    expect(VERBS).not.toContain("revalidate");
    const allSources = [...sources.values()].join("\n");
    expect(/invalidate[A-Z]/.test(allSources)).toBe(true);
    expect(/revalidate[A-Z]/.test(allSources)).toBe(true);
  });

  it("keeps the legacy synonym sets from growing", () => {
    expect(synonymProblems(scanned)).toEqual([]);
  });

  it("keeps one bucket per name and every owner-review entry", () => {
    expect(structureProblems(scanned)).toEqual([]);
  });

  it("pins the owner-review set exactly", () => {
    expect(Object.keys(OWNER_REVIEW).sort()).toEqual([...OWNER_REVIEW_NAMES].sort());
  });

  it("RED: a vanished owner-review name or a short reason is reported", () => {
    expect(
      structureProblems(scanned, {
        ghostLifecycle: "a reason long enough to pass the length gate",
      }),
    ).toContain("ghostLifecycle: owner-review name is gone");
    expect(structureProblems(scanned, { destroyLayer: "short" })).toContain(
      "destroyLayer: owner-review reason is too short",
    );
  });

  it("has teeth: a new verb name, a new synonym and a vanished name are RED", () => {
    const injected = new Map(sources);
    injected.set(
      "foliplus/js/control/LayerControl/ui/fake.ts",
      "const widget = destroyWidget();",
    );
    expect(verbProblems(scanLifecycle(injected))).toContain(
      "destroy: new destroyWidget - classify it under the five verbs",
    );

    const renamed = new Map(sources);
    renamed.set(
      "foliplus/js/control/LayerControl/ui/fake.ts",
      "const widget = teardownWidget();",
    );
    expect(synonymProblems(scanLifecycle(renamed))).toContain(
      "teardown: new teardownWidget - use a five-verb name",
    );

    const stale = scanLifecycle(sources);
    const staleVerbs = new Map(
      [...stale.verbs].map(([verb, names]) => [
        verb,
        new Set([...names].filter(name => name !== "retireRow")),
      ]),
    );
    expect(verbProblems({ verbs: staleVerbs, synonyms: stale.synonyms })).toContain(
      "retire: missing retireRow",
    );
    const staleSynonyms = new Map(
      [...stale.synonyms].map(([prefix, names]) => [
        prefix,
        new Set([...names].filter(name => name !== "cleanupPin")),
      ]),
    );
    expect(synonymProblems({ verbs: stale.verbs, synonyms: staleSynonyms })).toContain(
      "cleanup: missing cleanupPin",
    );
  });

  it("pins the public LayerApi method first-verb whitelist exactly", () => {
    const src = sources.get(LAYER_API_FILE);
    expect(src).toBeTruthy();
    const block = layerApiBlock(codeOnly(src!));
    const names = layerApiMethodNames(block);
    // The scan sees the real surface, not an empty walk.
    expect(names.length).toBeGreaterThan(20);
    for (const known of [
      "getStyle",
      "dispatch",
      "view",
      "forEachFeature",
      "notifyDataChanged",
    ]) {
      expect(names).toContain(known);
    }
    expect(layerApiMethodProblems(block)).toEqual([]);
    // Exact: every real first verb is whitelisted, and every whitelist entry
    // is a real verb (no stale entry, no unguarded verb).
    const verbs = new Set(
      names.map(name => LAYER_API_METHOD_VERBS.find(v => startsWithVerb(name, v))!),
    );
    expect([...verbs].sort()).toEqual([...LAYER_API_METHOD_VERBS].sort());
  });

  it("RED: a public LayerApi method whose first word is not whitelisted", () => {
    expect(
      layerApiMethodProblems(`interface LayerApi {
  dropLayerX: (layerId: string) => boolean;
}`),
    ).toContain("dropLayerX: first word 'drop' is not a whitelisted LayerApi verb");
    // A whitelisted verb still passes.
    expect(
      layerApiMethodProblems(`interface LayerApi {
  getLayerX(): boolean;
}`),
    ).toEqual([]);
  });
});
