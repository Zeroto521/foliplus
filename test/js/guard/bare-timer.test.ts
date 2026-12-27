import { walkFiles } from "./kit/sourceScan.js";
import { codeOnly } from "./kit/vocabularyScan.js";
import { readFileSync } from "fs";
import { relative, resolve } from "path";
import { beforeAll, describe, expect, it } from "vitest";

// Bare-timer drift guard.
//
// Delayed work belongs to a timer owner: `createTimers()` from
// `platform/timer.ts` names the callback and ties its lifetime to the thing
// that scheduled it, so a teardown drops it instead of leaving a repaint or a
// lookup to fire against a destroyed control. A bare `setTimeout` /
// `setInterval` / `requestAnimationFrame` has no owner and outlives the
// component that scheduled it — the failure mode the migration removed
// (LayerControl #1385/#1367 follow-up, then the remaining controls).
//
// A site may still call the host scheduler directly only when it is one of:
//  - the timers primitive itself (it is the owner interface, not delayed work),
//  - a call-shape wrapper (debounce / throttle model the owner-less shape and
//    take their cancellation from the caller — `timer.ts` says so),
//  - a one-shot step where the raw scheduling IS the mechanism: a promise that
//    must resolve after a frame, a rate-limit sleep, an object-URL revoke, a
//    parked node in a state machine, or a gesture's frame that focusout cancels.
//
// Whitelist entries are (file, code fingerprint) pairs, never line numbers:
// prettier moves lines but the code that legitimately needs the raw call does
// not. Every entry must still hit a live line — an entry that outlives its code
// fails loudly instead of quietly widening the exemption.
const REPO_ROOT = resolve(".");
const JS_DIR = resolve(REPO_ROOT, "foliplus/js");
const SKIP_DIR = new Set(["node_modules", "dist", "coverage", ".git"]);
const CALL_RE = /\b(?:window\.)?(?:setTimeout|setInterval|requestAnimationFrame)\(/;
const MIN_REASON_LENGTH = 30;

interface AllowedSite {
  /** Path relative to the repo root, POSIX separators. */
  file: string;
  /** Fingerprint of the code line that must still schedule directly. */
  code: string;
  /** Why this site has no owner to protect it (or why the raw call IS the step). */
  reason: string;
}

const ALLOWED: AllowedSite[] = [
  {
    file: "foliplus/js/platform/timer.ts",
    code: "id: setTimeout(fire, ms),",
    reason:
      "the timer owner's own timeout primitive — this module IS the owner every other module calls",
  },
  {
    file: "foliplus/js/platform/timer.ts",
    code: "existing.id = setTimeout(existing.fire, ms);",
    reason:
      "the timer owner's own timeout scheduling/rescheduling — this module IS the owner every other module calls",
  },
  {
    file: "foliplus/js/platform/timer.ts",
    code: '({ kind: "interval", id: setInterval(fn, ms) })',
    reason:
      "the timer owner's own interval primitive — this module IS the owner every other module calls",
  },
  {
    file: "foliplus/js/platform/timer.ts",
    code: "id: requestAnimationFrame(time => {",
    reason:
      "the timer owner's own frame primitive — this module IS the owner every other module calls",
  },
  {
    file: "foliplus/js/platform/debounce.ts",
    code: "timer = setTimeout(() => {",
    reason:
      "call-shape wrapper: debounce models the owner-less deferral shape and its cancel() is the caller's handle",
  },
  {
    file: "foliplus/js/platform/throttle.ts",
    code: "rafId = requestAnimationFrame(() => {",
    reason:
      "call-shape wrapper: throttle models the owner-less frame shape and its cancel() is the caller's handle",
  },
  {
    file: "foliplus/js/platform/throttle.ts",
    code: "const rafId = requestAnimationFrame(fn);",
    reason:
      "call-shape wrapper: throttle models the owner-less frame shape and its cancel() is the caller's handle",
  },
  {
    file: "foliplus/js/platform/download.ts",
    code: "setTimeout(() => URL.revokeObjectURL(url), revokeDelayMs);",
    reason:
      "one-shot object-URL revoke after a download click: no component owns the URL, and the revoke must still happen",
  },
  {
    file: "foliplus/js/platform/fetch.ts",
    code: "const timeoutHandle = setTimeout(onTimeout, timeoutMs);",
    reason:
      "timeout companion of an in-flight fetch; the same function clears it in its finally, so the request is the owner",
  },
  {
    file: "foliplus/js/core/geocode/rateLimit.ts",
    code: "return new Promise(r => setTimeout(r, wait));",
    reason:
      "rate-limit sleep must resolve: a disposable sleep would leave the queue waiting forever (the classification keeps this one)",
  },
  {
    file: "foliplus/js/ui/slider/bubble.ts",
    code: "timer = window.setTimeout(detach, 150);",
    reason:
      "pendingHide is a parked reusable node, not scheduled work: the detach delay is part of the slider's state machine",
  },
  {
    file: "foliplus/js/ui/slider/index.ts",
    code: "requestAnimationFrame(() => {",
    reason:
      "post-paint measure of a parked node: the frame reads layout once and nothing survives it to cancel",
  },
  {
    file: "foliplus/js/ui/slider/index.ts",
    code: "this.bubbleFrame = requestAnimationFrame(() => {",
    reason:
      "coalesced bubble repaint frame, keyed by bubbleFrame and superseded on every pointer move",
  },
  {
    file: "foliplus/js/control/ExportControl/renderer/index.ts",
    code: "new Promise(resolve => requestAnimationFrame(() => resolve()));",
    reason:
      "awaits one frame before measuring export geometry: the promise must resolve even while the control is being removed",
  },
  {
    file: "foliplus/js/control/LayerControl/ui/focus/focusMarquee.ts",
    code: "rafId = requestAnimationFrame(() => {",
    reason:
      "the marquee frame is cancelled by the focusout/unbind gesture itself; the gesture is the owner",
  },
];

interface CodeSite {
  /** Path relative to the repo root, POSIX separators. */
  file: string;
  line: number;
  text: string;
  /** Whitespace-normalized code a fingerprint is matched against. */
  window: string;
}

const squash = (src: string): string => src.replace(/\s+/g, " ").trim();

/** Code tokens: whitespace and line shape are gone, punctuation stays. */
const tokenize = (src: string): string[] =>
  src.match(/[A-Za-z_$][\w$]*|\d+(?:\.\d+)?|\S/g) ?? [];

/** The token sequence a fingerprint compares. A trailing comma before a
 *  closer is dropped: prettier adds exactly that comma when it wraps
 *  arguments, so the same call must match in both spellings. */
const fingerprint = (src: string): string[] => {
  const tokens = tokenize(src);
  return tokens.filter(
    (token, i) => !(token === "," && /^[)\]}]$/.test(tokens[i + 1] ?? "")),
  );
};

/** Token-aligned containment: a fingerprint matches a whole token run, never
 *  half of a longer identifier. */
const containsFingerprint = (haystack: string, needle: string): boolean => {
  const want = fingerprint(needle);
  if (want.length === 0) return false;
  const have = fingerprint(haystack);
  outer: for (let i = 0; i + want.length <= have.length; i++) {
    for (let j = 0; j < want.length; j++) {
      if (have[i + j] !== want[j]) continue outer;
    }
    return true;
  }
  return false;
};

/** Code from one call site onward, normalized for fingerprint matching.
 *
 *  A fingerprint is code, not a line: a call prettier wraps over several lines
 *  must match the same entry as its one-line form. The window starts at the
 *  call line and stops when the call's parentheses balance (or at a cap, so a
 *  malformed line cannot swallow the file). The window starts at the call
 *  line: an expression prefix left on the previous line (a `return` or an
 *  arrow body) cannot be read back, and no normalization can recover it. */
function codeWindow(lines: string[], start: number): string {
  const parts: string[] = [];
  let depth = 0;
  for (let i = start; i < lines.length && i < start + 20; i++) {
    const text = lines[i];
    parts.push(text);
    for (const ch of text) {
      if (ch === "(") depth += 1;
      else if (ch === ")") depth -= 1;
    }
    if (depth <= 0) break;
  }
  return squash(parts.join(" "));
}

function codeSites(): CodeSite[] {
  const sites: CodeSite[] = [];
  for (const abs of walkFiles(JS_DIR, { skip: SKIP_DIR, extensions: [".ts"] })) {
    const file = relative(REPO_ROOT, abs).split("\\").join("/");
    const lines = readFileSync(abs, "utf-8").split(/\r?\n/);
    const codeLines = codeOnly(lines.join("\n")).split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const text = codeLines[i] ?? "";
      if (text !== "" && CALL_RE.test(text)) {
        sites.push({ file, line: i + 1, text, window: codeWindow(codeLines, i) });
      }
    }
  }
  return sites;
}

/** A site is covered when a whitelist entry names its file and code fragment. */
function isAllowed(site: CodeSite): boolean {
  return ALLOWED.some(
    entry => entry.file === site.file && containsFingerprint(site.window, entry.code),
  );
}

const describeSite = (site: CodeSite) => `${site.file}:${site.line} — ${site.text}`;

describe("bare-timer guard", () => {
  // The whole-tree walk + TS parse is a cold-start cost (measured ~14 s on a
  // cold cache). Run it once in beforeAll — not at describe collection — with
  // an explicit suite budget so a slow CI cache miss does not trip the default
  // hook timeout.
  let sites: CodeSite[] = [];
  beforeAll(() => {
    sites = codeSites();
  }, 60_000);

  it("delayed work goes through the timer owner, not a bare setTimeout/setInterval/rAF", () => {
    const offenders = sites.filter(site => !isAllowed(site));
    expect(
      offenders.map(describeSite),
      "give the callback a timer owner (createTimers()) or add a whitelist entry naming why the raw call is the step",
    ).toEqual([]);
  });

  it("every whitelist entry still matches live code", () => {
    const stale = ALLOWED.filter(
      entry =>
        !sites.some(
          site =>
            site.file === entry.file && containsFingerprint(site.window, entry.code),
        ),
    );
    expect(
      stale.map(entry => `${entry.file} — ${entry.code}`),
      "the code moved or changed: re-point or delete the entry instead of widening the exemption",
    ).toEqual([]);
  });

  it("matches a whitelist fingerprint across a prettier-wrapped call", () => {
    // A call prettier breaks over several lines must still match the one-line
    // fingerprint: the fingerprint is code, not a line number.
    const lines = [
      "const t = setTimeout(",
      "  () => {",
      "    tick();",
      "  },",
      "  100,",
      ");",
    ];
    expect(
      containsFingerprint(codeWindow(lines, 0), "setTimeout(() => { tick(); }, 100);"),
    ).toBe(true);
    // The real wrapped shape: one argument per line plus a trailing comma must
    // still match the entry written on one line.
    const wrapped = [
      "const timeoutHandle = setTimeout(",
      "  onTimeout,",
      "  timeoutMs,",
      ");",
    ];
    expect(
      containsFingerprint(
        codeWindow(wrapped, 0),
        "const timeoutHandle = setTimeout(onTimeout, timeoutMs);",
      ),
    ).toBe(true);
    // Token alignment: a different argument is not a match.
    expect(
      containsFingerprint(
        codeWindow(wrapped, 0),
        "const timeoutHandle = setTimeout(otherFn, timeoutMs);",
      ),
    ).toBe(false);
  });

  it("every whitelist entry names a real reason", () => {
    const thin = ALLOWED.filter(
      entry => entry.reason.trim().length < MIN_REASON_LENGTH,
    );
    expect(
      thin.map(entry => entry.file),
      `the reason must say why the site has no owner (at least ${MIN_REASON_LENGTH} characters)`,
    ).toEqual([]);
  });
});
