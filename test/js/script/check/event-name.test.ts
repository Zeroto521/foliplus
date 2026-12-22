// Guard test for `script/check/event-name.mjs` — the semantic event-name
// convention. The script's pure checker `findEventNameDrift` pins the
// `<domain>:<action>` shape over `EVENTS` entries and keeps the layer domain
// on the `foliplus:layer:` prefix. These cases drive the checker directly
// against synthetic entry lists (the real dictionary is covered by the
// script's own CLI run in CI), so each red case injects one hypothetical name
// without mutating the production constant.
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { EVENTS } from "#core/event/index.js";
import { LAYER_API_CAPABILITIES } from "#core/layer/index.js";
import {
  EVENTS_ENTRIES_FLOOR,
  EVENT_REFERENCES_FLOOR,
  NO_EMITTER_DECLARATIONS,
  SCANNED_FILES_FLOOR,
  collectEventReferences,
  findEventCatalogDrift,
  findEventNameDrift,
  findScanFloorViolations,
  findUndeclaredEvents,
  main,
  parseEventCatalog,
  parseEventPolicies,
  parseEvents,
  productionSources,
  runCli,
  sourceOfPolicies,
} from "#script/check/event-name.mjs";

const CONST_PATH = path.join(
  process.cwd(),
  "foliplus",
  "js",
  "core",
  "event",
  "const.ts",
);
const EVENT_BUS_PATH = path.join(
  process.cwd(),
  "doc",
  "source",
  "guide",
  "event-bus.md",
);
const PUBLIC_PATH = path.join(
  process.cwd(),
  "foliplus",
  "js",
  "core",
  "layer",
  "query",
  "public.ts",
);

/** The real parsed EVENTS entries (the script's CLI parses the same file). */
const realEntries = () => parseEvents(readFileSync(CONST_PATH, "utf8"));

/** The set of domains the real dictionary publishes — the known-domain set the
 *  CLI derives and the shape check uses to flag a name in an unknown domain. */
const knownDomains = () =>
  new Set(
    realEntries()
      .map(e => e.value.split(":")[1])
      .filter(Boolean),
  );

/** The real catalog rows parsed out of the event-bus guide. */
const realCatalog = () => parseEventCatalog(readFileSync(EVENT_BUS_PATH, "utf8"));

/** The real EVENT_POLICY map, keyed by event value. */
const realPolicies = () => parseEventPolicies(readFileSync(CONST_PATH, "utf8"));

/** Build a synthetic entry list: the real dictionary with one entry's value
 *  replaced (key preserved). `line` is retained from the real entry. */
const withValue = (key: string, value: string) =>
  realEntries().map(e => (e.key === key ? { ...e, value } : e));

/** Build a synthetic entry list with one extra hypothetical entry. */
const withExtra = (key: string, value: string) => [
  ...realEntries(),
  { key, value, line: 0 },
];

describe("event-name guard", () => {
  it("registers the versioned LAYER_VIEW_CHANGED event by name", () => {
    expect(EVENTS.LAYER_VIEW_CHANGED).toBe("foliplus:layer:view-changed");
    expect(realEntries().some(e => e.key === "LAYER_VIEW_CHANGED")).toBe(true);
    expect(realEntries().some(e => e.value === EVENTS.LAYER_VIEW_CHANGED)).toBe(true);
    expect(
      findEventNameDrift(
        realEntries().filter(e => e.key === "LAYER_VIEW_CHANGED"),
        knownDomains(),
      ),
    ).toEqual([]);
  });

  it("keeps every panel projection channel out of the event table", () => {
    expect(
      realEntries()
        .map(e => e.key)
        .filter(key =>
          [
            "LAYER_ITEM_ADDED",
            "LAYER_ITEM_UPDATED",
            "LAYER_ITEM_REFRESHED",
            "LAYER_ITEM_REMOVED",
            "LAYER_ROLE_COUNT_CHANGED",
            "LAYER_LIST_REBUILD",
            "LAYER_CAPABILITY_CHANGED",
            "LAYER_NO_BASEMAP_CHANGED",
          ].includes(key),
        ),
    ).toEqual([]);
  });

  it("passes on the real EVENTS dictionary", () => {
    // Non-empty first: a guard over an empty dictionary would pass vacuously.
    expect(realEntries().length).toBeGreaterThan(0);
    expect(findEventNameDrift(realEntries(), knownDomains())).toEqual([]);
  });

  it("flags a name with an unknown domain (foliplus:unknown:foo)", () => {
    // `unknown` parses as a legal kebab-case domain (shape passes) but is not
    // in the set the real dictionary publishes. A subscriber listening for the
    // panel's events would never see it — the known-domain check reports it as
    // a routing break.
    const violations = findEventNameDrift(
      withExtra("HYPOTHETICAL", "foliplus:unknown:foo"),
      knownDomains(),
    );
    expect(violations).toHaveLength(1);
    expect(violations[0].key).toBe("HYPOTHETICAL");
    expect(violations[0].reason).toMatch(/domain "unknown" is not a published domain/);
  });

  it("flags a layer event missing its action segment (foliplus:layer:)", () => {
    // The likely hand-edit slip: a new layer event is added with the domain
    // and colon but the action never typed. The shape regex rejects the empty
    // third segment.
    const violations = findEventNameDrift(
      withExtra("LAYER_NEW_THING", "foliplus:layer:"),
      knownDomains(),
    );
    expect(violations).toHaveLength(1);
    expect(violations[0].key).toBe("LAYER_NEW_THING");
    expect(violations[0].reason).toMatch(/is not `foliplus:<domain>:<action>`/);
  });

  it("accepts the real layer event (foliplus:layer:shown-changed)", () => {
    expect(EVENTS.LAYER_SHOWN_CHANGED).toBe("foliplus:layer:shown-changed");
    expect(
      findEventNameDrift(
        [{ key: "LAYER_SHOWN_CHANGED", value: EVENTS.LAYER_SHOWN_CHANGED }],
        knownDomains(),
      ),
    ).toEqual([]);
  });

  it("flags an empty layer domain (no foliplus:layer: event at all)", () => {
    // If the dictionary ever lost every layer event, the panel's whole
    // channel would be gone. Shape-only (no known-domain set) so the missing
    // layer domain is what is reported, not every unknown domain.
    const violations = findEventNameDrift(
      [
        { key: "MODE_CHANGE", value: "foliplus:mode:change" },
        { key: "EXPORT_STARTED", value: "foliplus:export:started" },
      ],
      undefined,
    );
    expect(violations).toHaveLength(1);
    expect(violations[0].key).toBe("(dictionary)");
    expect(violations[0].reason).toMatch(/no `foliplus:layer:` event/);
  });

  it("flags a LAYER_ key carrying a non-layer value (LAYER_SHOWN_CHANGED -> foliplus:mode:change)", () => {
    // A hand-edit swaps the domain on a layer event: the shape is fine and
    // "mode" is a published domain, so the shape + known-domain checks pass.
    // The key to domain association is what catches it — a LAYER_ key must carry
    // the foliplus:layer: value prefix.
    const violations = findEventNameDrift(
      withValue("LAYER_SHOWN_CHANGED", "foliplus:mode:change"),
      knownDomains(),
    );
    expect(
      violations.some(
        v => v.key === "LAYER_SHOWN_CHANGED" && /LAYER_ key/.test(v.reason),
      ),
    ).toBe(true);
  });

  it("flags a LAYER_ key with a typo domain (LAYER_SHOWN_CHANGED -> foliplus:laryer:change)", () => {
    // A typo in the domain segment: "laryer" is a valid kebab-case segment so
    // the shape passes, but the known-domain check flags it as unpublished and
    // the key to domain association flags the LAYER_ key carrying a non-layer
    // value — at least one violation names LAYER_SHOWN_CHANGED.
    const violations = findEventNameDrift(
      withValue("LAYER_SHOWN_CHANGED", "foliplus:laryer:change"),
      knownDomains(),
    );
    expect(violations.length).toBeGreaterThanOrEqual(1);
    expect(violations.some(v => v.key === "LAYER_SHOWN_CHANGED")).toBe(true);
  });

  it("flags a non-LAYER_ key carrying a layer value (MODE_CHANGE -> foliplus:layer:shown-changed)", () => {
    // The reverse direction: a mode event accidentally typed with the layer
    // prefix. The key to domain association catches it — a non-LAYER_ key must
    // not carry the foliplus:layer: value prefix.
    const violations = findEventNameDrift(
      withValue("MODE_CHANGE", "foliplus:layer:shown-changed"),
      knownDomains(),
    );
    expect(
      violations.some(v => v.key === "MODE_CHANGE" && /non-LAYER_ key/.test(v.reason)),
    ).toBe(true);
  });

  it("parseEvents returns empty when the source has no EVENTS literal", () => {
    // A const.ts that lost its dictionary entirely: the parser returns no
    // entries rather than throwing, so the CLI reports an empty (not a
    // malformed) dictionary.
    expect(parseEvents("// no dictionary here\n")).toEqual([]);
  });
});

describe("event catalog guard", () => {
  it("keeps the documented catalog in sync with EVENTS", () => {
    expect(findEventCatalogDrift(realEntries(), realCatalog(), realPolicies())).toEqual(
      [],
    );
  });

  it("turns RED on a documented event EVENTS does not publish", () => {
    const catalog = [
      ...realCatalog(),
      { value: "foliplus:layer:ghost-event", policy: "terminal", line: 0 },
    ];
    const violations = findEventCatalogDrift(realEntries(), catalog, realPolicies());
    expect(violations.map(v => v.value)).toContain("foliplus:layer:ghost-event");
    expect(
      violations.find(v => v.value === "foliplus:layer:ghost-event")?.reason,
    ).toMatch(/not in EVENTS/);
  });

  it("turns RED when a policy entry is hidden by formatting", () => {
    const source = readFileSync(CONST_PATH, "utf8");
    const mutated = source.replace(
      "[EVENTS.MODE_CHANGE]: { kind: EVENT_POLICY_KIND.NOTIFICATION }",
      "[EVENTS.MODE_CHANGE]: { kind: NOTIFICATION }",
    );
    expect(mutated).not.toBe(source);
    expect(realPolicies().size).toBeGreaterThan(0);
    const policies = parseEventPolicies(mutated);
    expect(policies.size).toBe(realPolicies().size - 1);
    const violations = findEventCatalogDrift(
      realEntries(),
      realCatalog(),
      policies,
      realPolicies().size,
    );
    expect(violations.some(v => /EVENT_POLICY entries/.test(v.reason))).toBe(true);
  });

  it("ignores a policy whose EVENTS key is not in the dictionary", () => {
    const source = readFileSync(CONST_PATH, "utf8");
    const mutated = source.replace("[EVENTS.MODE_CHANGE]", "[EVENTS.GHOST_EVENT]");
    expect(mutated).not.toBe(source);
    expect(parseEventPolicies(mutated).size).toBe(realPolicies().size - 1);
  });

  it("reads the policy block with and without satisfies", () => {
    expect(sourceOfPolicies("const OTHER = 1;")).toBe("");
    expect(
      sourceOfPolicies("const EVENT_POLICY = {\n  [EVENTS.MODE_CHANGE]: probe,\n};"),
    ).toContain("[EVENTS.MODE_CHANGE]");
    expect(
      sourceOfPolicies(
        "const EVENT_POLICY = { [EVENTS.MODE_CHANGE]: probe } satisfies Partial<Record<string, unknown>>;",
      ),
    ).toContain("[EVENTS.MODE_CHANGE]");
    expect(
      sourceOfPolicies("const EVENT_POLICY = { [EVENTS.MODE_CHANGE]: probe }"),
    ).toBe("");
  });

  it("turns RED when no EVENT_POLICY keys parse", () => {
    const violations = findEventCatalogDrift(
      realEntries(),
      realCatalog(),
      new Map(),
      0,
    );
    expect(
      violations.some(
        v => v.value === "(policies)" && /no EVENT_POLICY keys/.test(v.reason),
      ),
    ).toBe(true);
  });

  it("turns RED on a duplicated catalog row", () => {
    const catalog = [...realCatalog(), realCatalog()[0]];
    const violations = findEventCatalogDrift(realEntries(), catalog, realPolicies());
    expect(violations.some(v => /more than once/.test(v.reason))).toBe(true);
  });

  it("turns RED on an EVENTS entry missing from the catalog", () => {
    const catalog = realCatalog().filter(
      row => row.value !== EVENTS.LAYER_SHOWN_CHANGED,
    );
    const violations = findEventCatalogDrift(realEntries(), catalog, realPolicies());
    expect(
      violations.some(
        v => v.key === "LAYER_SHOWN_CHANGED" && /is not documented/.test(v.reason),
      ),
    ).toBe(true);
  });

  it("turns RED on a renamed event the catalog still spells", () => {
    const renamed = "foliplus:layer:view-changed-old";
    const catalog = realCatalog().map(row =>
      row.value === EVENTS.LAYER_VIEW_CHANGED ? { ...row, value: renamed } : row,
    );
    const violations = findEventCatalogDrift(realEntries(), catalog, realPolicies());
    expect(violations.map(v => v.value)).toContain(renamed);
    expect(violations.map(v => v.value)).toContain(EVENTS.LAYER_VIEW_CHANGED);
    expect(violations.some(v => v.file === "doc")).toBe(true);
    expect(violations.some(v => v.file === "const")).toBe(true);
  });

  it("turns RED on a documented policy that disagrees with EVENT_POLICY", () => {
    const catalog = realCatalog().map(row =>
      row.value === EVENTS.LAYER_SHOWN_CHANGED
        ? { ...row, policy: "notification" }
        : row,
    );
    const violations = findEventCatalogDrift(realEntries(), catalog, realPolicies());
    expect(
      violations.some(
        v => v.value === EVENTS.LAYER_SHOWN_CHANGED && /policy/.test(v.reason),
      ),
    ).toBe(true);
  });

  it("turns RED on a catalog row without a policy cell", () => {
    const catalog = realCatalog().map(row =>
      row.value === EVENTS.MODE_CHANGE ? { ...row, policy: "" } : row,
    );
    const violations = findEventCatalogDrift(realEntries(), catalog, realPolicies());
    expect(
      violations.some(
        v => v.value === EVENTS.MODE_CHANGE && /no policy/.test(v.reason),
      ),
    ).toBe(true);
  });

  it("turns RED on an empty catalog instead of passing vacuously", () => {
    const violations = findEventCatalogDrift(
      realEntries(),
      parseEventCatalog(""),
      realPolicies(),
    );
    expect(violations.some(v => v.value === "(catalog)")).toBe(true);
  });
});

describe("event-name CLI", () => {
  it("main returns 0 and logs the all-clear on the real dictionary", () => {
    const log: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((...args) => {
      log.push(args.join(" "));
    });
    try {
      expect(main(process.cwd())).toBe(0);
      expect(log.some(l => l.includes("every EVENTS value follows"))).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it("main returns 1 and prints file:line on a malformed dictionary", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "event-name-"));
    const constDir = path.join(dir, "foliplus", "js", "core", "event");
    mkdirSync(constDir, { recursive: true });
    writeFileSync(
      path.join(constDir, "const.ts"),
      'const EVENTS = {\n  BAD: "not-an-event-name",\n} as const;\n',
    );
    const log: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((...args) => {
      log.push(args.join(" "));
    });
    try {
      expect(main(dir)).toBe(1);
      expect(log.some(l => l.includes("BAD") && l.includes(":"))).toBe(true);
    } finally {
      spy.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("runCli wires main to process.exitCode when this file is the entry", () => {
    // The entry is the script's filesystem path, as node passes it in
    // process.argv[1] -- a file:// URL would never match the guard.
    const original = process.exitCode;
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    process.exitCode = 0;
    try {
      runCli([], path.resolve("script/check/event-name.mjs"));
      expect(process.exitCode).toBe(0);
      expect(spy).toHaveBeenCalled();
    } finally {
      process.exitCode = original;
      spy.mockRestore();
    }
  });

  it("runCli is a no-op when imported by another entry (the import-time call)", () => {
    // The module calls runCli(process.argv.slice(2), process.argv[1]) at import
    // time. In this test process argv[1] belongs to the test runner, not to
    // this script, so the guard must not dispatch main.
    const original = process.exitCode;
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    process.exitCode = 7;
    try {
      runCli([], process.argv[1]);
      expect(process.exitCode).toBe(7);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      process.exitCode = original;
      spy.mockRestore();
    }
  });

  it("runCli is a no-op when the entry is not this script", () => {
    const original = process.exitCode;
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    process.exitCode = 7;
    try {
      runCli([], "some/other/file.mjs");
      expect(process.exitCode).toBe(7);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      process.exitCode = original;
      spy.mockRestore();
    }
  });
});

/**
 * The emitter declaration matrix: every EVENTS entry must be named as
 * `EVENTS.<KEY>` from production code (component-owned control/** included) or
 * declared in NO_EMITTER_DECLARATIONS with a reason. Each red case injects one
 * hypothetical entry/source so the detector is proven without touching the
 * production constant; the real dictionary is checked by the first case.
 */
describe("event emitter declaration matrix", () => {
  /** One synthetic production source map. */
  const sourcesOf = (text: string): Record<string, string> => ({
    "foliplus/js/Probe.ts": text,
  });
  /** One synthetic EVENTS entry (the value is irrelevant to coverage). */
  const entry = (key: string) => ({ key, value: "foliplus:probe:x", line: 0 });

  it("finds a code reference for every real EVENTS entry and clears the floors", () => {
    const sources = productionSources(process.cwd());
    const references = collectEventReferences(sources);
    const referenceCount = [...references.values()].reduce((sum, n) => sum + n, 0);
    // Non-vacuous: the real scan is bigger than every lower bound.
    expect(Object.keys(sources).length).toBeGreaterThanOrEqual(SCANNED_FILES_FLOOR);
    expect(referenceCount).toBeGreaterThanOrEqual(EVENT_REFERENCES_FLOOR);
    expect(realEntries().length).toBeGreaterThanOrEqual(EVENTS_ENTRIES_FLOOR);
    expect(findUndeclaredEvents(realEntries(), references)).toEqual([]);
    expect(
      findScanFloorViolations({
        fileCount: Object.keys(sources).length,
        referenceCount,
        entryCount: realEntries().length,
      }),
    ).toEqual([]);
  });

  it("turns RED on an event with no emitter and no declaration", () => {
    const violations = findUndeclaredEvents([entry("PROBE_DEAD")], new Map(), {});
    expect(violations).toHaveLength(1);
    expect(violations[0].reason).toMatch(
      /EVENTS\.PROBE_DEAD has no emitter and no NO_EMITTER declaration/,
    );
  });

  it("turns RED when the only mention is in a comment or a string", () => {
    const references = collectEventReferences(
      sourcesOf(
        [
          "// EVENTS.PROBE_DEAD",
          "/* EVENTS.PROBE_DEAD */",
          'const message = "EVENTS.PROBE_DEAD";',
          "const label = `EVENTS.PROBE_DEAD`;",
        ].join("\n"),
      ),
    );
    expect(references.has("PROBE_DEAD")).toBe(false);
    expect(findUndeclaredEvents([entry("PROBE_DEAD")], references)).not.toEqual([]);
  });

  it("keeps a template interpolation as a code reference", () => {
    // `${...}` is code, not template text: masking must not swallow it.
    const references = collectEventReferences(
      sourcesOf("const label = `event: ${EVENTS.PROBE_LIVE}`;"),
    );
    expect(references.get("PROBE_LIVE")).toBe(1);
    expect(findUndeclaredEvents([entry("PROBE_LIVE")], references)).toEqual([]);
  });

  it("turns GREEN on a real emitter reference", () => {
    const references = collectEventReferences(
      sourcesOf("publish(bus, EVENTS.PROBE_LIVE, { id });"),
    );
    expect(references.get("PROBE_LIVE")).toBe(1);
    expect(findUndeclaredEvents([entry("PROBE_LIVE")], references)).toEqual([]);
  });

  it("turns RED on a stale, unknown or reasonless NO_EMITTER declaration", () => {
    const references = collectEventReferences(
      sourcesOf("publish(bus, EVENTS.PROBE_LIVE);"),
    );
    expect(
      findUndeclaredEvents([entry("PROBE_LIVE")], references, {
        PROBE_LIVE: "believed dead",
      }).some(v => /stale NO_EMITTER declaration/.test(v.reason)),
    ).toBe(true);
    expect(
      findUndeclaredEvents([], new Map(), { PROBE_GHOST: "no such event" }).some(v =>
        /unknown EVENTS key/.test(v.reason),
      ),
    ).toBe(true);
    expect(
      findUndeclaredEvents([entry("PROBE_LIVE")], new Map(), {
        PROBE_LIVE: "  ",
      }).some(v => /empty reason/.test(v.reason)),
    ).toBe(true);
  });

  it("turns RED when the scan is below its floor", () => {
    expect(
      findScanFloorViolations({ fileCount: 0, referenceCount: 0, entryCount: 0 }).map(
        v => v.reason,
      ),
    ).toEqual([
      expect.stringMatching(/0 production files, below the floor/),
      expect.stringMatching(/0 EVENTS\.<KEY> references, below the floor/),
      expect.stringMatching(/0 EVENTS entries, below the floor/),
    ]);
  });

  it("keeps the one controlled declaration table exact and reasoned", () => {
    const keys = new Set(realEntries().map(e => e.key));
    for (const [key, reason] of Object.entries(NO_EMITTER_DECLARATIONS)) {
      expect(keys.has(key)).toBe(true);
      expect(reason.trim().length).toBeGreaterThan(0);
    }
  });
});

/**
 * The public event whitelist is a hand-picked subset of EVENTS: PUBLIC_LAYER_EVENTS
 * in core/layer/query/public.ts, exposed by reference as capabilities.events.
 * Nothing pinned it to the dictionary, so a copy, a typo or an internal channel
 * could join the public surface silently. These cases pin the surface itself.
 */
describe("public event whitelist", () => {
  /** The 7 public names, exactly - a new public event must update this list. */
  const PUBLIC = LAYER_API_CAPABILITIES.events;
  /** The 6 internal channels: they must never be advertised as public. */
  const INTERNAL = [
    EVENTS.LAYER_RETIRED,
    EVENTS.LAYER_DELETED,
    EVENTS.MODE_CHANGE,
    EVENTS.EXPORT_STARTED,
    EVENTS.EXPORT_FINISHED,
    EVENTS.CONTROL_OVERLAY_CLEAR,
  ] as const;

  /** Every way a whitelist entry can be wrong, over injected inputs so each
   *  case can prove the detector without touching the production constant. */
  const whitelistProblems = (
    events: readonly string[],
    dictionary: readonly string[],
    internal: readonly string[],
  ): string[] => {
    const problems: string[] = [];
    for (const event of events) {
      if (!dictionary.includes(event)) problems.push(`not in EVENTS: ${event}`);
      if (internal.includes(event)) problems.push(`internal event exposed: ${event}`);
    }
    if (new Set(events).size !== events.length) problems.push("duplicate public event");
    return problems;
  };

  /** Every production source under foliplus/js, keyed by repo-relative path. */
  const productionSources = (): Record<string, string> => {
    const sources: Record<string, string> = {};
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith(".ts")) {
          sources[path.relative(process.cwd(), full).replace(/\\/g, "/")] =
            readFileSync(full, "utf8");
        }
      }
    };
    walk(path.join(process.cwd(), "foliplus", "js"));
    return sources;
  };

  /** The owner file is the only place the private whitelist may be spelled, and
   *  it must be frozen. `sources` is injected so a copy can be proven red. */
  const publicEventSourceViolations = (
    sources: Record<string, string>,
    events: readonly string[],
  ): string[] => {
    const owner = "foliplus/js/core/layer/query/public.ts";
    const problems: string[] = [];
    if (!Object.isFrozen(events)) problems.push("public events array is not frozen");
    const holders = Object.keys(sources)
      .filter(source => sources[source]?.includes("PUBLIC_LAYER_EVENTS"))
      .sort();
    if (holders.join() !== owner) {
      problems.push(
        `PUBLIC_LAYER_EVENTS must live only in ${owner}; found ${holders.join(", ") || "nowhere"}`,
      );
    }
    const mentions = (sources[owner]?.match(/PUBLIC_LAYER_EVENTS/g) ?? []).length;
    if (mentions !== 2) {
      problems.push(
        `PUBLIC_LAYER_EVENTS must appear exactly twice in ${owner} (definition + capabilities.events reference); got ${mentions}`,
      );
    }
    return problems;
  };

  it("pins the exact eight public events in order", () => {
    expect(PUBLIC).toEqual([
      EVENTS.LAYER_VIEW_CHANGED,
      EVENTS.LAYER_VISIBILITY_INTENT_CHANGED,
      EVENTS.LAYER_FILTER_CHANGED,
      EVENTS.LAYER_STYLE_CHANGED,
      EVENTS.LAYER_CONTENT_CHANGED,
      EVENTS.CONTROL_ATTACHED,
      EVENTS.LAYER_SHOWN_CHANGED,
      EVENTS.LAYER_MEMBERSHIP_CHANGED,
    ]);
  });

  it("keeps the whitelist a unique subset of EVENTS, disjoint from the internal channels", () => {
    // Non-vacuous: the dictionary is larger than the whitelist.
    expect(Object.values(EVENTS).length).toBeGreaterThan(PUBLIC.length);
    expect(whitelistProblems(PUBLIC, Object.values(EVENTS), [...INTERNAL])).toEqual([]);
  });

  it("turns RED on a name EVENTS does not publish", () => {
    expect(
      whitelistProblems(
        [...PUBLIC, "foliplus:layer:not-an-event"],
        Object.values(EVENTS),
        [...INTERNAL],
      ),
    ).toContain("not in EVENTS: foliplus:layer:not-an-event");
  });

  it("turns RED on a duplicate and on an internal channel", () => {
    const first = PUBLIC.at(0) ?? "";
    expect(
      whitelistProblems([...PUBLIC, first], Object.values(EVENTS), [...INTERNAL]),
    ).toContain("duplicate public event");
    expect(
      whitelistProblems([...PUBLIC, EVENTS.MODE_CHANGE], Object.values(EVENTS), [
        ...INTERNAL,
      ]),
    ).toContain(`internal event exposed: ${EVENTS.MODE_CHANGE}`);
  });

  it("stays frozen, and public.ts is its only definition and reference", () => {
    expect(Object.isFrozen(PUBLIC)).toBe(true);
    const source = readFileSync(PUBLIC_PATH, "utf8");
    // The definition and the capabilities.events reference; a spread or a
    // second whitelist would add a third mention.
    expect([...source.matchAll(/PUBLIC_LAYER_EVENTS/g)]).toHaveLength(2);
  });

  it("spells the whitelist only in its owner file, frozen", () => {
    const sources = productionSources();
    // Non-vacuous: the walk really read the production tree.
    expect(Object.keys(sources).length).toBeGreaterThan(100);
    expect(sources["foliplus/js/core/layer/query/public.ts"]).toBeDefined();
    expect(publicEventSourceViolations(sources, PUBLIC)).toEqual([]);
  });

  it("turns RED on a copied whitelist array and on an unfrozen one", () => {
    const sources = productionSources();
    sources["foliplus/js/core/layer/probe.ts"] = "const copy = PUBLIC_LAYER_EVENTS;";
    expect(publicEventSourceViolations(sources, PUBLIC)).toContain(
      "PUBLIC_LAYER_EVENTS must live only in foliplus/js/core/layer/query/public.ts; found foliplus/js/core/layer/probe.ts, foliplus/js/core/layer/query/public.ts",
    );
    expect(publicEventSourceViolations(sources, [])).toContain(
      "public events array is not frozen",
    );
  });
  it("keeps every event wire name unique", () => {
    // #2157 pin finish: one wire name per constant. The "frozen" half is NOT
    // pinned: EVENTS is `as const` but not Object.freeze'd at runtime, so an
    // assertion would be red today - recorded as an open finding instead.
    const values = Object.values(EVENTS);
    expect(new Set(values).size).toBe(values.length);
  });
});
