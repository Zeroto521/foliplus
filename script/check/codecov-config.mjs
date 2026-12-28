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
// codecov.yaml is the only source: a missing status key throws in requireCodecovConfig.

/** Parse "95%" / "95" into a number; anything else is an absent setting. */
const parsePercent = value => {
  const m = /^(\d+(?:\.\d+)?)\s*%?$/.exec(String(value).trim());
  return m ? Number(m[1]) : null;
};

/** Strip the quotes codecov.yaml uses around glob strings. */
const unquote = value => value.replace(/^["']|["']$/g, "");

const parseCodecovConfig = text => {
  const stack = [];
  const out = {
    projectTarget: null,
    projectThreshold: null,
    patchTarget: null,
    ignore: [],
  };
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
      out.projectTarget = parsePercent(m[2]);
    } else if (at === "coverage.status.project.default.threshold") {
      out.projectThreshold = parsePercent(m[2]);
    } else if (at === "coverage.status.patch.default.target") {
      out.patchTarget = parsePercent(m[2]);
    } else if (at === "coverage.ignore") {
      ignoreIndent = indent;
    }
  }
  return out;
};

/** The parsed status, or a throw: codecov.yaml must carry every key the
 *  mirrors score against, so a fallback constant can never disagree with it. */
const requireCodecovConfig = text => {
  const config = parseCodecovConfig(text);
  const missing = [
    ["coverage.status.project.default.target", config.projectTarget],
    ["coverage.status.project.default.threshold", config.projectThreshold],
    ["coverage.status.patch.default.target", config.patchTarget],
  ]
    .filter(([, value]) => value === null)
    .map(([key]) => key);
  if (missing.length) {
    throw new Error(`codecov.yaml is missing: ${missing.join(", ")}`);
  }
  return config;
};

export {
  DEFAULT_CONFIG,
  parseCodecovConfig,
  requireCodecovConfig,
  parsePercent,
  unquote,
};
