// test/js/guard/kit/ast - the one parser and the one "which function owns
// this node" answer for the guard tree.
//
// Three guards used to carry their own `enclosing` and three their own
// `sourceFile`, and the copies had already drifted: one did not know accessors,
// one did not resolve a const-arrow's binding, and one used a different
// top-level sentinel. A guard that judges write funnels must agree with the
// other guards about who a writer is, so the canonical answer lives here.
import ts from "typescript";

/** Parsed trees by (file, exact source). The source is part of the key, so a
 *  caller that passes different content for the same path never gets a stale
 *  tree back; the cache lives for one worker process and holds guard-sized
 *  sources only. */
const PARSED = new Map<string, ts.SourceFile>();

/** The one SourceFile constructor for guards. A `.js` source is parsed as JS so
 *  extracted browser fixtures keep their own syntax kind. */
const scriptKindOf = (file: string): ts.ScriptKind =>
  file.endsWith(".js") ? ts.ScriptKind.JS : ts.ScriptKind.TS;

const sourceFile = (file: string, source: string): ts.SourceFile => {
  const key = `${file}\u0000${source}`;
  const cached = PARSED.get(key);
  if (cached) return cached;
  const parsed = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKindOf(file),
  );
  PARSED.set(key, parsed);
  return parsed;
};

type EnclosingOptions = {
  /** Where an object-literal callback belongs. "property" (default) keeps the
   *  finer writer identity the storage table needs (`commit` and `repair` are
   *  two writers of the same field); "registrar" attributes it to the function
   *  that creates the literal, which is what a funnel guard asks. */
  readonly objectCallback?: "property" | "registrar";
  /** Whether a const-arrow helper is its own owner ("name", default) or an
   *  implementation detail of the method that declares it ("skip"). */
  readonly arrowBinding?: "name" | "skip";
};

/** The name a function-like node carries directly: its own name, or the binding
 *  / object property it is assigned to. `undefined` when it has none, so each
 *  caller spells "no name" for its own audience: the storage table labels an
 *  unnamed scope "(anonymous)", while a funnel answer keeps climbing to the
 *  enclosing owner instead of inventing one. */
const immediateName = (node: ts.Node, sf: ts.SourceFile): string | undefined => {
  if (ts.isConstructorDeclaration(node)) return "constructor";
  const name = (node as { name?: ts.Node | null }).name;
  if (name) return name.getText(sf);
  const parent = node.parent;
  if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) {
    return parent.name.text;
  }
  if (ts.isPropertyAssignment(parent)) return parent.name.getText(sf);
  return undefined;
};

/** The named function/method/accessor that lexically contains a node.
 *
 *  A const-assigned function carries its name on the binding; an inline
 *  callback has none, so it belongs to the named method that registers it and
 *  the walk keeps climbing instead of inventing an "(anonymous)" owner. */
const enclosing = (
  node: ts.Node,
  sf: ts.SourceFile,
  options: EnclosingOptions = {},
): string => {
  let current: ts.Node | undefined = node.parent;
  while (current) {
    if (ts.isConstructorDeclaration(current)) return "constructor";
    if (
      ts.isFunctionDeclaration(current) ||
      ts.isMethodDeclaration(current) ||
      ts.isGetAccessorDeclaration(current) ||
      ts.isSetAccessorDeclaration(current) ||
      ts.isFunctionExpression(current) ||
      ts.isArrowFunction(current)
    ) {
      const name = immediateName(current, sf);
      if (name !== undefined) {
        // The two documented disagreements both mean "keep climbing": an
        // object-literal callback may belong to its registrar, and a const-arrow
        // helper may be an implementation detail of the method declaring it.
        const parent = current.parent;
        const arrowBinding =
          !current.name &&
          ts.isVariableDeclaration(parent) &&
          ts.isIdentifier(parent.name);
        const objectCallback = !current.name && ts.isPropertyAssignment(parent);
        const skip =
          (arrowBinding && options.arrowBinding === "skip") ||
          (objectCallback && options.objectCallback === "registrar");
        if (!skip) return name;
      }
    }
    current = current.parent;
  }
  return "(top-level)";
};

export { enclosing, immediateName, scriptKindOf, sourceFile };
export type { EnclosingOptions };
