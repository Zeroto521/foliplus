// test/js/guard/captier-literal — capability tiers are one CAP_TIER vocabulary.
//
// CAP_TIER (core/layer/const.ts) owns "native" / "pane" / "none"; runtime/type.ts
// derives `CapTier` from it plus the two narrowed faces `NativeOrNoneTier` and
// `PaneOrNoneTier`, and every LayerCapabilities / LayerCarrierProbe tier slot
// names one of those instead of re-spelling the union. A raw
// `"native" | "pane" | "none"` (or a two-member variant) anywhere under
// foliplus/js is a second, driftable spelling of the same fact and would NOT
// fail tsc — a narrower hand-written union is still a valid assignment target.
// This guard therefore fails on one. Comments are stripped and string literals
// are tokenized first: prose names the tiers naturally, and a union written
// inside one string (data such as 'expected "native" | "none"') is a single
// token, not a type. Regex literals are not tokenized — a quote inside /.../
// can confuse the scanner, so no guard may rely on that shape. Two consequences
// of the normalization are known and accepted: a template literal is skipped
// whole, so a real union inside `${...}` (for example
// `${value as "native" | "none"}`) is invisible; and a quote inside a regex
// literal (`/"/`) starts a string token that swallows the rest of that line.
// Neither shape exists in the production tree today; add a RED fixture before
// narrowing the scanner.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { globSync } from "tinyglobby";
import { describe, expect, it } from "vitest";

const ROOT = resolve(".");
const CONST = "foliplus/js/core/layer/const.ts";
const TYPE = "foliplus/js/core/layer/runtime/type.ts";

/** Tier values, in the order CAP_TIER declares them. */
const TIERS: readonly string[] = ["native", "pane", "none"];

/** Marks a string-literal token in the scan text; never occurs in source. */
const TOKEN = "\u0001";

/** Exact file|trimmed-line exemptions. Empty on purpose: the vocabulary has one owner. */
const ALLOWED: Record<string, string> = {};

/** LF-normalized source, so a Windows checkout (CRLF) parses like CI (LF). */
const normalize = (src: string): string => src.replace(/\r\n/g, "\n");

/**
 * Normalize source for scanning: line/block comments become spaces, each string
 * literal becomes one \u0001<value>\u0001 token (non-tier strings become an empty
 * token), and template literals are skipped whole. Newlines are preserved, so a
 * match index maps back to a real line. Adjacent tier tokens joined by `|` are a
 * union — inside one string there is only one token, so union-like data cannot
 * false-positive; a union split across lines or written with single quotes still
 * tokenizes to adjacent tokens, so it cannot slip through.
 */
const scanText = (src: string): string => {
  const out: string[] = [];
  const blank = (ch: string): string => (ch === "\n" ? "\n" : " ");
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "/" && src[i + 1] === "/") {
      while (i < src.length && src[i] !== "\n") {
        out.push(" ");
        i += 1;
      }
      continue;
    }
    if (ch === "/" && src[i + 1] === "*") {
      i += 2;
      out.push(" ", " ");
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) {
        out.push(blank(src[i]));
        i += 1;
      }
      if (i < src.length) {
        out.push(" ", " ");
        i += 2;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let j = i + 1;
      let value = "";
      while (j < src.length && src[j] !== quote) {
        if (src[j] === "\\") {
          value += src.slice(j, j + 2);
          j += 2;
          continue;
        }
        value += src[j];
        j += 1;
      }
      const tier = TIERS.includes(value) ? value : "";
      out.push(TOKEN, tier, TOKEN);
      for (const c of value) {
        if (c === "\n") out.push("\n");
      }
      i = j + 1;
      continue;
    }
    if (ch === "`") {
      let j = i + 1;
      while (j < src.length) {
        if (src[j] === "\\") {
          j += 2;
          continue;
        }
        if (src[j] === "`") break;
        out.push(blank(src[j]));
        j += 1;
      }
      i = j + 1;
      continue;
    }
    out.push(ch);
    i += 1;
  }
  return out.join("");
};

/** A tier union is 2–3 adjacent tier string tokens joined by `|`. */
const TIER_TOKEN = `${TOKEN}(?:native|pane|none)${TOKEN}`;
const TIER_UNION = new RegExp(
  `${TIER_TOKEN}\\s*\\|\\s*${TIER_TOKEN}(?:\\s*\\|\\s*${TIER_TOKEN})?`,
  "g",
);

const read = (rel: string): string =>
  normalize(readFileSync(resolve(ROOT, rel), "utf8"));

const productionFiles = (): string[] =>
  globSync({ cwd: ROOT, patterns: ["foliplus/js/**/*.ts"], absolute: false }).sort();

const violationsOf = (file: string, src: string): string[] => {
  const text = scanText(normalize(src));
  const lines = normalize(src).split("\n");
  const hits: string[] = [];
  for (const match of text.matchAll(TIER_UNION)) {
    const line = text.slice(0, match.index ?? 0).split("\n").length;
    if (ALLOWED[`${file}|${(lines[line - 1] ?? "").trim()}`] !== undefined) continue;
    const tiers = match[0].match(/native|pane|none/g) ?? [];
    hits.push(
      `${file}:${line}: raw capability-tier union (${tiers.join(" | ")}) — derive from CapTier`,
    );
  }
  return hits;
};

/** Keys of an exact allowlist that no longer name a real (trimmed) source line. */
const staleAllowlist = (entries: Record<string, string>): string[] =>
  Object.keys(entries).filter(key => {
    const cut = key.indexOf("|");
    const file = key.slice(0, cut);
    const line = key.slice(cut + 1);
    try {
      return !read(file)
        .split("\n")
        .some(actual => actual.trim() === line);
    } catch {
      // A deleted/renamed file cannot hold the pinned line: the entry is stale,
      // not a reason to crash the guard.
      return true;
    }
  });

const blockOf = (src: string, open: string, close: string): string => {
  const from = src.indexOf(open);
  if (from < 0) return "";
  const to = src.indexOf(close, from + open.length);
  return to < 0 ? "" : src.slice(from + open.length, to);
};

/** Member → value entries of the CAP_TIER table, in declaration order. */
const capTierEntries = (src: string): string[][] => {
  const body = blockOf(src, "const CAP_TIER = {", "} as const;");
  return [...body.matchAll(/^\s*([A-Z]+):\s*"([a-z]+)",\s*$/gm)].map(m => [m[1], m[2]]);
};

/** Slot name → declared type text, for the fields of one interface. */
const slotsOf = (src: string, name: string): Record<string, string> => {
  const body = blockOf(src, `interface ${name} {`, "\n}");
  const slots: Record<string, string> = {};
  for (const line of body.split("\n")) {
    const m = line.match(/^ {2}(\w+): ([^;]+);$/);
    if (m !== null) slots[m[1]] = m[2];
  }
  return slots;
};

/** The 16 tier slots and the derived face each one must name. */
const EXPECTED_FACES: Record<string, Record<string, string>> = {
  LayerCapabilities: {
    fill: "NativeOrNoneTier",
    stroke: "NativeOrNoneTier",
    size: "NativeOrNoneTier",
    icon: "NativeOrNoneTier",
    iconColor: "NativeOrNoneTier",
    markerColor: "NativeOrNoneTier",
    opacity: "CapTier",
    zoomRange: "CapTier",
    visibility: "CapTier",
    label: "PaneOrNoneTier",
  },
  LayerCarrierProbe: {
    stroke: "NativeOrNoneTier",
    fill: "NativeOrNoneTier",
    size: "NativeOrNoneTier",
    icon: "NativeOrNoneTier",
    iconColor: "NativeOrNoneTier",
    markerColor: "NativeOrNoneTier",
  },
};

describe("capability tier vocabulary single source", () => {
  it("declares exactly native/pane/none in CAP_TIER", () => {
    expect(capTierEntries(read(CONST))).toEqual([
      ["NATIVE", "native"],
      ["PANE", "pane"],
      ["NONE", "none"],
    ]);
  });

  it("derives CapTier and both narrowed faces from CAP_TIER", () => {
    const src = read(TYPE);
    expect(src).toContain("type CapTier = (typeof CAP_TIER)[keyof typeof CAP_TIER];");
    expect(src).toContain(
      "type NativeOrNoneTier = Exclude<CapTier, typeof CAP_TIER.PANE>;",
    );
    expect(src).toContain(
      "type PaneOrNoneTier = Exclude<CapTier, typeof CAP_TIER.NATIVE>;",
    );
  });

  it("names a derived face on every tier slot of both capability interfaces", () => {
    const src = read(TYPE);
    for (const [iface, expected] of Object.entries(EXPECTED_FACES)) {
      const slots = slotsOf(src, iface);
      const actual = Object.fromEntries(
        Object.entries(slots).filter(([, face]) =>
          /^(?:CapTier|NativeOrNoneTier|PaneOrNoneTier)$/.test(face),
        ),
      );
      expect(actual, `tier slots of ${iface}`).toEqual(expected);
      for (const [slot, face] of Object.entries(slots)) {
        expect(face, `${iface}.${slot} must not hand-spell a tier`).not.toMatch(
          /^"(?:native|pane|none)"$/,
        );
      }
    }
  });

  it("uses no raw capability-tier union in production modules", () => {
    const files = productionFiles();
    expect(files.length, "guard must scan the real tree").toBeGreaterThan(300);
    const hits = files.flatMap(file => violationsOf(file, read(file)));
    expect(hits, "derive from CapTier instead of a raw tier union").toEqual([]);
  });

  it("keeps the allowlist empty and rejects a stale entry", () => {
    expect(ALLOWED).toEqual({});
    expect(staleAllowlist(ALLOWED)).toEqual([]);
    expect(staleAllowlist({ [`${CONST}|retired line`]: "stale" })).toHaveLength(1);
  });

  // Negative controls: the scan must reject an injected union, otherwise the
  // empty result above proves nothing. The injection is in memory and the
  // restored source is asserted GREEN in the next case.
  it("turns RED on a hand-spelled tier union injected into a real slot", () => {
    const src = read(TYPE);
    const injected = src.replace("fill: NativeOrNoneTier;", 'fill: "native" | "none";');
    expect(injected).not.toBe(src);
    const hits = violationsOf(TYPE, injected);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toContain("raw capability-tier union");
  });

  it("turns RED on an injected 2-member and 3-member union anywhere", () => {
    const two = violationsOf(
      "foliplus/js/control/Fake.ts",
      'type T = "native" | "pane";',
    );
    expect(two).toHaveLength(1);
    const three = violationsOf(
      "foliplus/js/control/Fake.ts",
      'type T = "native" | "pane" | "none";',
    );
    expect(three).toHaveLength(1);
    // The current tree, read fresh, is GREEN.
    expect(violationsOf(TYPE, read(TYPE))).toEqual([]);
  });

  // P2-1 regression: three bypass shapes plus one false-positive shape.
  it("turns RED on a multi-line hand-spelled union (prettier layout)", () => {
    const src = 'type T =\n  | "native"\n  | "none";';
    const hits = violationsOf("foliplus/js/control/Fake.ts", src);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toContain("Fake.ts:2:");
  });

  it("turns RED on a single-quoted hand-spelled union", () => {
    const hits = violationsOf(
      "foliplus/js/control/Fake.ts",
      "type T = 'native' | 'pane';",
    );
    expect(hits).toHaveLength(1);
  });

  it("does not let a // inside a string hide a union later on the line", () => {
    const src = 'const url = "https://x"; export type T = "native" | "none";';
    expect(violationsOf("foliplus/js/control/Fake.ts", src)).toHaveLength(1);
  });

  it("does not flag union text that sits inside one string or template literal", () => {
    expect(
      violationsOf(
        "foliplus/js/control/Fake.ts",
        'const msg = \'expected "native" | "pane" here\';',
      ),
    ).toEqual([]);
    expect(
      violationsOf("foliplus/js/control/Fake.ts", 'const msg = `"native" | "none"`;'),
    ).toEqual([]);
  });

  it("reports a deleted allowlist file as stale instead of throwing", () => {
    expect(
      staleAllowlist({ "foliplus/js/does-not-exist.ts|anything": "deleted file" }),
    ).toHaveLength(1);
  });
});
