// test/js/guard/layer-api-member-prefix - every LayerApi member is a read (get*/view), a predicate (is*/has*/can*), an allowed action verb, or a data property; no member is a resolve*.
//
// LayerApi is the public surface a third-party control reads. Its member
// prefixes say what a member DOES: `get*`/`view` read a fact, `is*/has*/can*`
// answer a yes/no predicate, and the action verbs are the write/command
// surface. A member whose first word is none of those is a name that does not
// say whether it reads, judges or acts - and a `resolve*` member is banned
// outright because resolve functions are pure projections that belong in the
// resolve layer, never on the public surface. Non-function data properties
// (`capabilities`, `layerIds`, `isLayerControlMounted`) are facts and are
// allowed.
import { sourceFile } from "./kit/ast.js";
import { productionSources } from "./kit/sourceScan.js";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const LAYER_API_FILE = "foliplus/js/core/layer/query/type.ts";

/** Reads: a fact projection. `view` is the one read verb that is not `get*`. */
const READ_VERBS = ["get", "view"] as const;

/** Predicates: a yes/no answer. */
const PREDICATE_VERBS = ["is", "has", "can"] as const;

/** Actions: the write / command surface a caller may name on LayerApi. A new
 *  public action verb is a reviewed change, so a verb outside this set is RED. */
const ACTION_VERBS = [
  "set",
  "clear",
  "mark",
  "move",
  "notify",
  "delete",
  "unregister",
  "dispatch",
  "register",
  "create",
  "forEach",
] as const;

/** The banned prefix: resolve* is a pure projection, never a LayerApi member. */
const BANNED_VERB = "resolve";

interface LayerMember {
  readonly name: string;
  /** True for a method signature or a function-typed property; false for a
   *  data property (a fact, not an operation). */
  readonly isFunction: boolean;
}

/** The LayerApi members of one source, via the shared parser. A method
 *  signature (`view(): ...`) and a function-typed property (`setStyle: (...)
 *  => ...`) are both functions; a plain property is data. */
const layerApiMembers = (file: string, src: string): LayerMember[] => {
  const sf = sourceFile(file, src);
  const members: LayerMember[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isInterfaceDeclaration(node) && node.name.text === "LayerApi") {
      for (const member of node.members) {
        const name = member.name?.getText(sf);
        if (!name) continue;
        const isFunction =
          ts.isMethodSignature(member) ||
          (ts.isPropertySignature(member) &&
            member.type !== undefined &&
            ts.isFunctionTypeNode(member.type));
        members.push({ name, isFunction });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return members;
};

/** Whether `name` starts with `word` at a camelCase boundary. `ForEach` is one
 *  word, so `ForEachFeature` does not match `For`. */
const startsWithWord = (name: string, word: string): boolean =>
  name === word ||
  (name.startsWith(word) &&
    name.length > word.length &&
    /[A-Z]/.test(name[word.length] ?? ""));

/** The first lowercase run of a name, for a readable problem message. */
const firstToken = (name: string): string => name.match(/^[a-z]+/)?.[0] ?? name;

/** The classification of one member name, or null when no rule owns it. */
const memberKind = (
  name: string,
): "read" | "predicate" | "action" | "banned" | null => {
  if (startsWithWord(name, BANNED_VERB)) return "banned";
  if (READ_VERBS.some(v => startsWithWord(name, v))) return "read";
  if (PREDICATE_VERBS.some(v => startsWithWord(name, v))) return "predicate";
  if (ACTION_VERBS.some(v => startsWithWord(name, v))) return "action";
  return null;
};

/** The prefix violations of a LayerApi member set. Pure over the members so a
 *  bad sample can be injected for the RED proof. Data properties are facts and
 *  pass unless they carry the banned resolve prefix. */
const memberProblems = (members: readonly LayerMember[]): string[] => {
  const problems: string[] = [];
  for (const { name, isFunction } of members) {
    const kind = memberKind(name);
    if (kind === "banned") {
      problems.push(`${name}: resolve* is a pure projection, never a LayerApi member`);
      continue;
    }
    if (!isFunction) continue; // a data property is a fact (noun or predicate name)
    if (kind === "read" || kind === "predicate" || kind === "action") continue;
    problems.push(
      `${name}: first word '${firstToken(name)}' is not a read (get*/view), predicate (is*/has*/can*) or allowed action verb`,
    );
  }
  return problems;
};

describe("layer api member prefix", () => {
  const sources = productionSources(ROOT);
  const src = sources.get(LAYER_API_FILE);
  const members = src ? layerApiMembers(LAYER_API_FILE, src) : [];

  it("scans the real LayerApi interface, not an empty walk", () => {
    expect(src).toBeTruthy();
    expect(members.length).toBeGreaterThan(20);
    for (const known of [
      "getStyle",
      "view",
      "dispatch",
      "forEachFeature",
      "notifyDataChanged",
      "capabilities",
      "layerIds",
      "isLayerControlMounted",
    ]) {
      expect(members.map(m => m.name)).toContain(known);
    }
  });

  it("keeps every LayerApi member on a read / predicate / action / data prefix", () => {
    expect(memberProblems(members)).toEqual([]);
  });

  it("RED: a member with an unknown first word is reported", () => {
    expect(memberProblems([{ name: "dropLayerX", isFunction: true }])).toContain(
      "dropLayerX: first word 'drop' is not a read (get*/view), predicate (is*/has*/can*) or allowed action verb",
    );
    // A read, predicate and action all pass.
    expect(memberProblems([{ name: "getLayerX", isFunction: true }])).toEqual([]);
    expect(memberProblems([{ name: "canLayerX", isFunction: true }])).toEqual([]);
    expect(memberProblems([{ name: "moveLayerX", isFunction: true }])).toEqual([]);
  });

  it("RED: a resolve* member is banned, function or data", () => {
    expect(memberProblems([{ name: "resolveLayer", isFunction: true }])).toContain(
      "resolveLayer: resolve* is a pure projection, never a LayerApi member",
    );
    expect(memberProblems([{ name: "resolveX", isFunction: false }])).toContain(
      "resolveX: resolve* is a pure projection, never a LayerApi member",
    );
  });

  it("RED: a data property is allowed, and a function-typed one is an action", () => {
    expect(memberProblems([{ name: "layerIds", isFunction: false }])).toEqual([]);
    expect(
      memberProblems([{ name: "isLayerControlMounted", isFunction: false }]),
    ).toEqual([]);
    expect(memberProblems([{ name: "setStyle", isFunction: true }])).toEqual([]);
  });
});
