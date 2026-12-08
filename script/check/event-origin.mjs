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
 * Emission funnel: the same scan also bans `fire`/`fireEvent` (Leaflet
 * Evented) and `dispatchEvent` (raw DOM) under `foliplus/js`. A semantic
 * event must leave through the bus, so a future `map.fire(...)` or a raw DOM
 * dispatch cannot ship unseen. The two native `change` dispatches in the ui
 * are reviewed allowlist entries, and a stale entry fails the guard.
 *
 * Usage: `node script/check/event-origin.mjs [root]`
 *   Prints each violation as `file:line: message` and exits 1 on any.
 */
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const JS_ROOT = path.join("foliplus", "js");
const EXEMPT_RE = /\/\/\s*origin-exempt:\s*\S+/;

/** Names that publish or emit on the event bus. The guard matches a call
 *  expression whose callee (or callee's property) is one of these. */
const BUS_CALLS = new Set([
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
const COMMAND_SEAM_ALLOW = [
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
        if (BUS_CALLS.has(name)) {
          const calleeText = callee.getText(sf);
          const allowed = COMMAND_SEAM_ALLOW.find(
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
  for (const entry of COMMAND_SEAM_ALLOW) {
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
const EMIT_BYPASS_CALLS = new Set(["fire", "fireEvent", "dispatchEvent"]);
const EMIT_BYPASS_ALLOW = [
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
        if (EMIT_BYPASS_CALLS.has(name)) {
          const allowed = EMIT_BYPASS_ALLOW.find(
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
  for (const entry of EMIT_BYPASS_ALLOW) {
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

/** Walk the call arguments for an EventOrigin literal: an object literal with
 *  a `kind` property (our discriminated union) — `{ kind: "intent", via: ... }`.
 *  The origin is the LAST argument that is such an object (or a reference to
 *  an origin-shaped constant), after the payload. */
const isOriginArg = node => {
  if (!node) return false;
  if (ts.isObjectLiteralExpression(node)) {
    return node.properties.some(
      p => ts.isPropertyAssignment(p) && p.name.getText() === "kind",
    );
  }
  // A reference to an origin-shaped binding (const ORIGIN = { kind: ... }).
  if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) return true;
  return false;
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
const eventNameOf = arg => {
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
  const lines = source.split(/\r?\n/);
  const visit = node => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const calleeText = ts.isPropertyAccessExpression(callee)
        ? callee.name.getText()
        : ts.isIdentifier(callee)
          ? callee.text
          : "";
      if (BUS_CALLS.has(calleeText)) {
        const args = node.arguments;
        // Find the event name. Method form (bus.emit(EVENTS.X, ...),
        // operation.emit(EVENTS.X, ...)) puts EVENTS.X at args[0]; the
        // free-function facade publish(bus, EVENTS.X, ...) puts it at
        // args[1] (args[0] is the bus). Check both, preferring the method
        // form first.
        const evName = eventNameOf(args[0]) ?? eventNameOf(args[1]);
        if (evName !== null) {
          // Which arg holds the event name? Method form: args[0].
          // Free-function publish(bus, EVENTS.X, ...): args[1].
          const eventIndex = eventNameOf(args[0]) !== null ? 0 : 1;
          // Origin is the last arg after the event name that looks like an
          // origin literal (or an origin-shaped reference). Start after the
          // event arg so EVENTS.X itself is never mistaken for an origin.
          let originArg = undefined;
          for (let i = args.length - 1; i > eventIndex; i--) {
            if (isOriginArg(args[i])) {
              originArg = args[i];
              break;
            }
          }
          const startLine = sf.getLineAndCharacterOfPosition(node.getStart()).line + 1;
          const endLine = sf.getLineAndCharacterOfPosition(node.getEnd()).line + 1;
          // Check origin-exempt on the call lines + 2 lines above.
          const window = lines.slice(Math.max(0, startLine - 3), endLine);
          const exempt = window.some(l => EXEMPT_RE.test(l));
          const bareFields = originArg ? bareOriginFields(originArg) : [];
          if (bareFields.length > 0 && !exempt) {
            violations.push({
              file: fileRel,
              line: startLine,
              message:
                `${calleeText}() for ${evName} spells origin ` +
                `${bareFields.join(" and ")} as a bare string; use the ORIGIN_* constant`,
            });
          }
          if (!originArg && !exempt) {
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
const scan = (root = process.cwd()) => {
  const base = path.join(root, JS_ROOT);
  const files = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".ts")) files.push(full);
    }
  };
  walk(base);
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
const runCli = (argv = process.argv.slice(2)) => {
  const root = argv[0] || process.cwd();
  const violations = scan(root);
  if (violations.length === 0) {
    console.log(
      "event-origin: OK — every publish carries an origin; command layer has one publish seam; no event-emission bypass",
    );
    return 0;
  }
  for (const v of violations) {
    console.log(`${v.file}:${v.line}: ${v.message}`);
  }
  console.log(`event-origin: ${violations.length} violation(s)`);
  return 1;
};

export { findOriginDrift, scan, scanCommandSeam, scanEmissionBypass, runCli };

if (
  process.argv[1] &&
  path.basename(import.meta.url) === path.basename(process.argv[1])
) {
  process.exit(runCli());
}
