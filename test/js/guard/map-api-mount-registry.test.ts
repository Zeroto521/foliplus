import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = process.cwd();
const JS_ROOT = resolve(REPO_ROOT, "foliplus", "js");
const MAP_API_REL = "foliplus/js/core/mapApi.ts";

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return full.endsWith(".ts") ? [full] : [];
  });
const relOf = (file: string) => relative(REPO_ROOT, file).split(sep).join("/");
const read = (rel: string) => readFileSync(join(REPO_ROOT, rel), "utf8");

type Entry = { field: string; owners: string[] };
const parseRegistry = (src: string): Entry[] => {
  const table = src.match(/const MAP_API_MOUNTS =\s*\[([\s\S]*?)\] as const/);
  if (!table) return [];
  return [
    ...table[1].matchAll(
      /\{\s*field:\s*"([^"]+)",\s*owners:\s*\[([^\]]*)\]\s*,?\s*\}/g,
    ),
  ].map(m => ({
    field: m[1],
    owners: [...m[2].matchAll(/"([^"]+)"/g)].map(o => o[1]),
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

describe("mapApi mount registry", () => {
  const registry = parseRegistry(read(MAP_API_REL));
  const fields = new Set(registry.map(e => e.field));

  it("declares every namespace field with its owning modules", () => {
    expect(registry).toEqual([
      {
        field: "LayerAPI",
        owners: ["core/layer/api.ts", "control/LayerControl/controller.ts"],
      },
      { field: "hint", owners: ["core/overlay/hint.ts"] },
      { field: "events", owners: ["core/event/eventBus.ts"] },
      { field: "modes", owners: ["core/lifecycle/mode.ts"] },
      { field: "interaction", owners: ["core/interaction/interactionManager.ts"] },
      { field: "filterStore", owners: ["core/layer/filterStore.ts"] },
      { field: "geocodeProvider", owners: ["control/SearchControl/index.ts"] },
      { field: "debug", owners: ["control/LayerControl/controller.ts"] },
    ]);
  });

  it("routes every production write through a registered helper", () => {
    const violations: string[] = [];
    for (const file of walk(JS_ROOT)) {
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
