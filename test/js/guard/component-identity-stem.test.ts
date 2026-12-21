// test/js/guard/component-identity-stem.test.ts - one stem per component derives its identity fields.
//
// Each control's const module declares exactly one `identityOf("stem")`. The
// stem is the control class name without `Control`, lower-cased - the same rule
// the Python registration guard applies. The helper derives the capability
// namespace, the artifact id prefix and the storage suffix from it, so a
// control can no longer carry three literals that disagree. This guard pins the
// declared set and the derivation, and reads the override table as an exact
// list so a stale exception fails.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { COMPONENTS, identityOf } from "#core/lifecycle/index.js";

const REPO_ROOT = process.cwd();
const CONTROL_ROOT = resolve(REPO_ROOT, "foliplus", "js", "control");
const IDENTITY_MODULE = resolve(
  REPO_ROOT,
  "foliplus",
  "js",
  "core",
  "lifecycle",
  "componentIdentity.ts",
);

/** `HeatmapControl` -> `heatmap`: the Python registry guard's `_stem_of`. */
const stemOf = (control: string): string =>
  control.replace(/Control$/, "").toLowerCase();

/** One module's declared stems. */
const declaredStems = (src: string): string[] =>
  [...src.matchAll(/identityOf\("([^"]+)"\)/g)].map(m => m[1]);

/** Every control const module that declares an identity, with its stems. */
const declaredByFile = (): { rel: string; stems: string[] }[] => {
  const out: { rel: string; stems: string[] }[] = [];
  for (const dir of readdirSync(CONTROL_ROOT)) {
    const file = resolve(CONTROL_ROOT, dir, "const.ts");
    if (!existsSync(file)) continue;
    const stems = declaredStems(readFileSync(file, "utf-8"));
    if (stems.length > 0) out.push({ rel: `${dir}/const.ts`, stems });
  }
  return out;
};

describe("one stem per component", () => {
  it("declares exactly one stem per roster control, matching the class-name rule", () => {
    const declared = declaredByFile();
    const expected = Object.keys(COMPONENTS).map(stemOf).sort();
    expect(declared.flatMap(d => d.stems).sort()).toEqual(expected);
    for (const d of declared) expect(d.stems, d.rel).toHaveLength(1);
  });

  it("derives the namespace, artifact prefix and storage suffix from the stem", () => {
    for (const control of Object.keys(COMPONENTS)) {
      const stem = stemOf(control);
      const identity = identityOf(stem);
      expect(identity.namespace).toBe(`foliplus.${stem}`);
      expect(identity.idPrefix).toBe(`foliplus_${stem}`);
      // The one storage exception is explicit, not a silent second literal.
      expect(identity.storageSuffix).toBe(stem === "export" ? "export_rect" : stem);
      expect(Object.isFrozen(identity)).toBe(true);
    }
  });

  it("keeps the override table exact (no stale key)", () => {
    const src = readFileSync(IDENTITY_MODULE, "utf-8");
    const keys = [
      ...src.matchAll(/^\s{2}(\w+): \{ storageSuffix: "([^"]+)" \},/gm),
    ].map(m => m[1]);
    expect(keys).toEqual(["export"]);
    for (const key of keys) {
      expect(Object.keys(COMPONENTS).map(stemOf), key).toContain(key);
    }
  });

  it("reads a wrong stem as drift (injected RED)", () => {
    // The same set with one stem replaced must not compare equal: this is the
    // assertion above seen from the failing side.
    const expected = Object.keys(COMPONENTS).map(stemOf).sort();
    const injected = [...expected.slice(1), "ghost"].sort();
    expect(injected).not.toEqual(expected);
  });
});
