#!/usr/bin/env node
// script/check/event-origin — every publish carries an origin or declares why not, and the command layer emits only through its one publish port
/**
 * Guard: every semantic event publish carries an origin.
 *
 * The event bus is the cross-component contract; `origin` (who initiated a
 * change) is the metadata a subscriber uses to decide whether to echo a
 * change back or treat it as a fresh user action. A publish that omits it
 * silently downgrades that decision to "unknown" for every subscriber, so
 * the guard requires each publish/emit call site in production code to pass
 * an origin — or to declare the omission with an adjacent
 * `// origin-exempt: <reason>` comment (same pattern as listener-exempt).
 *
 * Scope: `foliplus/js/**\/*.ts` (production only — tests may drive events
 * without an origin). Recognises the event-bus calls:
 *   publish(bus, EVENTS.X, payload, origin)
 *   bus.publish(EVENTS.X, payload, origin)
 *   bus.emit(EVENTS.X, payload, origin)
 *   operation.emit(EVENTS.X, payload, origin)
 *   operation.emitSuperseding(EVENTS.X, key, payload, origin)
 *   bus.emitSettled / bus.emitSupersedingSettled
 *
 * The origin is the call's last argument and must be provable from the file:
 * an ORIGIN_KIND object literal, or a reference resolving to one (an in-file
 * constant, a binding annotated EventOrigin, a spread/`??`/conditional of
 * those). A bare identifier is not evidence.
 *
 * Emission funnel: the same scan also bans `fire`/`fireEvent` (Leaflet
 * Evented) and `dispatchEvent` (raw DOM) under `foliplus/js`. A semantic
 * event must leave through the bus, so a future `map.fire(...)` or a raw DOM
 * dispatch cannot ship unseen. The two native `change` dispatches in the ui
 * are reviewed allowlist entries, and a stale entry fails the guard.
 *
 * Usage: `node script/check/event-origin.mjs [root]`
 *   Prints each violation as `file:line: message` and exits 1 on any.
 */
import { runCli } from "../arg-parser.mjs";
import { repoRoot, resolveJsRoot, resolveScanRoot } from "../build/build-path.mjs";
import { report } from "./report.mjs";
import { collectSources } from "./source-scan.mjs";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const EXEMPT_RE = /\/\/\s*origin-exempt:\s*\S+/;

/** Names that publish or emit on the event bus. The guard matches a call
 *  expression whose callee (or callee's property) is one of these. */
const BUS_CALL_NAMES = new Set([
  "publish",
  "emit",
  "emitSettled",
  "emitSuperseding",
  "emitSupersedingSettled",
]);

/** The command layer's publish seam: every event emission must leave through the
 *  one publish port in effect.ts. The scan flags any bus call or `events`
 *  reference under core/layer/command/, with a text-keyed allowlist (line
 *  drift cannot silence it) and a stale check (an entry that no longer matches
 *  a call fails the guard instead of quietly widening it). */
const COMMAND_SEAM_PREFIX = "foliplus/js/core/layer/command/";
const COMMAND_SEAM_ALLOWLIST = [
  {
    file: "foliplus/js/core/layer/command/effect.ts",
    callee: "ports.publish",
    reason:
      "the single publish seam: the publish handler forwards the resolved version and hints to the controller port",
  },
];

/** Collect command-layer publish/events bypasses over already-read sources.
 * @param sources [{ rel, source }] repo-relative path and file text.
 * @returns [{ file, line, message }]
 */
const scanCommandSeam = sources => {
  const out = [];
  const used = new Set();
  let sawCommand = false;
  for (const { rel, source } of sources) {
    const file = rel.split(path.sep).join("/");
    if (!file.startsWith(COMMAND_SEAM_PREFIX)) continue;
    sawCommand = true;
    const sf = ts.createSourceFile(
      file,
      source,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    );
    const lineOf = node => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
    const visit = node => {
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        const name = ts.isPropertyAccessExpression(callee)
          ? callee.name.getText()
          : ts.isIdentifier(callee)
            ? callee.text
            : "";
        if (BUS_CALL_NAMES.has(name)) {
          const calleeText = callee.getText(sf);
          const allowed = COMMAND_SEAM_ALLOWLIST.find(
            entry => entry.file === file && entry.callee === calleeText,
          );
          if (allowed) used.add(allowed);
          else {
            out.push({
              file,
              line: lineOf(node),
              message:
                `${calleeText}() bypasses the command layer's single publish seam` +
                ` (only effect.ts's ports.publish may emit)`,
            });
          }
        }
      }
      const isEventsName =
        (ts.isPropertyAccessExpression(node) && node.name.text === "events") ||
        (ts.isIdentifier(node) &&
          node.text === "events" &&
          !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node));
      if (isEventsName) {
        out.push({
          file,
          line: lineOf(node),
          message:
            "the command layer must not touch the event bus directly; publish through effect.ts's port",
        });
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  // Only judge staleness when the command layer was actually scanned: a
  // synthetic root without it cannot know whether the seam call exists.
  if (!sawCommand) return out;
  for (const entry of COMMAND_SEAM_ALLOWLIST) {
    if (!used.has(entry)) {
      out.push({
        file: entry.file,
        line: 1,
        message: `stale allowlist entry ${entry.callee}() (no matching call) — ${entry.reason}`,
      });
    }
  }
  return out;
};

/** Calls that emit an event outside the bus funnel: Leaflet Evented's
 *  `fire`/`fireEvent` and a raw DOM `dispatchEvent`. The two DOM `change`
 *  dispatches below are the only reviewed exceptions - they re-notify a
 *  native input, not a foliplus semantic event. */
const EMIT_BYPASS_CALL_NAMES = new Set(["fire", "fireEvent", "dispatchEvent"]);
const EMIT_BYPASS_ALLOWLIST = [
  {
    file: "foliplus/js/control/LayerControl/ui/focus/index.ts",
    callee: "dispatchEvent",
    reason: "native change event on a checkbox, not a Leaflet event",
  },
  {
    file: "foliplus/js/ui/listbox/dropdown.ts",
    callee: "dispatchEvent",
    reason: "native change event on the select, not a Leaflet event",
  },
];

/** Collect event-emission bypasses over already-read sources.
 * @param sources [{ rel, source }] repo-relative path and file text.
 * @returns [{ file, line, message }]
 */
const scanEmissionBypass = sources => {
  const out = [];
  const used = new Set();
  const scannedFiles = new Set();
  for (const { rel, source } of sources) {
    const file = rel.split(path.sep).join("/");
    if (!file.startsWith("foliplus/js/")) continue;
    scannedFiles.add(file);
    const sf = ts.createSourceFile(
      file,
      source,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    );
    const lineOf = node => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
    const visit = node => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const name = node.expression.name.getText();
        if (EMIT_BYPASS_CALL_NAMES.has(name)) {
          const allowed = EMIT_BYPASS_ALLOWLIST.find(
            entry => entry.file === file && entry.callee === name,
          );
          if (allowed) {
            used.add(allowed);
          } else {
            out.push({
              file,
              line: lineOf(node),
              message:
                `${node.expression.getText(sf)}() emits outside the event-bus funnel` +
                " (Leaflet native event or raw DOM dispatch); publish through the bus" +
                " or add a reviewed allowlist entry",
            });
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  // A stale entry is judged only when its file was scanned: a synthetic
  // root without the ui cannot know whether the native dispatch exists.
  for (const entry of EMIT_BYPASS_ALLOWLIST) {
    if (scannedFiles.has(entry.file) && !used.has(entry)) {
      out.push({
        file: entry.file,
        line: 1,
        message: `stale allowlist entry ${entry.callee}() (no matching call) - ${entry.reason}`,
      });
    }
  }
  return out;
};

/** The origin is the LAST argument of a bus call: every bus signature puts it
 *  after the payload (and after the supersede key on the settled emitters), so
 *  an earlier argument is never an origin. A reference only counts when the
 *  guard can see what it resolves to in the same file; an unresolvable
 *  reference is a violation, not a pass. */

/** Follow the wrappers that do not change a value (parentheses, `as`,
 *  `satisfies`, a non-null assertion) down to the expression that does. */
const unwrapOriginExpr = node => {
  let n = node;
  while (
    n &&
    (ts.isParenthesizedExpression(n) ||
      ts.isAsExpression(n) ||
      ts.isSatisfiesExpression(n) ||
      ts.isNonNullExpression(n))
  ) {
    n = n.expression;
  }
  return n;
};

/** An `EventOrigin` in a binding's annotation is direct evidence: the binding
 *  already is the origin union (`origin: EventOrigin`, `EventOrigin | null`),
 *  even though the guard cannot see the value it will hold. */
const isOriginAnnotated = node =>
  !!node.type && /\bEventOrigin\b/.test(node.type.getText());

/** Index every origin-capable binding in one file by name: variables,
 *  parameters, class properties and destructured bindings. A reference is
 *  judged against these declarations instead of being trusted by shape. */
const originBindingIndex = sf => {
  const bindings = new Map();
  const add = (name, node) => {
    const bucket = bindings.get(name);
    if (bucket) bucket.push(node);
    else bindings.set(name, [node]);
  };
  const visit = node => {
    if (
      (ts.isVariableDeclaration(node) ||
        ts.isParameter(node) ||
        ts.isPropertyDeclaration(node) ||
        ts.isBindingElement(node)) &&
      node.name &&
      ts.isIdentifier(node.name)
    ) {
      add(node.name.text, node);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return bindings;
};

/** The class a `this.x` reference lives in, so its property is looked up in
 *  the owning class only (a same-named property elsewhere proves nothing). */
const enclosingClassOrNull = node => {
  let n = node.parent;
  while (n) {
    if (ts.isClassDeclaration(n) || ts.isClassExpression(n)) return n;
    n = n.parent;
  }
  return null;
};

const NO_ORIGIN = { ok: false, literals: [] };
const anyOrigin = results => ({
  ok: results.some(r => r.ok),
  literals: results.flatMap(r => r.literals),
});
const everyOrigin = results => ({
  ok: results.length > 0 && results.every(r => r.ok),
  literals: results.flatMap(r => r.literals),
});

/** `kind` proves an origin only when it is spelled from the origin vocabulary:
 *  `ORIGIN_KIND.X`, or a bare string (accepted here so the bare-string rule
 *  below reports the drift instead of a missing origin). A payload's `kind` is
 *  a different discriminant (`kind: commit.kind`, a layer kind) and must not
 *  be mistaken for an origin. */
const isOriginKindExpr = node => {
  const n = unwrapOriginExpr(node);
  /* v8 ignore next -- the only caller passes a PropertyAssignment initializer */
  if (!n) return false;
  if (ts.isStringLiteral(n)) return true;
  return (
    ts.isPropertyAccessExpression(n) &&
    ts.isIdentifier(n.expression) &&
    n.expression.text === "ORIGIN_KIND"
  );
};

/** Resolve one argument expression to origin evidence.
 *
 *  An origin is: an object literal carrying an ORIGIN_KIND `kind` (or a
 *  spread of one); a reference that resolves in this file to such a literal
 *  or to a binding annotated `EventOrigin`; or a `??`/`||`/conditional whose
 *  every branch is one of those. Anything else is not an origin.
 *
 *  `seen` is the current resolution path (not a global visited set): a cycle
 *  stops, while the same constant in two sibling branches still resolves.
 *  @returns {{ ok: boolean, literals: ts.ObjectLiteralExpression[] }} the
 *    origin-shaped literals reached, for the bare-string rule.
 */
const originEvidence = (node, ctx, seen = new Set()) => {
  const n = unwrapOriginExpr(node);
  if (!n || seen.has(n)) return NO_ORIGIN;
  seen.add(n);
  try {
    if (ts.isObjectLiteralExpression(n)) {
      const own = n.properties.some(
        p =>
          ts.isPropertyAssignment(p) &&
          p.name.getText() === "kind" &&
          isOriginKindExpr(p.initializer),
      );
      const spread = anyOrigin(
        n.properties
          .filter(p => ts.isSpreadAssignment(p))
          .map(p => originEvidence(p.expression, ctx, seen)),
      );
      return {
        ok: own || spread.ok,
        literals: (own ? [n] : []).concat(spread.literals),
      };
    }
    if (ts.isIdentifier(n)) {
      const decls = ctx.bindings.get(n.text) ?? [];
      return anyOrigin(decls.map(d => declarationEvidence(d, ctx, seen)));
    }
    if (ts.isPropertyAccessExpression(n)) {
      return propertyAccessEvidence(n, ctx, seen);
    }
    if (ts.isConditionalExpression(n)) {
      return everyOrigin([
        originEvidence(n.whenTrue, ctx, seen),
        originEvidence(n.whenFalse, ctx, seen),
      ]);
    }
    if (
      ts.isBinaryExpression(n) &&
      (n.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
        n.operatorToken.kind === ts.SyntaxKind.BarBarToken)
    ) {
      return everyOrigin([
        originEvidence(n.left, ctx, seen),
        originEvidence(n.right, ctx, seen),
      ]);
    }
    return NO_ORIGIN;
  } finally {
    seen.delete(n);
  }
};

/** Evidence from one binding declaration: an `EventOrigin` annotation, or an
 *  initializer that resolves to an origin. A destructured binding reads the
 *  annotation of the parameter/variable that owns the pattern. */
const declarationEvidence = (decl, ctx, seen) => {
  if (isOriginAnnotated(decl)) return { ok: true, literals: [] };
  if (ts.isBindingElement(decl)) {
    let owner = decl.parent;
    while (owner && !ts.isVariableDeclaration(owner) && !ts.isParameter(owner)) {
      owner = owner.parent;
    }
    /* v8 ignore next -- a binding pattern is always owned by a declaration or parameter */
    return owner ? declarationEvidence(owner, ctx, seen) : NO_ORIGIN;
  }
  if (
    (ts.isVariableDeclaration(decl) ||
      ts.isParameter(decl) ||
      ts.isPropertyDeclaration(decl)) &&
    decl.initializer
  ) {
    return originEvidence(decl.initializer, ctx, seen);
  }
  return NO_ORIGIN;
};

/** Evidence from `a.b`: `this.b` reads the owning class's property; for
 *  `A.b` the base must resolve to an object literal that declares `b`.
 *  A property of an origin-typed value (`origin.kind`) is a field of the
 *  origin, never an origin itself, so only literal properties are followed. */
const propertyAccessEvidence = (node, ctx, seen) => {
  const name = node.name.getText();
  const base = unwrapOriginExpr(node.expression);
  /* v8 ignore next -- a property access always has an expression */
  if (!base) return NO_ORIGIN;
  if (base.kind === ts.SyntaxKind.ThisKeyword) {
    const cls = enclosingClassOrNull(node);
    if (!cls) return NO_ORIGIN;
    return anyOrigin(
      cls.members
        .filter(m => ts.isPropertyDeclaration(m) && m.name.getText() === name)
        .map(m => declarationEvidence(m, ctx, seen)),
    );
  }
  // The origin vocabulary is one as-const table (core/event/origin.ts): every
  // member satisfies EventOrigin by construction (the `satisfies` check keeps
  // it true), so a reference to EVENT_ORIGIN.<member> is direct evidence even
  // though the literal lives in another module. This mirrors the ORIGIN_KIND
  // spelling check above: a vocabulary constant is trusted by name.
  if (ts.isIdentifier(base) && base.text === "EVENT_ORIGIN") {
    return { ok: true, literals: [] };
  }
  if (!ts.isIdentifier(base)) return NO_ORIGIN;
  const decls = ctx.bindings.get(base.text) ?? [];
  return anyOrigin(
    decls.map(decl => {
      if (!decl.initializer) return NO_ORIGIN;
      const init = unwrapOriginExpr(decl.initializer);
      if (!init || !ts.isObjectLiteralExpression(init)) return NO_ORIGIN;
      return anyOrigin(
        init.properties
          .filter(
            p =>
              (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) &&
              p.name.getText() === name,
          )
          .map(p =>
            ts.isPropertyAssignment(p)
              ? originEvidence(p.initializer, ctx, seen)
              : originEvidence(p.name, ctx, seen),
          ),
      );
    }),
  );
};

/** Origin discriminants are protocol values: a bare string at a publish site
 *  can drift from the union in core/event/type.ts without a type error (the
 *  literal still satisfies the union). Only a reference to an ORIGIN_* constant
 *  is accepted; `kind` and `via` string literals are reported here. */
const bareOriginFields = node => {
  if (!node || !ts.isObjectLiteralExpression(node)) return [];
  const fields = [];
  for (const p of node.properties) {
    if (!ts.isPropertyAssignment(p)) continue;
    const name = p.name.getText();
    if ((name === "kind" || name === "via") && ts.isStringLiteral(p.initializer)) {
      fields.push(name);
    }
  }
  return fields;
};

/** Recognise `EVENTS.X` as the event name. Semantic events are spelled
 *  as the dictionary constant, never a bare string — a bare string is a DOM
 *  or module-local event (e.g. slider's own `emit("input")`), not a bus call. */
const eventNameOfOrNull = arg => {
  if (!arg) return null;
  if (ts.isPropertyAccessExpression(arg)) {
    const text = arg.getText();
    if (/^EVENTS\.[A-Z_]+$/.test(text)) return text;
  }
  return null;
};

/** Collect every origin violation in one file's source. */
const findOriginDrift = (source, fileRel) => {
  const violations = [];
  const sf = ts.createSourceFile(
    fileRel,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const ctx = { bindings: originBindingIndex(sf) };
  const lines = source.split(/\r?\n/);
  const visit = node => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const calleeText = ts.isPropertyAccessExpression(callee)
        ? callee.name.getText()
        : ts.isIdentifier(callee)
          ? callee.text
          : "";
      if (BUS_CALL_NAMES.has(calleeText)) {
        const args = node.arguments;
        // Find the event name. Method form (bus.emit(EVENTS.X, ...),
        // operation.emit(EVENTS.X, ...)) puts EVENTS.X at args[0]; the
        // free-function facade publish(bus, EVENTS.X, ...) puts it at
        // args[1] (args[0] is the bus). Check both, preferring the method
        // form first.
        const evName = eventNameOfOrNull(args[0]) ?? eventNameOfOrNull(args[1]);
        if (evName !== null) {
          // Which arg holds the event name? Method form: args[0].
          // Free-function publish(bus, EVENTS.X, ...): args[1].
          const eventIndex = eventNameOfOrNull(args[0]) !== null ? 0 : 1;
          // The origin is the last arg after the event name (never EVENTS.X
          // itself), and it counts only when the evidence resolves.
          const lastArg =
            args.length > eventIndex + 1 ? args[args.length - 1] : undefined;
          const evidence = lastArg ? originEvidence(lastArg, ctx) : NO_ORIGIN;
          const startLine = sf.getLineAndCharacterOfPosition(node.getStart()).line + 1;
          const endLine = sf.getLineAndCharacterOfPosition(node.getEnd()).line + 1;
          // Check origin-exempt on the call lines + 2 lines above.
          const window = lines.slice(Math.max(0, startLine - 3), endLine);
          const exempt = window.some(l => EXEMPT_RE.test(l));
          const bareFields = [...new Set(evidence.literals.flatMap(bareOriginFields))];
          if (bareFields.length > 0 && !exempt) {
            violations.push({
              file: fileRel,
              line: startLine,
              message:
                `${calleeText}() for ${evName} spells origin ` +
                `${bareFields.join(" and ")} as a bare string; use the ORIGIN_* constant`,
            });
          }
          if (!evidence.ok && !exempt) {
            violations.push({
              file: fileRel,
              line: startLine,
              message:
                `${calleeText}() for ${evName} must pass an origin` +
                ` ({ kind: ... }) or carry a // origin-exempt: <reason> comment`,
            });
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return violations;
};

/** Scan every production .ts under foliplus/js and report violations. */
const scan = (root = repoRoot(import.meta.url)) => {
  const base = resolveJsRoot(root);
  // One shared walker: this guard reads TypeScript sources only.
  const files = collectSources(base, { suffixes: [".ts"] });
  const all = [];
  const scanned = [];
  for (const file of files) {
    const rel = path.relative(root, file).split(path.sep).join("/");
    const source = fs.readFileSync(file, "utf8");
    scanned.push({ rel, source });
    all.push(...findOriginDrift(source, rel));
  }
  all.push(...scanCommandSeam(scanned));
  all.push(...scanEmissionBypass(scanned));
  return all;
};

/** CLI entry: scan, print, exit 1 on any violation. */
const main = (argv = process.argv.slice(2)) => {
  const root = resolveScanRoot(argv[0], import.meta.url);
  const violations = scan(root);
  const code = report("event-origin", violations, {
    format: v => `${v.file}:${v.line}: ${v.message}`,
  });
  if (code === 0) {
    console.log(
      "event-origin: OK — every publish carries an origin; command layer has one publish seam; no event-emission bypass",
    );
  }
  return code;
};

export { findOriginDrift, scan, scanCommandSeam, scanEmissionBypass, main };

runCli(main, import.meta.url);
