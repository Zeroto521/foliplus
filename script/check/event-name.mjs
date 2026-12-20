#!/usr/bin/env node
// script/check/event-name — every event name keeps the published foliplus:<domain>:<action> shape, or every subscriber breaks
/**
 * Guard: semantic event-name convention over the event dictionary.
 *
 * Every value in `EVENTS` (core/event/const.ts) is a published wire name: a
 * subscriber recognises what an event means by its string, so a name that
 * drifts off the `<domain>:<action>` shape is a breaking change to every
 * listener, not a rename. This guard pins the shape:
 *
 *   - every value matches `foliplus:<domain>:<action>` — exactly three
 *     segments, each kebab-case (`[a-z0-9]+(-[a-z0-9]+)*`), no empty segment;
 *   - the `layer` domain is non-empty (the layer panel is the primary
 *     publisher; an empty layer domain would mean the dictionary lost the
 *     panel wholesale);
 *   - every `layer`-domain value keeps the `foliplus:layer:` prefix — the
 *     prefix is the public contract a subscriber uses to route a layer
 *     event, so a layer event that spells a different prefix is a routing
 *     break, not a rename.
 *
 * Scope: the single source of event names, `foliplus/js/core/event/const.ts`.
 * Subscribers spell the constant (EVENTS.X), not the literal, so the
 * dictionary is the whole surface. `findEventNameDrift` takes the parsed
 * entries so a test can inject hypothetical names without mutating the
 * production constant; the CLI parses the file and feeds the real entries.
 *
 * Usage: `node script/check/event-name.mjs [root]`
 *   Prints each violation as `file:line: text` with a suggested fix and
 *   exits 1 when any are found.
 */
import fs from "node:fs";
import path from "node:path";

const CONST_REL = path.join("foliplus", "js", "core", "event", "const.ts");
const DOC_REL = path.join("doc", "source", "guide", "event-bus.md");
/** `foliplus:<domain>:<action>` with every segment kebab-case. Three
 *  colon-separated segments; an empty segment (e.g. `foliplus:layer:`) fails. */
const LAYER_PREFIX = "foliplus:layer:";
const NAME_RE = /^foliplus:([a-z0-9]+(?:-[a-z0-9]+)*):([a-z0-9]+(?:-[a-z0-9]+)*)$/;

/** Parse the `EVENTS = { ... } as const` literal out of the const.ts source.
 *  @returns [{key, value, line}] — `line` is the 1-based source line of the
 *  entry (where a CLI violation is reported). */
const parseEvents = source => {
  const lines = source.split(/\r?\n/);
  const start = lines.findIndex(l => /^const EVENTS = \{/.test(l));
  if (start === -1) return [];
  const entries = [];
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\} as const;/.test(lines[i])) break;
    const m = lines[i].match(/^\s*([A-Z_0-9]+):\s*"([^"]+)"/);
    if (m) entries.push({ key: m[1], value: m[2], line: i + 1 });
  }
  return entries;
};

/** Parse the event catalog Markdown table out of the event-bus guide.
 *  @returns [{value, policy, line}] in document order; `policy` is "" when the
 *  row has no policy cell (the caller reports that as a mismatch). */
const parseEventCatalog = source => {
  const lines = source.split(/\r?\n/);
  const rows = [];
  for (let i = 0; i < lines.length; i++) {
    const row = lines[i].match(/^\|\s*`(foliplus:[^`]+)`\s*\|([^|]*)\|/);
    if (!row) continue;
    rows.push({ value: row[1], policy: row[2].trim(), line: i + 1 });
  }
  return rows;
};

/** Map each published event value to its declared EVENT_POLICY kind. */
const parseEventPolicies = source => {
  const keyToValue = new Map(parseEvents(source).map(e => [e.key, e.value]));
  const policies = new Map();
  for (const m of source.matchAll(
    /\[EVENTS\.(\w+)\]:\s*\{\s*kind:\s*EVENT_POLICY_KIND\.(\w+)/g,
  )) {
    const value = keyToValue.get(m[1]);
    if (value) policies.set(value, m[2].toLowerCase());
  }
  return policies;
};

/** The EVENT_POLICY object literal text, or "" when it is absent. */
const sourceOfPolicies = source => {
  const start = source.indexOf("const EVENT_POLICY");
  if (start < 0) return "";
  const satisfies = source.indexOf("satisfies", start);
  const end =
    satisfies >= 0 ? source.indexOf(";", satisfies) : source.indexOf("\n};", start);
  return end > start ? source.slice(start, end) : "";
};

/** Collect every naming violation in an `EVENTS` entry list.
 *  @param entries [{key, value, line}] — as `parseEvents` returns; `line` is
 *  optional (0 when absent, e.g. a test-injected entry).
 *  @param knownDomains Set of domain segments already published in the real
 *  dictionary (the CLI derives it from the same entries). A name whose domain
 *  is not in the set is a routing break — a subscriber listening for the
 *  panel's layer events will never see `foliplus:layerX:foo`. Omit it to
 *  check shape only (used by the empty-dictionary case, which must still
 *  report a missing layer domain rather than every unknown one).
 *  @returns [{key, value, line, reason, fix}] — one per violation. */
const findEventNameDrift = (entries, knownDomains) => {
  const violations = [];
  let hasLayer = false;
  for (const { key, value, line = 0 } of entries) {
    if (!NAME_RE.test(value)) {
      violations.push({
        key,
        value,
        line,
        reason: `value "${value}" is not \`foliplus:<domain>:<action>\` (three non-empty kebab-case segments)`,
        fix: "spell `foliplus:<domain>:<action>`; an empty segment (foliplus:layer:) has no action",
      });
      continue;
    }
    const domain = value.split(":")[1];
    if (domain === "layer") {
      hasLayer = true;
    } else if (knownDomains && !knownDomains.has(domain)) {
      violations.push({
        key,
        value,
        line,
        reason: `domain "${domain}" is not a published domain (foliplus:${domain}:…)`,
        fix: `use a domain the dictionary already publishes (${[...knownDomains].sort().join(", ")}) or add the new domain deliberately`,
      });
    }
  }
  // Key to domain association: the LAYER_ key prefix and the foliplus:layer:
  // value prefix are two halves of the same contract. A key that starts
  // LAYER_ must carry the foliplus:layer: value prefix, and a value that
  // starts foliplus:layer: must belong to a LAYER_ key — otherwise a
  // hand-edit can swap a layer event into another domain (or vice versa)
  // without tripping the shape or known-domain checks (both would see a
  // well-formed value in a domain that happens to be published).
  for (const { key, value, line = 0 } of entries) {
    const isLayerKey = key.startsWith("LAYER_");
    const isLayerValue = value.startsWith(LAYER_PREFIX);
    if (isLayerKey && !isLayerValue) {
      violations.push({
        key,
        value,
        line,
        reason: `LAYER_ key "${key}" carries a non-layer value "${value}" — the key prefix and the value prefix must agree`,
        fix: `set the value to foliplus:layer:<action> to match the LAYER_ key`,
      });
    } else if (!isLayerKey && isLayerValue) {
      violations.push({
        key,
        value,
        line,
        reason: `non-LAYER_ key "${key}" carries a layer value "${value}" — rename the key to LAYER_* or move the event to its own domain`,
        fix: `rename the key to LAYER_${key} (or use a non-layer domain for the value)`,
      });
    }
  }
  if (entries.length > 0 && !hasLayer) {
    violations.push({
      key: "(dictionary)",
      value: "",
      line: 0,
      reason: "no `foliplus:layer:` event in EVENTS",
      fix: "the layer panel publishes through this bus; an empty layer domain means the dictionary lost it",
    });
  }
  return violations;
};

/** Collect every drift between the EVENTS dictionary and the documented
 *  catalog. Both directions are reported, so a stale row and a missing row are
 *  distinct violations instead of one silent difference.
 *  @param entries [{key, value, line}] from parseEvents.
 *  @param catalog [{value, policy, line}] from parseEventCatalog.
 *  @param policies Map value -> EVENT_POLICY kind from parseEventPolicies.
 *  @returns [{key?, value, line, file, reason, fix}] */
const findEventCatalogDrift = (
  entries,
  catalog,
  policies,
  policyKeyCount = policies.size,
) => {
  const violations = [];
  const sourceNames = new Set(entries.map(e => e.value));
  const catalogNames = new Set(catalog.map(r => r.value));
  const duplicateNames = catalog
    .map(r => r.value)
    .filter((value, index, all) => all.indexOf(value) !== index);
  if (duplicateNames.length > 0) {
    violations.push({
      value: [...new Set(duplicateNames)].join(", "),
      line: 0,
      file: "doc",
      reason: "the event catalog documents the same event more than once",
      fix: "keep exactly one catalog row per event",
    });
  }
  if (catalog.length === 0) {
    violations.push({
      value: "(catalog)",
      line: 0,
      file: "doc",
      reason: "the event catalog table is empty or unparsable",
      fix: "keep the `foliplus:...` table rows in doc/source/guide/event-bus.md",
    });
    return violations;
  }
  for (const row of catalog) {
    if (!sourceNames.has(row.value)) {
      violations.push({
        value: row.value,
        line: row.line,
        file: "doc",
        reason: `documented event "${row.value}" is not in EVENTS`,
        fix: "remove the row or add the event to core/event/const.ts",
      });
    }
  }
  for (const entry of entries) {
    if (!catalogNames.has(entry.value)) {
      violations.push({
        key: entry.key,
        value: entry.value,
        line: entry.line,
        file: "const",
        reason: `EVENTS.${entry.key} ("${entry.value}") is not documented`,
        fix: "add a catalog row with its policy and payload",
      });
    }
  }
  // The policy parser is a single-line regex: a reflowed entry would be
  // silently skipped and the policy loop below would just not compare it.
  // Count the keys inside the EVENT_POLICY object first, so a formatting
  // change is loud instead of under-scanning. The object is a core-only
  // subset now, so it is compared with itself, not with the whole dictionary.
  if (policyKeyCount === 0) {
    violations.push({
      value: "(policies)",
      line: 0,
      file: "const",
      reason: "no EVENT_POLICY keys parsed",
      fix: "keep the core-owned policy entries in [EVENTS.X]: { kind: ... } form",
    });
  } else if (policies.size !== policyKeyCount) {
    violations.push({
      value: "(policies)",
      line: 0,
      file: "const",
      reason: `parsed ${policies.size} EVENT_POLICY entries for ${policyKeyCount} keys`,
      fix: "keep one [EVENTS.X]: { kind: EVENT_POLICY_KIND.Y } per key on one line",
    });
  }
  for (const row of catalog) {
    const policy = policies.get(row.value);
    if (!row.policy) {
      violations.push({
        value: row.value,
        line: row.line,
        file: "doc",
        reason: "catalog row has no policy cell",
        fix: "add a terminal or notification policy cell under the event name",
      });
    } else if (policy && policy !== row.policy) {
      violations.push({
        value: row.value,
        line: row.line,
        file: "doc",
        reason: `documented policy "${row.policy}" != EVENT_POLICY "${policy}"`,
        fix: `set the row policy to ${policy}`,
      });
    }
  }
  return violations;
};

/** CLI entry — reads the real const.ts and feeds parseEvents into the pure
 *  checker. Only runs when executed directly, never when a test imports this. */
const main = (root = process.cwd()) => {
  const file = path.join(root, CONST_REL);
  const docFile = path.join(root, DOC_REL);
  const rel = path.relative(root, file).split(path.sep).join("/");
  const docRel = path.relative(root, docFile).split(path.sep).join("/");
  const source = fs.readFileSync(file, "utf8");
  const entries = parseEvents(source);
  const knownDomains = new Set(entries.map(e => e.value.split(":")[1]).filter(Boolean));
  const docSource = fs.existsSync(docFile) ? fs.readFileSync(docFile, "utf8") : "";
  const policySource = sourceOfPolicies(source);
  const policyKeyCount = policySource
    ? [...policySource.matchAll(/\[EVENTS\.\w+\]/g)].length
    : 0;
  const violations = [
    ...findEventNameDrift(entries, knownDomains),
    ...findEventCatalogDrift(
      entries,
      parseEventCatalog(docSource),
      parseEventPolicies(source),
      policyKeyCount,
    ),
  ];
  for (const v of violations) {
    const base = v.file === "doc" ? docRel : rel;
    const at = v.line > 0 ? `${base}:${v.line}` : base;
    console.log(`${at}: ${v.key ?? v.value}: ${v.reason}\n  fix: ${v.fix}`);
  }
  if (violations.length === 0) {
    console.log(
      "event-name: every EVENTS value follows `foliplus:<domain>:<action>` and the event catalog matches EVENTS",
    );
  }
  return violations.length === 0 ? 0 : 1;
};

/** CLI entry — wire `main` to process.argv when (and only when) this file is
 *  the entry module. `runCli` is exported so a test can drive it in-process
 *  (a spawned subprocess is invisible to the parent's coverage collector). */
const runCli = (argv, entry) => {
  const invoked =
    entry !== undefined && path.resolve(entry) === path.resolve(process.argv[1] ?? "");
  if (!invoked) return;
  process.exitCode = main(argv[0] ? path.resolve(argv[0]) : process.cwd());
};
runCli(process.argv.slice(2), process.argv[1]);

export {
  NAME_RE,
  parseEvents,
  parseEventCatalog,
  parseEventPolicies,
  sourceOfPolicies,
  findEventNameDrift,
  findEventCatalogDrift,
  main,
  runCli,
};
