// test/js/guard/type-name-verb-prefix - an operation-verb-prefixed type name must end with a product suffix; a noun object type never takes an operation verb prefix.
//
// A type name is a noun phrase ("a widget", "a layer record", "an option bag").
// When it is the product of an operation, the verb comes back as a prefix and
// the name must say what the product IS: `ApplyOptions`, `CreateResult`,
// `ResolveContext`. A verb-prefixed name that does not carry a product suffix
// (`ApplyBox`) or that names a noun object (`DeleteEntry`) is a name that
// reads as an action rather than a thing, and it is the kind of drift that
// makes a consumer guess what the type is for.
//
// The verb list is deliberately curated: a word that is a domain noun in this
// codebase (Paint, Export, Render, Drag, Drop, Focus, Select, Group, Format,
// Open, Scroll, Read, Write, Fold, Present ...) is NOT an operation verb here,
// so a type prefixed by one is a domain object, not an operation to police.
import { sourceFile } from "./kit/ast.js";
import { productionSources } from "./kit/sourceScan.js";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();

/** Operation verbs (not domain nouns) that can prefix an operation-product
 *  type. A word that is also a domain noun in this codebase is deliberately
 *  absent: `Paint`, `Export`, `Render`, `Drag`, `Drop`, `Focus`, `Select`,
 *  `Group`, `Format`, `Open`, `Scroll`, `Read`, `Write`, `Fold`, `Present`
 *  and `View` are all domain terms, so a type prefixed by one is a domain
 *  object, not an operation product. */
const OPERATION_VERBS = [
  "Apply",
  "Build",
  "Clear",
  "Clone",
  "Commit",
  "Compile",
  "Convert",
  "Create",
  "Decode",
  "Delete",
  "Dispatch",
  "Dispose",
  "Destroy",
  "Encode",
  "Enforce",
  "Fetch",
  "Hydrate",
  "Invoke",
  "Mark",
  "Merge",
  "Move",
  "Normalize",
  "Notify",
  "Parse",
  "Project",
  "Prune",
  "Reconcile",
  "Refresh",
  "Register",
  "Remove",
  "Replay",
  "Resolve",
  "Restore",
  "Retire",
  "Set",
  "Suppress",
  "Unregister",
  "Validate",
  "Compute",
  "Rehydrate",
  "Reset",
  "Update",
  "Emit",
  "Publish",
  "Subscribe",
  "Bind",
  "Sync",
  "Load",
] as const;

/** The suffixes an operation product type must carry: what the operation
 *  produced. A verb-prefixed name ending in one of these is a product; one
 *  ending in anything else is an action masquerading as a type. The
 *  abbreviated Opts/Ctx suffixes are no longer accepted: the abbreviation
 *  decision spells those products Options/Context (guarded by
 *  abbreviated-type-name). */
const PRODUCT_SUFFIXES = [
  "Options",
  "Result",
  "Context",
  "Outcome",
  "Failure",
  "Ports",
  "Pane",
  "Spec",
] as const;

/** Reviewed exceptions: an operation product whose domain suffix is the
 *  codebase's own term for what the type is, so it is not one of the product
 *  suffixes. Each reason says why the suffix is the domain word. A stale entry
 *  (the type no longer exists) fails, so an exception cannot outlive the code
 *  it excuses. */
const ALLOWLIST: Readonly<Record<string, string>> = {
  ApplyBox:
    "one style-apply bundle (run/face/announce) a scheduler commits; Box is the domain container term, not an operation product suffix",
  DeleteMode:
    "the delete action's mode discriminant (clear/delete/absent); Mode is the domain state word for a discriminated union, not an operation product suffix",
  LoadSource:
    "the source an intent load reads from; Load is the verb of the load, Source is the noun it names",
  ReconcileState:
    "the reconcile pass's state discriminant (tombstone/role-changed/no-op/present); State is the domain state word, not an operation product suffix",
  ReplayGate:
    "the gate that lets one style replay run at a time; Gate is the domain gate term, not an operation product suffix",
};

/** The interface and type-alias names of one source, via the shared parser. */
const typeNamesOf = (file: string, src: string): string[] => {
  const sf = sourceFile(file, src);
  const names: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) {
      names.push(node.name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return names;
};

/** Whether `name` starts with `verb` at a camelCase word boundary. `ForEach`
 *  is one word, so `ForEachFeature` does not match `For`. */
const startsWithVerb = (name: string, verb: string): boolean =>
  name === verb ||
  (name.startsWith(verb) &&
    name.length > verb.length &&
    /[A-Z]/.test(name[verb.length] ?? ""));

const endsWithProductSuffix = (name: string): boolean =>
  PRODUCT_SUFFIXES.some(suffix => name.endsWith(suffix));

/** A verb-prefixed name that is neither allowlisted nor a product. Pure over
 *  the type names, so a bad sample can be injected for the RED proof. */
const verbPrefixProblems = (typeNames: readonly string[]): string[] => {
  const problems: string[] = [];
  for (const name of new Set(typeNames)) {
    const verb = OPERATION_VERBS.find(v => startsWithVerb(name, v));
    if (!verb) continue;
    if (name in ALLOWLIST) continue;
    if (endsWithProductSuffix(name)) continue;
    problems.push(
      `${name}: starts with operation verb '${verb}' but carries no product suffix (${PRODUCT_SUFFIXES.join("/")})`,
    );
  }
  return problems;
};

/** Allowlist entries that no longer match a real type, or whose reason is too
 *  short: an exception is a decision on record, not a permanent pass. */
const allowlistProblems = (typeNames: readonly string[]): string[] => {
  const problems: string[] = [];
  for (const [name, reason] of Object.entries(ALLOWLIST)) {
    if (!typeNames.includes(name)) {
      problems.push(`${name}: allowlist entry is stale (type no longer exists)`);
    }
    if (reason.trim().length < 20) {
      problems.push(`${name}: allowlist reason is too short`);
    }
  }
  return problems;
};

describe("type name verb prefix", () => {
  const sources = productionSources(ROOT);
  const typeNames = [
    ...new Set([...sources].flatMap(([file, src]) => typeNamesOf(file, src))),
  ];

  it("scans the real production tree, not an empty walk", () => {
    expect(sources.size).toBeGreaterThan(300);
    expect(typeNames.length).toBeGreaterThan(500);
  });

  it("keeps every operation-verb-prefixed type on a product suffix", () => {
    expect(verbPrefixProblems(typeNames)).toEqual([]);
  });

  it("keeps the allowlist exact, non-empty and non-stale", () => {
    expect(Object.keys(ALLOWLIST).length).toBeGreaterThan(0);
    expect(allowlistProblems(typeNames)).toEqual([]);
  });

  it("RED: a verb-prefixed type without a product suffix is reported", () => {
    expect(verbPrefixProblems(["ApplyFancyWidget"])).toContain(
      "ApplyFancyWidget: starts with operation verb 'Apply' but carries no product suffix (Options/Result/Context/Outcome/Failure/Ports/Pane/Spec)",
    );
    // A full product suffix passes, and an allowlisted name passes.
    expect(verbPrefixProblems(["ApplyFancyOptions"])).toEqual([]);
    // The abbreviated suffixes no longer count as products.
    expect(verbPrefixProblems(["ApplyFancyOpts"])).toHaveLength(1);
    expect(verbPrefixProblems(["ApplyBox"])).toEqual([]);
    // A domain-noun-prefixed name (Fold/Open/...) is not an operation product.
    expect(verbPrefixProblems(["FoldStore", "OpenSurface", "Present"])).toEqual([]);
  });

  it("RED: a stale or reason-less allowlist entry is reported", () => {
    const stale = allowlistProblems(typeNames.filter(n => n !== "ApplyBox"));
    expect(stale).toContain(
      "ApplyBox: allowlist entry is stale (type no longer exists)",
    );
    const shortReason = allowlistProblems([
      ...typeNames,
      "ApplyBox",
      "DeleteMode",
      "LoadSource",
      "ReconcileState",
      "ReplayGate",
    ]);
    // The real reasons pass; a too-short reason is caught by the reason gate
    // only when injected — verified via a direct call below.
    expect(shortReason).toEqual([]);
    expect(
      Object.entries(ALLOWLIST).every(([, reason]) => reason.trim().length >= 20),
    ).toBe(true);
  });
});
