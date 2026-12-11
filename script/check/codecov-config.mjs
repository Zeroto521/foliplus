// script/check/codecov-config — one reader for codecov.yaml's coverage status, so the project and patch mirrors cannot disagree
/**
 * Both local coverage mirrors score against codecov.yaml, so both read it
 * here. The patch mirror must not import project-coverage for this: project
 * already imports patch-coverage for the report parsers, and the reverse edge
 * would make an ESM cycle.
 *
 * Only the slice the mirrors need is read: coverage.ignore and
 * coverage.status.{project,patch}.default.target plus the project threshold.
 * An indentation stack keeps bundle_analysis's identical project/patch/target
 * triples from being mistaken for coverage status.
 */
const DEFAULT_CONFIG = "codecov.yaml";
const FALLBACK_TARGET = 95;
const FALLBACK_THRESHOLD = 2;
const FALLBACK_PATCH_TARGET = 95;

/** Parse "95%" / "95" into a number; anything else is an absent setting. */
const parsePercent = value => {
  const m = /^(\d+(?:\.\d+)?)\s*%?$/.exec(String(value).trim());
  return m ? Number(m[1]) : null;
};

/** Strip the quotes codecov.yaml uses around glob strings. */
const unquote = value => value.replace(/^["']|["']$/g, "");

const parseCodecovConfig = text => {
  const stack = [];
  const out = { target: null, threshold: null, patch: null, ignore: [] };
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
    } else if (at === "coverage.status.patch.default.target") {
      out.patch = parsePercent(m[2]);
    } else if (at === "coverage.ignore") {
      ignoreIndent = indent;
    }
  }
  return out;
};

export {
  DEFAULT_CONFIG,
  FALLBACK_PATCH_TARGET,
  FALLBACK_TARGET,
  FALLBACK_THRESHOLD,
  parseCodecovConfig,
  parsePercent,
  unquote,
};
