// test/js/guard/role-vocabulary -- the role vocabulary is exactly overlay/base.
//
// ROLE is persisted in the order document and read by the panel, so a third
// value (or a renamed key) must fail here instead of drifting between the JS
// table, its derived LayerRole type and every consumer.
//
// The second half scans production source for a role-keyed record literal that
// spells `overlay:`/`base:` by hand: a `Record<LayerRole, ...> = { ... }` must
// key its members from ROLE.OVERLAY/ROLE.BASE (computed keys), so a bare role
// word can never appear where the role vocabulary is the single source.
import { objectLiteralAt, productionSources } from "./kit/sourceScan.js";
import { codeOnly } from "./kit/vocabularyScan.js";
import { describe, expect, expectTypeOf, it } from "vitest";
import { type LayerRole, ROLE } from "#core/layer/index.js";

const EXPECTED_KEYS = ["BASE", "OVERLAY"] as const;
const EXPECTED_VALUES = ["base", "overlay"] as const;

/** Every problem with one role table: the closed key set, the closed value set
 *  and one value per key. Pure, so a fake table can prove each rule fails. */
const roleProblems = (table: Readonly<Record<string, string>>): string[] => {
  const problems: string[] = [];
  const keys = Object.keys(table).sort();
  const values = Object.values(table).sort();
  if (keys.join() !== [...EXPECTED_KEYS].sort().join()) {
    problems.push(`keys ${keys.join()} != ${[...EXPECTED_KEYS].sort().join()}`);
  }
  if (values.join() !== EXPECTED_VALUES.join()) {
    problems.push(`values ${values.join()} != ${EXPECTED_VALUES.join()}`);
  }
  if (new Set(values).size !== values.length) {
    problems.push("duplicate role value");
  }
  return problems;
};

describe("role vocabulary", () => {
  it("has exactly the two role values, overlay and base", () => {
    expect(roleProblems(ROLE)).toEqual([]);
  });

  it("names each value once under the two expected keys", () => {
    expect(Object.keys(ROLE).sort()).toEqual([...EXPECTED_KEYS].sort());
    expect(new Set(Object.values(ROLE)).size).toBe(Object.values(ROLE).length);
  });

  it("keeps LayerRole derived from the table", () => {
    expectTypeOf<LayerRole>().toEqualTypeOf<"overlay" | "base">();
  });

  // Negative controls: the real table above must not be the only input the
  // checker ever sees, otherwise a checker that always returns [] passes too.
  it("rejects a third role value (negative fixture)", () => {
    expect(roleProblems({ ...ROLE, THIRD: "third" })).toEqual([
      expect.stringContaining("keys "),
      expect.stringContaining("values "),
    ]);
  });

  it("rejects a renamed key (negative fixture)", () => {
    expect(roleProblems({ OVERLAY: "overlay", BOTTOM: "base" })).toEqual([
      expect.stringContaining("keys "),
    ]);
  });

  it("rejects a duplicated value (negative fixture)", () => {
    // The value-set rule also fires here, so pin the uniqueness message itself:
    // deleting the `new Set(values)` check must turn this case red.
    expect(roleProblems({ BASE: "base", OVERLAY: "base" })).toEqual([
      expect.stringContaining("values "),
      "duplicate role value",
    ]);
  });
});

// ── role-keyed record literals use ROLE.*, never a bare word ──────────────
// The one shape a role-keyed record can take is a `Record<LayerRole, ...> = {`
// initializer. A literal that keys its members `overlay:`/`base:` spells the
// role words by hand; the vocabulary is single source, so the keys must be the
// computed `[ROLE.OVERLAY]`/`[ROLE.BASE]` (or another ROLE-derived expression).
// The scan is a pure prohibition (no violation allowlist): the liveness checks
// below are the guard's "not a no-op" teeth, and the injected RED fixtures are
// the proof the prohibition actually fires.
const ROOT = process.cwd();
const ROLE_VIEW = "foliplus/js/core/layer/resolve/view.ts";

/** The balanced initializer of every `Record<LayerRole, ...> = {` literal in
 *  one source, with the index of the annotation (for the reported line). A
 *  type-only annotation (`readonly x: Record<LayerRole, ...>;`) has no `= {`,
 *  so it never yields a block: the regex requires the literal assignment. */
const recordRoleLiterals = (src: string): { block: string; at: number }[] => {
  const code = codeOnly(src);
  const found: { block: string; at: number }[] = [];
  const annotation = /Record<LayerRole,[^{}]*=\s*\{/g;
  for (const match of code.matchAll(annotation)) {
    const open = match.index! + match[0].length - 1; // the `{` of the literal
    const block = objectLiteralAt(code, open);
    if (block !== null) found.push({ block, at: match.index! });
  }
  return found;
};

/** The bare `overlay:`/`base:` property keys of one object literal's first
 *  level. A computed key (`[ROLE.OVERLAY]`) never matches: the extracted word
 *  is `ROLE`/`OVERLAY` (the `[`-guarded or uppercase token), not the role word. */
const bareRoleKeys = (block: string): string[] => {
  const keys: string[] = [];
  let depth = 0;
  let i = 0;
  while (i < block.length) {
    const ch = block[i];
    if (ch === "{") depth += 1;
    else if (ch === "}") depth -= 1;
    else if (depth === 1 && /[A-Za-z_$]/.test(ch)) {
      let end = i;
      while (end < block.length && /[A-Za-z0-9_$]/.test(block[end])) end += 1;
      const word = block.slice(i, end);
      let after = end;
      while (after < block.length && /\s/.test(block[after])) after += 1;
      if (
        block[after] === ":" &&
        block[i - 1] !== "[" &&
        (word === "overlay" || word === "base")
      ) {
        keys.push(word);
      }
      i = end;
      continue;
    }
    i += 1;
  }
  return keys;
};

const roleLiteralProblems = (sources: ReadonlyMap<string, string>): string[] => {
  const out: string[] = [];
  for (const [file, src] of sources) {
    for (const { block, at } of recordRoleLiterals(src)) {
      const keys = bareRoleKeys(block);
      if (keys.length > 0) {
        const line = src.slice(0, at).split("\n").length;
        out.push(
          `${file}:${line}: Record<LayerRole> literal keys ${keys.join("/")} by hand - use [ROLE.OVERLAY]/[ROLE.BASE]`,
        );
      }
    }
  }
  return out;
};

describe("role-keyed record literals", () => {
  const sources = productionSources(ROOT);

  it("scans the whole production tree and sees the role-record file", () => {
    expect(sources.size).toBeGreaterThan(300);
    expect(sources.has(ROLE_VIEW)).toBe(true);
    // The one file that builds a role-keyed record is really scanned: without
    // this the prohibition below could be green over an empty walk.
    expect(recordRoleLiterals(sources.get(ROLE_VIEW)!)).not.toEqual([]);
  });

  it("keys every Record<LayerRole> literal from the role vocabulary", () => {
    expect(roleLiteralProblems(sources)).toEqual([]);
  });

  it("turns RED on a bare role key and stays GREEN on the computed keys", () => {
    const view = sources.get(ROLE_VIEW)!;
    // The working tree may be LF or CRLF; match the two lines with either.
    const newline = view.includes("\r\n") ? "\r\n" : "\n";
    const broken = view.replace(
      /\[ROLE\.OVERLAY\]: \[\],\r?\n\s*\[ROLE\.BASE\]: \[\]/,
      `overlay: [],${newline}      base: []`,
    );
    expect(broken).not.toBe(view);
    expect(roleLiteralProblems(new Map([[ROLE_VIEW, broken]]))).not.toEqual([]);
    // The real computed-key source is the counter-proof: the scanner does not
    // over-flag the ROLE-derived keys.
    expect(roleLiteralProblems(new Map([[ROLE_VIEW, view]]))).toEqual([]);
  });
});
