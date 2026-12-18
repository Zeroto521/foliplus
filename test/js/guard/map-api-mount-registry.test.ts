import { walkFiles } from "./shared/source-scan.js";
import { readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = process.cwd();
const JS_ROOT = resolve(REPO_ROOT, "foliplus", "js");
const MAP_API_REL = "foliplus/js/core/mapApi.ts";

const relOf = (file: string) => relative(REPO_ROOT, file).split(sep).join("/");
const read = (rel: string) => readFileSync(join(REPO_ROOT, rel), "utf8");

type Entry = { field: string; owners: string[]; face: string; reason: string };
const parseRegistry = (src: string): Entry[] => {
  const table = src.match(/const MAP_API_MOUNTS =\s*\[([\s\S]*?)\] as const/);
  if (!table) return [];
  return [
    ...table[1].matchAll(
      /\{\s*field:\s*"([^"]+)",\s*owners:\s*\[([^\]]*)\],\s*face:\s*"([^"]+)",\s*reason:\s*"([^"]*)"\s*,?\s*\}/g,
    ),
  ].map(m => ({
    field: m[1],
    owners: [...m[2].matchAll(/"([^"]+)"/g)].map(o => o[1]),
    face: m[3],
    reason: m[4],
  }));
};

const DIRECT_WRITE =
  /\b(?:api|map\.foliplus!?)\.([A-Za-z_$][\w$]*)\s*(?:\?\?=|=)(?![=>])/g;
const HELPER_CALL =
  /\b(?:mountMapApi|unmountMapApi)\(\s*[^,]+,\s*"([A-Za-z_$][\w$]*)"/g;

const unregisteredIn = (src: string, fields: Set<string>): string[] =>
  [...src.matchAll(DIRECT_WRITE), ...src.matchAll(HELPER_CALL)]
    .map(m => m[1])
    .filter(field => !fields.has(field));

const callsIn = (src: string, field: string): number =>
  [...src.matchAll(HELPER_CALL)].filter(m => m[1] === field).length;

const FACE_VALUES = new Set([
  "CONTRACT",
  "PUBLIC_READ",
  "PUBLIC_ACTION",
  "FIRST_PARTY_INTERNAL",
  "DATA",
]);

/** Every mount classifies its public face exactly once, with a reason. */
const faceProblems = (entries: ReadonlyArray<Entry>): string[] => {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (!FACE_VALUES.has(entry.face))
      problems.push(`${entry.field}: unknown face ${entry.face}`);
    if (seen.has(entry.field)) problems.push(`${entry.field}: duplicate mount`);
    seen.add(entry.field);
    if (!entry.reason.trim()) problems.push(`${entry.field}: face without a reason`);
  }
  return problems;
};

/** A FIRST_PARTY_INTERNAL field must not be reached from control/plugin code. */
const internalRefProblems = (
  entries: ReadonlyArray<Entry>,
  sources: Readonly<Record<string, string>>,
): string[] => {
  const problems: string[] = [];
  for (const entry of entries.filter(e => e.face === "FIRST_PARTY_INTERNAL")) {
    const re = new RegExp(`foliplus!?\\.${entry.field}\\b`, "g");
    for (const [rel, src] of Object.entries(sources)) {
      const hits = [...src.matchAll(re)].length;
      if (hits > 0)
        problems.push(`${rel}: ${hits} use(s) of internal field ${entry.field}`);
    }
  }
  return problems;
};

describe("mapApi mount registry", () => {
  const registry = parseRegistry(read(MAP_API_REL));
  const fields = new Set(registry.map(e => e.field));

  it("declares every namespace field with its owning modules", () => {
    expect(registry.map(e => ({ field: e.field, owners: e.owners }))).toEqual([
      {
        field: "LayerAPI",
        owners: ["core/layer/api.ts", "control/LayerControl/ui/lifecycle.ts"],
      },
      { field: "hint", owners: ["core/overlay/hint.ts"] },
      { field: "events", owners: ["core/event/eventBus.ts"] },
      { field: "modes", owners: ["core/lifecycle/mode.ts"] },
      { field: "interaction", owners: ["core/interaction/interactionManager.ts"] },
      { field: "filterStore", owners: ["core/layer/runtime/filterStore.ts"] },
      { field: "geocodeProvider", owners: ["control/SearchControl/index.ts"] },
    ]);
  });

  it("classifies every mount's public face", () => {
    expect(registry.length, "the mount table must not be empty").toBeGreaterThan(0);
    expect(faceProblems(registry)).toEqual([]);
    // The classification is a decision, not a default: pin the reviewed faces.
    expect(registry.map(e => [e.field, e.face])).toEqual([
      ["LayerAPI", "CONTRACT"],
      ["hint", "PUBLIC_ACTION"],
      ["events", "PUBLIC_ACTION"],
      ["modes", "FIRST_PARTY_INTERNAL"],
      ["interaction", "FIRST_PARTY_INTERNAL"],
      ["filterStore", "PUBLIC_READ"],
      ["geocodeProvider", "DATA"],
    ]);
  });

  it("keeps FIRST_PARTY_INTERNAL fields out of control code", () => {
    const sources: Record<string, string> = {};
    for (const file of walkFiles(JS_ROOT, { extensions: [".ts"] })) {
      const rel = relOf(file);
      if (rel.startsWith("foliplus/js/control/"))
        sources[rel] = readFileSync(file, "utf8");
    }
    expect(
      Object.keys(sources).length,
      "the control scan must not be empty",
    ).toBeGreaterThan(0);
    expect(internalRefProblems(registry, sources)).toEqual([]);
  });

  it("goes RED for an unclassified mount and for a plugin reaching an internal one", () => {
    expect(
      faceProblems([{ field: "rogue", owners: [], face: "UNKNOWN", reason: "x" }]),
    ).toContain("rogue: unknown face UNKNOWN");
    expect(
      faceProblems([{ field: "rogue", owners: [], face: "PUBLIC_READ", reason: " " }]),
    ).toContain("rogue: face without a reason");
    expect(
      internalRefProblems(
        [{ field: "modes", owners: [], face: "FIRST_PARTY_INTERNAL", reason: "x" }],
        { "control/probe.ts": "map.foliplus!.modes.setMode('a', 'b');" },
      ),
    ).toContain("control/probe.ts: 1 use(s) of internal field modes");
  });

  it("routes every production write through a registered helper", () => {
    const violations: string[] = [];
    for (const file of walkFiles(JS_ROOT, { extensions: [".ts"] })) {
      const rel = relOf(file);
      if (rel === MAP_API_REL) continue;
      const src = readFileSync(file, "utf8");
      const direct = [...src.matchAll(DIRECT_WRITE)].map(m => m[1]);
      expect(direct, `${rel} writes map.foliplus fields directly`).toEqual([]);
      for (const field of unregisteredIn(src, fields)) {
        violations.push(`${rel} uses unregistered field ${field}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it("every registered field has a helper call in its owning module", () => {
    for (const entry of registry) {
      const owners = entry.owners.map(owner => ({
        rel: `foliplus/js/${owner}`,
        calls: callsIn(read(`foliplus/js/${owner}`), entry.field),
      }));
      for (const owner of owners) {
        expect(
          owner.calls,
          `${entry.field} is not mounted by ${owner.rel}`,
        ).toBeGreaterThan(0);
      }
      const total = owners.reduce((sum, owner) => sum + owner.calls, 0);
      expect(total, `${entry.field} is registered but never mounted`).toBeGreaterThan(
        0,
      );
    }
  });

  it("goes RED for an unregistered factory write", () => {
    expect(unregisteredIn("const api = {}; api.rogue = 1;", fields)).toEqual(["rogue"]);
    expect(unregisteredIn('mountMapApi(map, "rogue", value);', fields)).toEqual([
      "rogue",
    ]);
  });
});
