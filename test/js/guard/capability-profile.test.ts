// test/js/guard/capability-profile - one place answers each carrier capability.
//
// CAPABILITY_PROFILE (capabilityProbe.ts) is the single table for every
// LayerCapabilities slot the leaf walk can answer, plus each slot's cluster
// tier. A slot outside it must be a reasoned entry of NON_PROFILE_SLOTS: a new
// capability that nobody registers would otherwise be silently unanswerable.
// The table is parsed from source on purpose - it is module-private and must
// not become an export just for a test.
import { codeOnly } from "./kit/vocabularyScan.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const PROBE_FILE = "foliplus/js/core/layer/runtime/capabilityProbe.ts";
const DECL_FILE = "foliplus/js/core/layer/runtime/type.ts";
const read = (rel: string): string => readFileSync(resolve(ROOT, rel), "utf8");

/** Slots deliberately outside the profile, each with the reason it cannot be a
 *  probe row. Keys are stale-checked: an entry that stops being a slot is RED. */
const NON_PROFILE_SLOTS: Readonly<Record<string, string>> = {
  isRelocatable:
    "a surface fact (does it own panes), not a carrier a leaf walk can answer",
  hasBounds:
    "answered by the surface's bounds port after the bounds convergence; no leaf probe",
};

/** The exact non-profile set. A fourth reasoned exception is a reviewed
 *  decision, not an edit that silently widens the gap. */
const NON_PROFILE_EXPECTED = ["hasBounds", "isRelocatable"] as const;

/** Keys of the `CAPABILITY_PROFILE = { ... }` object literal. */
const profileKeys = (src: string): string[] => {
  // Comments first: a slot named only inside a block comment is prose, not a row.
  const code = codeOnly(src);
  const block = /const CAPABILITY_PROFILE = \{([\s\S]*?)\n\} as const satisfies/.exec(
    code,
  );
  if (!block) throw new Error("CAPABILITY_PROFILE block not found");
  return [...block[1].matchAll(/^ {2}([A-Za-z_]\w*): \{/gm)].map(m => m[1]);
};

/** Field names of the `LayerCapabilities` interface. */
const capabilityKeys = (src: string): string[] => {
  const block = /interface LayerCapabilities \{([\s\S]*?)\n\}/.exec(codeOnly(src));
  if (!block) throw new Error("LayerCapabilities block not found");
  return [...block[1].matchAll(/^ {2}([A-Za-z_]\w*)\??:/gm)].map(m => m[1]);
};

/** Exact-set rule for the non-profile allowlist: no extra key, no vanished key,
 *  no empty reason. Pure so an injected fourth row can prove it fails. */
const nonProfileProblems = (
  allowlist: Readonly<Record<string, string>>,
  expected: readonly string[],
): string[] => {
  const problems: string[] = [];
  const actual = Object.keys(allowlist).sort();
  const want = [...expected].sort();
  if (actual.join() !== want.join()) {
    problems.push(`non-profile slots [${actual.join()}] != [${want.join()}]`);
  }
  for (const [slot, reason] of Object.entries(allowlist)) {
    if (reason.trim().length === 0) problems.push(`${slot}: allowlist reason is empty`);
  }
  return problems;
};

/** Every disagreement between the profile, the declaration and the allowlist. */
const profileProblems = (
  profile: readonly string[],
  capability: readonly string[],
  allowlist: Readonly<Record<string, string>>,
): string[] => {
  const problems: string[] = [];
  const profiled = new Set(profile);
  const declared = new Set(capability);
  for (const slot of capability) {
    if (profiled.has(slot) || slot in allowlist) {
      continue;
    }
    problems.push(
      `${slot}: declared capability with no profile row or allowlist reason`,
    );
  }
  for (const slot of profile) {
    if (!declared.has(slot)) {
      problems.push(`${slot}: profile row for an undeclared slot`);
    }
    if (slot in allowlist) problems.push(`${slot}: both profiled and allowlisted`);
  }
  for (const [slot, reason] of Object.entries(allowlist)) {
    if (!declared.has(slot)) problems.push(`${slot}: stale allowlist entry`);
    if (reason.trim().length === 0) problems.push(`${slot}: allowlist reason is empty`);
  }
  return problems;
};

describe("capability profile is the one answer for carrier slots", () => {
  const probe = read(PROBE_FILE);
  const declared = read(DECL_FILE);

  it("scans the real sources instead of an empty match", () => {
    expect(profileKeys(probe).length).toBeGreaterThan(5);
    expect(capabilityKeys(declared).length).toBeGreaterThan(8);
  });

  it("ignores a slot named only inside a comment", () => {
    const profileSrc =
      "const CAPABILITY_PROFILE = {\n  real: {\n  /*\n  ghost: {\n  */\n} as const satisfies Record<string, unknown>;\n";
    expect(profileKeys(profileSrc)).toEqual(["real"]);
    const declaredSrc =
      "interface LayerCapabilities {\n  real?: string;\n  /*\n  ghost?: string;\n  */\n}";
    expect(capabilityKeys(declaredSrc)).toEqual(["real"]);
  });

  it("keeps the non-profile set exact", () => {
    expect(nonProfileProblems(NON_PROFILE_SLOTS, NON_PROFILE_EXPECTED)).toEqual([]);
    expect(
      nonProfileProblems(
        { ...NON_PROFILE_SLOTS, ghost: "a fourth reasoned exception" },
        NON_PROFILE_EXPECTED,
      ),
    ).toContain(
      "non-profile slots [ghost,hasBounds,isRelocatable] != [hasBounds,isRelocatable]",
    );
  });

  it("profiles every carrier slot or gives it a reasoned exception", () => {
    expect(
      profileProblems(profileKeys(probe), capabilityKeys(declared), NON_PROFILE_SLOTS),
    ).toEqual([]);
  });

  it("has teeth: a dropped profile row is RED", () => {
    const profile = profileKeys(probe).filter(slot => slot !== "fill");
    expect(
      profileProblems(profile, capabilityKeys(declared), NON_PROFILE_SLOTS),
    ).toContain("fill: declared capability with no profile row or allowlist reason");
  });

  it("has teeth: an unregistered profile row is RED", () => {
    const profile = [...profileKeys(probe), "ghost"];
    expect(
      profileProblems(profile, capabilityKeys(declared), NON_PROFILE_SLOTS),
    ).toContain("ghost: profile row for an undeclared slot");
  });

  it("has teeth: a stale or contradictory allowlist is RED", () => {
    const capability = capabilityKeys(declared);
    const stale = { ...NON_PROFILE_SLOTS, ghost: "no such slot" };
    expect(profileProblems(profileKeys(probe), capability, stale)).toContain(
      "ghost: stale allowlist entry",
    );
    const overlap = { ...NON_PROFILE_SLOTS, fill: "also profiled" };
    expect(profileProblems(profileKeys(probe), capability, overlap)).toContain(
      "fill: both profiled and allowlisted",
    );
    const blank = { ...NON_PROFILE_SLOTS, label: "   " };
    expect(profileProblems(profileKeys(probe), capability, blank)).toContain(
      "label: allowlist reason is empty",
    );
  });
});
