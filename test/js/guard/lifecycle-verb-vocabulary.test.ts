// test/js/guard/lifecycle-verb-vocabulary - the five lifecycle verbs are the only vocabulary, and their exact production name set is pinned.
//
// The lifecycle rule splits lifecycle words: remove (DOM/attributes/listeners), delete
// (user data), destroy (control/object lifecycle end), dispose (resources,
// rows, handles) and retire (presence/registry exit). This guard pins the exact
// production name set for each verb, so a new lifecycle name is a reviewed
// change, and it pins the legacy synonyms so a sixth verb cannot appear
// unnoticed. A name alone cannot prove intent: OWNER_REVIEW records the names
// that still need an owner ruling instead of pretending they are convicted.
import { walkFiles } from "./shared/source-scan.js";
import { codeOnly } from "./shared/vocabulary-scan.js";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const JS_ROOT = resolve(ROOT, "foliplus", "js");

/** The five verbs and their exact production names. A new name or a vanished
 *  one is RED; the reason is the lifecycle contract for that verb. */
const VERB_CONTRACT = {
  remove: {
    reason: "DOM, attribute or listener unbind only",
    names: [
      "removeAttribute",
      "removeChild",
      "removeContentChangeListener",
      "removeControl",
      "removeCropBox",
      "removeDocumentType",
      "removeDom",
      "removeDuplicateNode",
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
      "removePanel",
      "removePressListener",
      "removePreview",
      "removeProperty",
      "removeRecord",
      "removeViewChangeListener",
    ],
  },
  delete: {
    reason: "user-deleted data or branch only",
    names: [
      "deleteBranch",
      "deleteByLayer",
      "deleteByStamp",
      "deleteConfirmKey",
      "deleteEntry",
      "deleteFeatures",
      "deleteFn",
      "deleteFolder",
      "deleteLayer",
      "deleteMeasurement",
      "deleteMode",
      "deleteModeFor",
      "deleteProperty",
    ],
  },
  destroy: {
    reason: "control or object lifecycle end only",
    names: [
      "destroyCanvas",
      "destroyControl",
      "destroyLayer",
      "destroyManager",
      "destroyOwnPane",
      "destroyPane",
    ],
  },
  dispose: {
    reason: "resource, row or handle release only",
    names: [
      "disposeAllHandles",
      "disposeBorderRow",
      "disposeDomain",
      "disposeEventProducer",
      "disposeFillRow",
      "disposeFilterFrame",
      "disposeHistory",
      "disposeHosts",
      "disposeHostsOf",
      "disposeOwnerPaths",
      "disposePersistence",
      "disposeRailAdapter",
      "disposeSavedBounds",
    ],
  },
  retire: {
    reason: "presence or registry exit only",
    names: ["retireAll", "retireEntry", "retireHostEntry", "retireOwner", "retireRow"],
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
    "releaseAdapter",
    "releaseClaim",
    "releaseGestures",
    "releaseId",
    "releaseMarkerLayers",
    "releaseNativeSession",
    "releaseOwnedLayers",
    "releasePageHub",
    "releasePane",
    "releasePointerCapture",
    "releasePortalRoot",
    "releasePseudo",
    "releaseStyleApplies",
    "releaseStyleApplyOwner",
    "releaseTarget",
  ],
} as const;

type Synonym = keyof typeof LEGACY_SYNONYMS;

const SYNONYMS = Object.keys(LEGACY_SYNONYMS) as Synonym[];

/** Names the verb cannot convict: each needs an owner ruling. The guard only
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

const productionSources = (): Map<string, string> => {
  const out = new Map<string, string>();
  for (const file of walkFiles(JS_ROOT, { extensions: [".ts"] })) {
    out.set(relative(ROOT, file).replace(/\\/g, "/"), readFileSync(file, "utf8"));
  }
  return out;
};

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

describe("lifecycle verb vocabulary", () => {
  const sources = productionSources();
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
});
