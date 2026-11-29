#!/usr/bin/env node
// script/check/project-coverage — mirrors codecov project status locally, so a coverage regression cannot hide until upload
/**
 * Local project-coverage mirror. The patch gate (script/check/patch-coverage.mjs)
 * only scores changed lines; a PR that edits existing code can be patch-green
 * while dragging the project total below codecov's threshold. This script
 * reads the same reports "make test" writes, applies codecov.yaml ignore
 * globs, and prints PASS/FAIL with the delta before the upload decides it.
 *
 * Rule (codecov.yaml coverage.status.project.default): target 95%, threshold
 * 2pp — a total at or above 95% meets the target, and a total at or above
 * 93% still passes because it is inside the threshold. Below 93% fails.
 * Percentages are rounded down to codecov's 2-decimal precision.
 *
 * Usage:
 *   node script/check/project-coverage.mjs [--config=<yaml>] [--js=<report>]
 *       [--py=<coverage.xml>] [--cwd=<root>] [--target=<pct>] [--threshold=<pct>]
 *
 * Defaults: codecov.yaml, the first existing one of coverage/coverage-final.json
 * and coverage/lcov.info, coverage.xml, and the current directory. Exit 0 on
 * PASS, 1 on FAIL, 2 when no report or no config can be read. A partial report
 * set still computes but says so: it cannot equal codecov's combined total.
 *
 * Parsers come from script/check/patch-coverage.mjs — one reader per report
 * format, so the two gates can never disagree about what a covered line is.
 */
import { parseCobertura, parseIstanbul, parseLcov } from "./patch-coverage.mjs";
import fs from "node:fs";
import path from "node:path";

const DEFAULT_CONFIG = "codecov.yaml";
const DEFAULT_JS = ["coverage/coverage-final.json", "coverage/lcov.info"];
const DEFAULT_PY = "coverage.xml";
const FALLBACK_TARGET = 95;
const FALLBACK_THRESHOLD = 2;

/** Forward-slash path, matching codecov's glob spelling on every platform. */
const slash = p => String(p).replace(/\\/g, "/");

/** Parse "95%" / "95" into a number; anything else is an absent setting. */
const parsePercent = value => {
  const m = /^(\d+(?:\.\d+)?)\s*%?$/.exec(String(value).trim());
  return m ? Number(m[1]) : null;
};

/** Strip the quotes codecov.yaml uses around glob strings. */
const unquote = value => value.replace(/^["']|["']$/g, "");

/**
 * Read the small slice of codecov.yaml this gate needs: coverage.ignore and
 * coverage.status.project.default.target/threshold. An indentation stack
 * keeps "bundle_analysis.status.project.default" from being mistaken for the
 * coverage status (it also has a project/default/target triple).
 */
const parseCodecovConfig = text => {
  const stack = [];
  const out = { target: null, threshold: null, ignore: [] };
  let ignoreIndent = -1;
  for (const raw of String(text).split(/\r?\n/)) {
    if (!raw.trim() || raw.trim().startsWith("#")) continue;
    const indent = raw.match(/^\s*/)[0].length;
    const trimmed = raw.trim();
    if (trimmed.startsWith("- ") && ignoreIndent >= 0 && indent > ignoreIndent) {
      out.ignore.push(unquote(trimmed.slice(2).trim()));
      continue;
    }
    ignoreIndent = -1;
    const m = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(trimmed);
    if (!m) continue;
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
    stack.push({ indent, key: m[1] });
    const at = stack.map(item => item.key).join(".");
    if (at === "coverage.status.project.default.target") {
      out.target = parsePercent(m[2]);
    } else if (at === "coverage.status.project.default.threshold") {
      out.threshold = parsePercent(m[2]);
    } else if (at === "coverage.ignore") {
      ignoreIndent = indent;
    }
  }
  return out;
};

/** Translate one codecov glob (** spans directories, * does not) to a regex. */
const globToRegExp = pattern => {
  const chars = [...slash(pattern)];
  const special = `.+^$()|[]${String.fromCharCode(92)}`;
  let body = "";
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    if (c === "*" && chars[i + 1] === "*") {
      body += ".*";
      i++;
    } else if (c === "*") {
      body += "[^/]*";
    } else if (special.includes(c)) {
      body += String.fromCharCode(92) + c;
    } else {
      body += c;
    }
  }
  return new RegExp(`^${body}$`);
};

/** Merge reports by file; covered wins where two sides report the same line. */
const mergeCoverage = maps => {
  const merged = new Map();
  for (const map of maps) {
    for (const [file, entry] of map) {
      const key = slash(file);
      const current = merged.get(key);
      if (!current) {
        merged.set(key, {
          lines: new Map(entry.lines),
          partials: [...(entry.partials ?? [])],
        });
        continue;
      }
      for (const [line, state] of entry.lines) {
        if (state === "covered" || !current.lines.has(line)) {
          current.lines.set(line, state);
        }
      }
      current.partials.push(...(entry.partials ?? []));
    }
  }
  return merged;
};

/** codecov rounds down to precision 2. */
const roundPct = value => Math.floor(value * 100) / 100;

/** Round a signed delta toward zero so -0.005 never prints as "-0". */
const roundDelta = value =>
  (value >= 0 ? Math.floor(value * 100) : Math.ceil(value * 100)) / 100;

/**
 * codecov passes at the target, and also within threshold percentage points
 * below it. The floor is target - threshold; below that the status is FAIL.
 */
const statusFor = (pct, target, threshold) => {
  if (pct >= target) return { ok: true, reason: "target met" };
  if (pct >= target - threshold) return { ok: true, reason: "within threshold" };
  return { ok: false, reason: "below floor" };
};

/**
 * Total line coverage for the merged, ignore-filtered reports.
 * @param {{
 *   maps?: Map<string, { lines: Map<number, string>, partials: unknown[] }>[],
 *   config?: { target?: number, threshold?: number, ignore?: string[] },
 *   files?: string[],
 * }} [options]
 */
const computeProject = ({ maps = [], config = {}, files = [] } = {}) => {
  const target = Number.isFinite(config.target) ? config.target : FALLBACK_TARGET;
  const threshold = Number.isFinite(config.threshold)
    ? config.threshold
    : FALLBACK_THRESHOLD;
  const ignore = config.ignore ?? [];
  const merged = mergeCoverage(maps);
  let covered = 0;
  let total = 0;
  const ignored = [];
  for (const [file, entry] of merged) {
    if (ignore.some(pattern => globToRegExp(pattern).test(file))) {
      ignored.push(file);
      continue;
    }
    for (const state of entry.lines.values()) {
      total++;
      if (state === "covered") covered++;
    }
  }
  const pct = total > 0 ? roundPct((covered / total) * 100) : 0;
  const floor = target - threshold;
  return {
    covered,
    total,
    pct,
    target,
    threshold,
    floor,
    delta: roundDelta(pct - target),
    toFloor: roundDelta(pct - floor),
    status: statusFor(pct, target, threshold),
    ignored,
    files,
  };
};

/** Human-readable verdict — delta is to target, margin is to the floor. */
const formatReport = (result, files = result.files) => {
  const { pct, covered, total, target, threshold, floor, delta, toFloor, status } =
    result;
  const verdict = status.ok ? "PASS" : "FAIL";
  return [
    `[project-coverage] ${pct.toFixed(2)}% (${covered}/${total} lines) — ${verdict} (${
      status.reason
    })`,
    `[project-coverage] target ${target}%, threshold ${threshold}pp → pass floor ${
      floor
    }%; ${delta >= 0 ? "+" : ""}${delta.toFixed(2)}pp vs target, ${
      toFloor >= 0 ? "+" : ""
    }${toFloor.toFixed(2)}pp vs floor`,
    `[project-coverage] reports: ${files.length ? files.join(", ") : "none"}; ignored ${
      result.ignored.length
    } file(s)`,
  ];
};

/** CLI options, all injectable so the boundary cases stay off the real disk. */
const parseArgs = argv => {
  const opts = {
    config: DEFAULT_CONFIG,
    js: null,
    py: DEFAULT_PY,
    cwd: process.cwd(),
    target: null,
    threshold: null,
    help: false,
  };
  for (const arg of argv) {
    if (arg === "--help" || arg === "-h") {
      opts.help = true;
      continue;
    }
    const m = /^--([\w-]+)(?:=(.*))?$/.exec(arg);
    if (!m) throw new Error(`unknown option ${arg}`);
    const [, name, value] = m;
    if (!["config", "js", "py", "cwd", "target", "threshold"].includes(name)) {
      throw new Error(`unknown option --${name}`);
    }
    if (value === undefined) throw new Error(`--${name} needs a value`);
    if (name === "config") opts.config = value;
    else if (name === "js") opts.js = value;
    else if (name === "py") opts.py = value;
    else if (name === "cwd") opts.cwd = value;
    else if (name === "target") opts.target = parsePercent(value);
    else if (name === "threshold") opts.threshold = parsePercent(value);
  }
  return opts;
};

const loadJs = (report, cwd, readFile) => {
  const text = readFile(path.resolve(cwd, report), "utf8");
  return report.endsWith(".json")
    ? parseIstanbul(JSON.parse(text), cwd)
    : parseLcov(text, cwd);
};

const loadPy = (report, cwd, readFile) =>
  parseCobertura(readFile(path.resolve(cwd, report), "utf8"), cwd);

/** Compute the verdict; exit 0 PASS, 1 FAIL, 2 missing config/reports. */
const main = (opts = parseArgs(process.argv.slice(2)), deps = {}) => {
  const log = deps.log ?? console.log;
  const readFile = deps.readFile ?? fs.readFileSync;
  const exists = deps.exists ?? (p => fs.existsSync(p));
  if (opts.help) {
    log(
      "[project-coverage] usage: node script/check/project-coverage.mjs [--config=<yaml>] [--js=<report>] [--py=<coverage.xml>] [--cwd=<root>] [--target=<pct>] [--threshold=<pct>]",
    );
    return 0;
  }
  if (!exists(path.resolve(opts.cwd, opts.config))) {
    log(`[project-coverage] config not found: ${opts.config}`);
    return 2;
  }
  const config = parseCodecovConfig(
    readFile(path.resolve(opts.cwd, opts.config), "utf8"),
  );
  if (opts.target !== null) config.target = opts.target;
  if (opts.threshold !== null) config.threshold = opts.threshold;
  const candidates = opts.js ? [opts.js] : DEFAULT_JS;
  const js = candidates.find(report => exists(path.resolve(opts.cwd, report))) ?? null;
  const py = opts.py && exists(path.resolve(opts.cwd, opts.py)) ? opts.py : null;
  if (!js && !py) {
    log(
      "[project-coverage] no coverage report found; run make test or npx vitest run --coverage first",
    );
    return 2;
  }
  const maps = [];
  const used = [];
  if (js) {
    maps.push(loadJs(js, opts.cwd, readFile));
    used.push(js);
  }
  if (py) {
    maps.push(loadPy(py, opts.cwd, readFile));
    used.push(py);
  }
  if (used.length < 2) {
    log(
      `[project-coverage] partial scope — ${
        js ? "Python" : "JS"
      } report missing; total may differ from codecov`,
    );
  }
  const result = computeProject({ maps, config, files: used });
  for (const line of formatReport(result, used)) log(line);
  return result.status.ok ? 0 : 1;
};

// unreachable: the CLI entry runs only when Node executes this file directly;
// every branch inside main() is already driven through its injectable args.
/* v8 ignore next 2 */
if (process.argv[1] && process.argv[1].endsWith("project-coverage.mjs")) {
  process.exitCode = main();
}

export {
  FALLBACK_TARGET,
  FALLBACK_THRESHOLD,
  computeProject,
  formatReport,
  globToRegExp,
  main,
  mergeCoverage,
  parseArgs,
  parseCodecovConfig,
  parsePercent,
  roundDelta,
  roundPct,
  statusFor,
};
