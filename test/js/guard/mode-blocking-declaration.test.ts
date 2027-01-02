// test/js/guard/mode-blocking-declaration — every registered component declares a mode role.
// The blocking matrix is derived from these declarations; adding an interactive
// component without a role would otherwise let guardBlocked silently allow it.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  COMPONENTS,
  MAP_OWNING_COMPONENTS,
  blockedComponentsFor,
} from "#core/lifecycle/index.js";

const ROOT = process.cwd();
const COMPONENT_FILE = "foliplus/js/core/lifecycle/component.ts";
const REGISTRY_FILE = "foliplus/js/core/lifecycle/componentRegistry.ts";
const MODE_FILE = "foliplus/js/core/lifecycle/mode.ts";

type Sources = Record<string, string>;

const read = (rel: string, sources: Sources): string =>
  sources[rel] ?? readFileSync(resolve(ROOT, rel), "utf8");

/** `[component, role]` pairs parsed from the one MODE_ROLE record. */
const declaredRoles = (src: string): Array<[string, string]> => {
  const match = src.match(/const MODE_ROLE = \{([\s\S]*?)\n\} as const satisfies/);
  if (!match) return [];
  const kindRoles = new Map([
    ["OWNER", "owner"],
    ["CONSUMER", "consumer"],
    ["EXEMPT", "exempt"],
  ]);
  return [
    ...match[1].matchAll(/^\s{2}(\w+): (?:MODE_ROLE_KIND\.(\w+)|"(\w+)"),/gm),
  ].map(
    hit => [hit[1], hit[3] ?? kindRoles.get(hit[2] ?? "") ?? ""] as [string, string],
  );
};

/** Pure source check so a synthetic new component can prove the guard has teeth. */
const roleFindings = (sources: Sources = {}): string[] => {
  const registry = read(REGISTRY_FILE, sources).match(
    /const COMPONENTS = \{([\s\S]*?)\n\} as const;/,
  );
  const names = registry
    ? [...registry[1].matchAll(/^\s{2}(\w+):/gm)].map(hit => hit[1])
    : [];
  const entries = declaredRoles(read(COMPONENT_FILE, sources));
  const findings: string[] = [];

  // Both scans must have matched something: an empty parse would make every
  // loop below vacuously green.
  if (names.length === 0) findings.push("parsed no COMPONENTS entries");
  if (entries.length === 0) findings.push("parsed no MODE_ROLE entries");

  const roles = new Set(["owner", "consumer", "exempt"]);
  for (const [name, role] of entries) {
    if (!names.includes(name)) {
      findings.push(`${name}: mode role names an unregistered component`);
    }
    if (!roles.has(role)) findings.push(`${name}: unknown mode role ${role}`);
  }
  for (const name of names) {
    const count = entries.filter(([declared]) => declared === name).length;
    if (count === 0) {
      findings.push(`${name}: registered component has no mode role declaration`);
    } else if (count > 1) {
      findings.push(`${name}: declared in more than one mode role`);
    }
  }
  if (!entries.some(([, role]) => role === "owner")) {
    findings.push("no map-owning component declared");
  }

  const mode = read(MODE_FILE, sources);
  if (!/const MODE_BLOCKS/.test(mode)) {
    findings.push("mode.ts no longer derives blocks from the declarations");
  }
  if (/const BLOCKED_BY\b/.test(mode)) {
    findings.push("mode.ts reintroduced a hand-written BLOCKED_BY matrix");
  }
  return findings;
};

describe("mode blocking declarations", () => {
  it("every registered component declares exactly one mode role", () => {
    expect(roleFindings()).toEqual([]);
  });

  it("teeth: a newly registered component without a role is reported", () => {
    const registry = read(REGISTRY_FILE, {}).replace(
      '  ScaleControl: "ScaleControl",',
      '  ScaleControl: "ScaleControl",\n  NewControl: "NewControl",',
    );
    const findings = roleFindings({ [REGISTRY_FILE]: registry });
    expect(findings.some(f => f.includes("NewControl"))).toBe(true);
  });

  it("teeth: a duplicated role is reported", () => {
    const component = read(COMPONENT_FILE, {}).replace(
      "  ScaleControl: MODE_ROLE_KIND.EXEMPT,",
      "  ScaleControl: MODE_ROLE_KIND.EXEMPT,\n  ScaleControl: MODE_ROLE_KIND.OWNER,",
    );
    const findings = roleFindings({ [COMPONENT_FILE]: component });
    expect(findings).toContain("ScaleControl: declared in more than one mode role");
  });

  it("teeth: a role naming an unregistered component is reported", () => {
    const component = read(COMPONENT_FILE, {}).replace(
      "  ScaleControl: MODE_ROLE_KIND.EXEMPT,",
      "  ScaleControl: MODE_ROLE_KIND.EXEMPT,\n  GhostControl: MODE_ROLE_KIND.OWNER,",
    );
    const findings = roleFindings({ [COMPONENT_FILE]: component });
    expect(findings).toContain(
      "GhostControl: mode role names an unregistered component",
    );
  });

  it("teeth: a hand-written blocking matrix is reported", () => {
    const mode = read(MODE_FILE, {}).replace(
      "const MODE_BLOCKS",
      "const BLOCKED_BY = {};\nconst MODE_BLOCKS",
    );
    expect(roleFindings({ [MODE_FILE]: mode })).toContain(
      "mode.ts reintroduced a hand-written BLOCKED_BY matrix",
    );
  });

  it("derived blocks keep the original owner/consumer policy", () => {
    const owners = [...MAP_OWNING_COMPONENTS].sort();
    expect(owners).toEqual(
      [
        COMPONENTS.ExportControl,
        COMPONENTS.LayerControl,
        COMPONENTS.MeasureControl,
      ].sort(),
    );
    for (const owner of owners) {
      expect(blockedComponentsFor(owner).sort()).toEqual(
        [
          COMPONENTS.ExportControl,
          COMPONENTS.LayerControl,
          COMPONENTS.LocateControl,
          COMPONENTS.MeasureControl,
          COMPONENTS.SearchControl,
        ]
          .filter(name => name !== owner)
          .sort(),
      );
    }
    expect(blockedComponentsFor(COMPONENTS.SearchControl)).toEqual([]);
    expect(blockedComponentsFor(COMPONENTS.FullscreenControl)).toEqual([]);
  });
});
