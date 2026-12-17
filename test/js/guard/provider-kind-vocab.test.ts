// test/js/guard/provider-kind-vocab — built-in geocode provider kinds are one vocabulary.
//
// The geocode registry keys, each built-in factory's \`kind\`, and the identity
// key (\`kind@normalizedBaseUrl\`) all derive from PROVIDER_KIND in
// core/geocode/kind.ts, and the union type derives from the same table. A kind
// crosses a runtime boundary — it keys the page-global address cache and the
// rate-limit buckets, and SearchControl compares it — so a raw literal elsewhere
// is a drift risk: a renamed kind would silently split one provider into two
// buckets with two caches.
//
// RAW_KIND is deliberately context-free: it matches a kind-looking word inside
// any quoted string, including comments and unrelated data. That is stricter
// than today's production tree needs (no legitimate occurrence exists outside
// PROVIDER_KIND) and is a deliberate trade: a false positive is visible and
// cheap to allowlist with a reason, while a narrower pattern risks missing a
// real spelling.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { globSync } from "tinyglobby";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const VOCAB = "foliplus/js/core/geocode/kind.ts";
const REGISTRY = "foliplus/js/core/geocode/registry.ts";
const BUILTIN_FILES = [
  "foliplus/js/core/geocode/nominatim.ts",
  "foliplus/js/core/geocode/photon.ts",
  "foliplus/js/core/geocode/pelias.ts",
] as const;

/** Exact file|source-line exemptions: only the three value declarations. */
const ALLOWED_RAW_KINDS: Record<string, string> = {
  [`${VOCAB}|NOMINATIM: "nominatim",`]: "the one nominatim value declaration",
  [`${VOCAB}|PHOTON: "photon",`]: "the one photon value declaration",
  [`${VOCAB}|PELIAS: "pelias",`]: "the one pelias value declaration",
};

const RAW_KIND = /(["'])(nominatim|photon|pelias)\1/g;

/** A literal registry entry keyed through the vocabulary. */
const REGISTRY_KEY = /\[PROVIDER_KIND\.([A-Z]+)\]:/g;

const keysOf = (src: string): string[] =>
  [...src.matchAll(REGISTRY_KEY)].map(m => m[1]).sort();

/** One keyed entry per declared kind: a second table or a missing factory shows
 *  up as a duplicate or a gap, independent of the file's wording. */
const keyProblems = (src: string, kinds: readonly string[]): string[] => {
  const keys = keysOf(src);
  const problems: string[] = [];
  if (keys.length !== kinds.length) {
    problems.push(`${keys.length} keyed entries for ${kinds.length} kinds`);
  }
  for (const kind of kinds) {
    const count = keys.filter(key => key === kind).length;
    if (count !== 1) problems.push(`${kind}: ${count} keyed entries, expected 1`);
  }
  return problems;
};

const productionFiles = (): string[] =>
  globSync({ cwd: ROOT, patterns: ["foliplus/js/**/*.ts"], absolute: false }).sort();

const staleAllowlist = (entries: Record<string, string>): string[] =>
  Object.keys(entries).filter(key => {
    const cut = key.indexOf("|");
    const file = key.slice(0, cut);
    const line = key.slice(cut + 1);
    return !readFileSync(resolve(ROOT, file), "utf8")
      .split("\n")
      .some(actual => actual.trim() === line);
  });

const violationsOf = (
  file: string,
  src: string,
  overrides: Record<string, string> = {},
): string[] => {
  const hits: string[] = [];
  for (const [i, line] of src.split("\n").entries()) {
    const raw = [...line.matchAll(RAW_KIND)].map(m => m[2]);
    if (raw.length === 0) continue;
    const key = `${file}|${line.trim()}`;
    if (ALLOWED_RAW_KINDS[key] !== undefined || overrides[key] !== undefined) continue;
    hits.push(`${file}:${i + 1}: raw provider kind literal (${raw.join(", ")})`);
  }
  return hits;
};

describe("provider kind vocabulary", () => {
  it("declares exactly nominatim/photon/pelias in PROVIDER_KIND", () => {
    const src = readFileSync(resolve(ROOT, VOCAB), "utf8");
    const block = src.match(/const PROVIDER_KIND = \{([\s\S]*?)\} as const/)?.[1] ?? "";
    expect([...block.matchAll(/"([a-z]+)"/g)].map(m => m[1])).toEqual([
      "nominatim",
      "photon",
      "pelias",
    ]);
  });

  it("derives the provider-kind union from the table", () => {
    const src = readFileSync(resolve(ROOT, VOCAB), "utf8");
    expect(src).toContain(
      "type ProviderKind = (typeof PROVIDER_KIND)[keyof typeof PROVIDER_KIND];",
    );
  });

  it("locks the registry maps to ProviderKind and keys every entry from the table", () => {
    const src = readFileSync(resolve(ROOT, REGISTRY), "utf8");
    expect(src).toContain(
      "const BUILTIN_FACTORIES: Record<ProviderKind, ProviderFactory>",
    );
    expect(src).toContain(
      "const BUILTIN_PROVIDERS: Record<ProviderKind, GeocodeProvider>",
    );
    // The factories are the one literal table; the instances derive from them.
    const vocab = readFileSync(resolve(ROOT, VOCAB), "utf8");
    const kinds = [
      ...(
        vocab.match(/const PROVIDER_KIND = \{([\s\S]*?)\} as const/)?.[1] ?? ""
      ).matchAll(/^\s*([A-Z]+):/gm),
    ].map(m => m[1]);
    expect(kinds).toEqual(["NOMINATIM", "PHOTON", "PELIAS"]);
    expect(keyProblems(src, kinds)).toEqual([]);
    // A second keyed table is RED: the same kind would appear twice.
    expect(
      keyProblems(`${src}\n  [PROVIDER_KIND.NOMINATIM]: createNominatim(),`, kinds),
    ).toEqual([
      "4 keyed entries for 3 kinds",
      "NOMINATIM: 2 keyed entries, expected 1",
    ]);
    expect(src).toContain("Object.fromEntries(");
    // The instances derive from the factory table through the injectable
    // builder (its default is BUILTIN_FACTORIES), so a second table is visible.
    expect(src).toContain("factories[kind]!()");
    expect(src).toContain("= BUILTIN_FACTORIES,");
    // The no-argument fallback names the kind through the table too.
    expect(src).toContain("return BUILTIN_PROVIDERS[PROVIDER_KIND.NOMINATIM];");
  });

  it("takes every built-in factory's kind and identity key from the table", () => {
    for (const file of BUILTIN_FILES) {
      const src = readFileSync(resolve(ROOT, file), "utf8");
      expect(src, `${file} kind`).toContain("kind: PROVIDER_KIND.");
      expect(src, `${file} identity`).toContain("id: providerIdentity(PROVIDER_KIND.");
    }
  });

  it("uses no raw provider kind literal in production modules", () => {
    const files = productionFiles();
    expect(files.length).toBeGreaterThan(100);
    const hits = files.flatMap(file =>
      violationsOf(file, readFileSync(resolve(ROOT, file), "utf8")),
    );
    expect(hits, "use PROVIDER_KIND.* instead of a raw kind literal").toEqual([]);
  });

  it("scans a non-empty vocabulary surface", () => {
    const matches = productionFiles().flatMap(file => [
      ...readFileSync(resolve(ROOT, file), "utf8").matchAll(RAW_KIND),
    ]);
    expect(matches).toHaveLength(3);
  });

  it("detects an injected raw kind in a factory and in the registry fallback", () => {
    const factory = BUILTIN_FILES[0];
    const factorySrc = readFileSync(resolve(ROOT, factory), "utf8");
    const injectedFactory = factorySrc.replace(
      /kind: PROVIDER_KIND\.NOMINATIM/,
      'kind: "nominatim"',
    );
    expect(injectedFactory).not.toBe(factorySrc);
    expect(violationsOf(factory, injectedFactory)).not.toEqual([]);

    const registrySrc = readFileSync(resolve(ROOT, REGISTRY), "utf8");
    const injectedFallback = registrySrc.replace(
      /return BUILTIN_PROVIDERS\[PROVIDER_KIND\.NOMINATIM\];/,
      'return BUILTIN_PROVIDERS["nominatim"];',
    );
    expect(injectedFallback).not.toBe(registrySrc);
    expect(violationsOf(REGISTRY, injectedFallback)).not.toEqual([]);
  });

  it("anchors the exact allowlist and proves stale entries fail", () => {
    expect(staleAllowlist(ALLOWED_RAW_KINDS)).toEqual([]);
    expect(staleAllowlist({ [`${VOCAB}|retired line`]: "stale" })).toHaveLength(1);
  });
});
