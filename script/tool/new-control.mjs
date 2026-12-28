#!/usr/bin/env node
// script/tool/new-control — scaffolds a control and patches every registration point, so a new control cannot be half-wired
/**
 * Scaffold a new foliplus control and patch every registration point.
 *
 * Creates the dual-stack skeleton (Python + TS + CSS + locale + minimal test)
 * and updates the registries a control must appear in. Pure helpers are
 * exported for unit tests; the CLI entry is guarded so importing the module
 * has no side effects.
 *
 * Usage:
 *   node script/tool/new-control.mjs FooControl --description="..." --position=topleft --icon=⚙
 *   npm run new-control -- FooControl
 *
 * Registration points (auto-patched):
 *   foliplus/__init__.py, doc/source/api.rst, README.md,
 *   test/python/guard/test_locale.py
 * Auto-derived (no patch): core/lifecycle/componentRegistry.ts (from the
 * Python schema dump), test_build.py COMPONENTS, vitest index.ts glob.
 */
import { help, parseArgs as parseArgsCore, runCli } from "../args.mjs";
import { repoRoot } from "../build/build-path.mjs";
import { FAIL, OK } from "../build/glyph.mjs";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";

const ROOT = repoRoot(import.meta.url);

const CLI_SPEC = {
  help: { type: "bool", short: "h", desc: "Show this help" },
  root: {
    type: "string",
    default: ROOT,
    desc: "Project root directory",
  },
  description: {
    type: "string",
    default: "",
    desc: "One-line control description (README + docstring)",
  },
  position: {
    type: "string",
    default: "topleft",
    desc: "Default Leaflet control position",
  },
  icon: {
    type: "string",
    default: "🧩",
    desc: "README table emoji for this control",
  },
  force: { type: "bool", desc: "Overwrite existing skeleton files" },
};

/** Leaflet control positions accepted by BaseControl. */
const POSITIONS = new Set(["topleft", "topright", "bottomleft", "bottomright"]);

/** PascalCase name ending in Control. */
const isValidControlName = name => /^[A-Z][A-Za-z0-9]*Control$/.test(name);

/** Strip the Control suffix and kebab-case the remainder (ScaleControl → scale). */
const controlSlug = name =>
  name
    .replace(/Control$/, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase();

/**
 * Split argv into positionals and flag tokens. args.mjs only understands
 * flags, so the control name rides as a bare positional. Flag values that
 * do not start with `-` stay attached to their flag.
 */
const splitArgv = (argv, spec = CLI_SPEC) => {
  const positional = [];
  const flagTokens = [];
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (!t.startsWith("-")) {
      if (!flagTokens.includes(t)) positional.push(t);
      continue;
    }
    flagTokens.push(t);
    const eq = t.indexOf("=");
    const bare = t.replace(/^--?/, "").split("=")[0];
    const meta = spec[bare];
    const isBool = meta?.type === "bool" || t === "-h" || t === "--help";
    if (eq === -1 && !isBool && i + 1 < argv.length && !argv[i + 1].startsWith("-")) {
      flagTokens.push(argv[++i]);
    }
  }
  return { positional, flagTokens };
};

/**
 * Parse CLI argv (positional name + flags) into one options object.
 * Mirrors bundle-size-check's parseArgs wrapper.
 */
const parseNewControlArgs = (argv = process.argv.slice(2), spec = CLI_SPEC) => {
  const { positional, flagTokens } = splitArgv(argv, spec);
  const raw = parseArgsCore(flagTokens, spec);
  return { ...raw, name: positional[0] ?? null };
};

/**
 * Insert a line into a marker-delimited list, keeping alphabetical order when
 * the existing keys sort ahead of the new one.
 */
const insertSortedLine = (text, block, line) => {
  // Compare whole trimmed lines: a substring hit (a comment, a longer name)
  // is not an existing entry and must not suppress the insertion.
  if (text.split("\n").some(l => l.trim() === line.trim())) return text;
  const lines = text.split("\n");
  const start = lines.findIndex(l => l.trim() === block.start);
  if (start < 0) throw new Error(`marker not found: ${block.start}`);
  let end = start + 1;
  while (end < lines.length && !lines[end].includes(block.end)) end++;
  if (end >= lines.length) throw new Error(`end marker not found: ${block.end}`);

  const body = lines.slice(start + 1, end);
  const indent = (body.find(l => l.trim()) ?? "  ").match(/^\s*/)?.[0] ?? "  ";
  const newLine = indent + line;
  let insertAt = end;
  for (let i = start + 1; i < end; i++) {
    const cur = lines[i].trim();
    if (!cur || cur.startsWith("#") || cur.startsWith("//")) continue;
    const curKey = cur.replace(/^["'{\s]+/, "").split(/[:"'\s]/)[0];
    const newKey = line.replace(/^["'{\s]+/, "").split(/[:"'\s]/)[0];
    if (curKey.localeCompare(newKey) > 0) {
      insertAt = i;
      break;
    }
  }
  lines.splice(insertAt, 0, newLine);
  return lines.join("\n");
};

/**
 * Parse the `__all__` body into entry names. Only the canonical `"Name",` line
 * is rewritten: anything else (inline comment, single quotes) would be mangled
 * by the re-emit, so it is an error and the scaffold rolls back.
 */
const parseAllEntries = body => {
  const items = [];
  for (const raw of body.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const entry = line.match(/^"([^"]+)",$/);
    if (!entry) {
      throw new Error(
        `foliplus/__init__.py: unrecognized __all__ entry ${JSON.stringify(line)}`,
      );
    }
    items.push(entry[1]);
  }
  return items;
};

/**
 * Ensure `from .Name import Name` and its sorted `__all__` entry together.
 * A missing anchor is an error, never a silent no-op: leaving one of the pair
 * behind produces a half-wired `__init__.py`.
 */
const patchInitPy = (text, name) => {
  const importLine = `from .control.${name} import ${name}`;
  const importAnchor = /(from \.BaseControl import BaseControl\n)/;
  const allBlock = /(__all__ = \[\n)([\s\S]*?)(\n\])/;
  const allMatch = text.match(allBlock);
  const items = allMatch ? parseAllEntries(allMatch[2]) : [];
  const hasImport = text.includes(importLine);
  const hasAll = items.includes(name);
  if (hasImport && hasAll) return text;

  let out = text;
  if (!hasImport) {
    if (!importAnchor.test(out)) {
      throw new Error(
        'foliplus/__init__.py: import anchor "from .BaseControl import BaseControl" not found',
      );
    }
    out = out.replace(importAnchor, `$1${importLine}\n`);
  }
  if (!hasAll) {
    if (!allMatch) throw new Error("foliplus/__init__.py: __all__ block not found");
    items.push(name);
    items.sort();
    out = out.replace(
      allBlock,
      (_m, head, _body, tail) => head + items.map(i => `    "${i}",`).join("\n") + tail,
    );
  }
  return out;
};

/** Add the control to the api.rst autosummary list. */
const patchApiRst = (text, name) => {
  if (new RegExp(`^\\s+${name}\\s*$`, "m").test(text)) return text;
  return insertSortedLine(text, { start: ".. autosummary::", end: "locale" }, name);
};

/** Append a features-table row after the last `**…Control**` row. */
const patchReadme = (text, name, description, icon = "🧩") => {
  if (text.includes(`**${name}**`)) return text;
  const lines = text.split("\n");
  let last = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/\|.*\*\*[A-Za-z]+Control\*\*/.test(lines[i])) last = i;
  }
  if (last < 0) throw new Error("README control table not found");
  const cell1 = `${icon} **${name}**`.padEnd(24);
  const cell2 = ` ${description}`.padEnd(84);
  lines.splice(last + 1, 0, `| ${cell1}|${cell2}|`);
  return lines.join("\n");
};

/** Seed `{Name}.title` into `_JS_USED_KEYS`. */
const patchLocaleKeys = (text, name, key = `${name}.title`) => {
  if (text.includes(`"${key}"`)) return text;
  const marker = `    # ${name}\n    "${key}",\n`;
  const idx = text.indexOf("_JS_USED_KEYS = {");
  if (idx < 0) throw new Error("_JS_USED_KEYS not found");
  const close = text.indexOf("\n}\n", idx);
  if (close < 0) throw new Error("_JS_USED_KEYS closing brace not found");
  return text.slice(0, close + 1) + marker + text.slice(close + 1);
};

/** Add `${name}` to the locale-key scanner's CONTROL_NAMES list (alphabetical). */
const patchScannerControls = (text, name) => {
  if (text.includes(`  "${name}",`)) return text;
  const start = text.indexOf("const CONTROL_NAMES = [");
  if (start < 0) throw new Error("CONTROL_NAMES list not found");
  const end = text.indexOf("];", start);
  if (end < 0) throw new Error("CONTROL_NAMES closing bracket not found");
  const lines = text.slice(start, end).split("\n");
  let insertAt = lines.length - 1;
  for (let i = 0; i < lines.length; i++) {
    const cur = lines[i].trim().replace(/",$/, "").replace(/^"/, "");
    if (cur && cur !== "const CONTROL_NAMES = [" && cur > name) {
      insertAt = i;
      break;
    }
  }
  lines.splice(insertAt, 0, `  "${name}",`);
  return text.slice(0, start) + lines.join("\n") + text.slice(end);
};

/** Build every skeleton file path → content pair for a control. */
const buildSkeleton = ({ name, description, position, icon = "🧩" }) => {
  const slug = controlSlug(name);
  const cssClass = `foliplus-${slug}-ctrl`;
  const localeKey = `${name}.title`;
  const files = new Map();

  files.set(
    `foliplus/control/${name}.py`,
    `from __future__ import annotations

from ._typing import Position
from .BaseControl import BaseControl
from .locale import LocaleConfig


class ${name}(BaseControl):
    """${description}

    Parameters
    ----------
    position : str, default "${position}"
        One of "topleft", "topright", "bottomleft", "bottomright".

    locale : str or LocaleConfig, optional
        Language code ("en", "zh") or a LocaleConfig instance.
        Defaults to auto-detection, falling back to English.

    Examples
    --------
    >>> import folium
    >>> from foliplus import ${name}
    >>> m = folium.Map()
    >>> ${name}().add_to(m)
    """

    _config_fields = ()

    def __init__(
        self,
        *,
        position: Position = "${position}",
        locale: str | LocaleConfig | None = None,
    ):
        super().__init__(position=position, locale=locale)
        self._template = self._get_template()
`,
  );

  // Import order matches .prettierrc.cjs: #core → #foliplus → #common.
  files.set(
    `foliplus/js/control/${name}/index.ts`,
    `import { createControlEnv } from "#core/lifecycle/index.js";
import { BaseControl } from "#foliplus/BaseControl.js";
import { createScopedTranslator } from "#platform/locale.js";

// ==================== Runtime Guard ====================
createControlEnv(CONFIG);
const T = createScopedTranslator(CONFIG);

// ==================== Control Definition ====================
class ${name} extends BaseControl {
  buildDOM() {
    const root = L.DomUtil.create("div", "leaflet-control ${cssClass}");
    root.textContent = T("title");
    return root;
  }
}

new ${name}({ position: CONFIG.position }).addTo(map);
`,
  );

  // Tokens must exist in css/common/token.css — never invent new ones here.
  files.set(
    `foliplus/css/control/${name}.css`,
    `.${cssClass} {
  padding: var(--foliplus-space-sm) var(--foliplus-space-md);
  background: var(--foliplus-ctrl-bg);
  color: var(--foliplus-text-primary);
  border: var(--foliplus-border-thin) solid var(--foliplus-divider-color);
  border-radius: var(--foliplus-radius-lg);
  font-size: var(--foliplus-font-size-sm);
}
`,
  );

  // No language header: a table takes its language from the filename
  // (foliplus/locale/__init__._language_of), and locale.name / locale.code are
  // not written into the built-in tables at all.
  for (const code of ["en", "zh"]) {
    files.set(
      `foliplus/locale/${name}.${code}.json`,
      `${JSON.stringify({ [localeKey]: description }, null, 2)}\n`,
    );
  }

  files.set(
    `test/python/control/${name}/test_${name}.py`,
    `"""Tests for ${name}."""

from __future__ import annotations

from conftest import render

from foliplus import ${name}


class Test${name}Python:
    def test_name(self):
        assert ${name}().__class__.__name__ == "${name}"

    def test_default_position(self):
        assert ${name}().position == "${position}"


class Test${name}Rendering:
    def test_default_params(self):
        html = render(${name}())
        assert "${name}" in html
`,
  );

  return { files, slug, cssClass, localeKey, icon };
};

/**
 * Write skeleton files and patch every registration point under `root`.
 * Returns { created, patched, skipped } of repo-relative paths.
 */
const scaffoldControl = (opts, root = ROOT) => {
  const name = opts.name;
  const description = opts.description || `${name} for foliplus maps.`;
  const position = opts.position ?? "topleft";
  const icon = opts.icon ?? "🧩";
  const force = Boolean(opts.force);
  const { files } = buildSkeleton({ name, description, position, icon });

  const abs = (...parts) => resolve(root, ...parts);
  const rel = path => relative(root, path).replace(/\\/g, "/");

  const created = [];
  const patched = [];
  const skipped = [];
  // Write journal: every touched file with its previous content (null = new),
  // so a failed run restores the tree instead of leaving it half-wired.
  const journal = [];
  // No dedupe: a path touched twice restores in reverse order (second entry
  // first), so the original content still wins.
  const remember = path => {
    journal.push({
      path,
      previous: existsSync(path) ? readFileSync(path, "utf-8") : null,
    });
  };
  const rollback = () => {
    for (const { path, previous } of journal.reverse()) {
      try {
        if (previous === null) rmSync(path, { force: true });
        else writeFileSync(path, previous, "utf-8");
      } catch (err) {
        // Best effort: keep restoring the rest, never mask the original error.
        /* v8 ignore next -- defensive: a restore write only fails on an I/O error, which no test can induce without mocking fs */
        console.error(`${FAIL} rollback failed: ${rel(path)} (${err.message})`);
      }
    }
  };

  const writeIfAbsent = (path, content) => {
    if (existsSync(path) && !force) {
      skipped.push(rel(path));
      return false;
    }
    remember(path);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content, "utf-8");
    created.push(rel(path));
    return true;
  };

  const patchFile = (path, mutator) => {
    const raw = readFileSync(path, "utf-8");
    const eol = raw.includes("\r\n") ? "\r\n" : "\n";
    const before = raw.replace(/\r\n/g, "\n");
    let after;
    try {
      after = mutator(before);
    } catch (err) {
      console.error(`${FAIL} patch failed: ${rel(path)}`);
      throw err;
    }
    if (after === before) {
      // Mutators only no-op when their target state is already complete. A
      // no-op with the name absent means an anchor was missed: fail loud.
      /* v8 ignore next 4 -- unreachable: every mutator's no-op implies the name is present (each contract is pinned above) */
      if (!before.includes(name)) {
        throw new Error(
          `${rel(path)}: patch made no change and "${name}" is absent (missing anchor?)`,
        );
      }
      skipped.push(`${rel(path)} (already present)`);
      return;
    }
    remember(path);
    writeFileSync(path, after.replace(/\n/g, eol), "utf-8");
    patched.push(rel(path));
  };

  try {
    for (const [relPath, content] of files) {
      writeIfAbsent(abs(...relPath.split("/")), content);
    }

    patchFile(abs("foliplus", "__init__.py"), t => patchInitPy(t, name));
    patchFile(abs("doc", "source", "api.rst"), t => patchApiRst(t, name));
    patchFile(abs("README.md"), t => patchReadme(t, name, description, icon));
    patchFile(abs("script", "check", "scan-locale-key.mjs"), t =>
      patchScannerControls(t, name),
    );
    // test_build.py derives COMPONENTS from the package — no patch needed.
    // vitest.config.mjs excludes foliplus/js/*/index.ts by glob — no patch needed.
    // test_locale.py derives _JS_USED_KEYS dynamically (_scan_js_keys) — a new
    // control's T("title") is picked up automatically once scan-locale-key.mjs
    // lists it in CONTROL_NAMES; no literal set to patch (removed on main).
  } catch (err) {
    rollback();
    throw err;
  }

  return { created, patched, skipped, name, description, position, icon };
};

/** Pretty-print a scaffoldControl result. */
const report = result => {
  const { created, patched, skipped, name } = result;
  console.log(`${OK} scaffolded ${name}\n`);
  if (created.length) {
    console.log("Created:");
    for (const f of created) console.log(`  + ${f}`);
  }
  if (patched.length) {
    console.log("\nPatched:");
    for (const f of patched) console.log(`  ~ ${f}`);
  }
  if (skipped.length) {
    console.log("\nSkipped (already present):");
    for (const f of skipped) console.log(`  · ${f}`);
  }
  console.log(`
Manual next steps:
  1. Implement buildDOM() / __init__ kwargs / _config_fields as needed
  2. Add real locale strings to foliplus/locale/${name}.{en,zh}.json
     (test_locale.py derives _JS_USED_KEYS dynamically via scan-locale-key.mjs)
  3. Regenerate the JSON-derived artifacts (the roster and the CONFIG schema):
     python -m foliplus._config_schema --out foliplus/.build/js/config-schema.json
     node script/build/emit-config-schema.mjs --json foliplus/.build/js/config-schema.json
     node script/build/emit-component-registry.mjs --json foliplus/.build/js/config-schema.json
  4. If the control participates in mode locking or EventBus, give it a role in
     MODE_ROLE (foliplus/js/core/lifecycle/component.ts) and register its
     events in foliplus/js/core/event/const.ts
  5. If the control exposes a typed CONFIG shape, extend foliplus/js/type/global.d.ts
  6. Run: make build-js-dev && make test-python && npm test
`);
};

export {
  POSITIONS,
  CLI_SPEC,
  buildSkeleton,
  controlSlug,
  insertSortedLine,
  isValidControlName,
  main,
  parseNewControlArgs,
  patchApiRst,
  patchInitPy,
  patchLocaleKeys,
  patchReadme,
  report,
  scaffoldControl,
  splitArgv,
};

/** CLI entry: parse argv, validate, scaffold, and report. Exported so tests
 *  can drive the exact CLI flow with an injected argv instead of spawning a
 *  process. */
const main = (argv = process.argv.slice(2)) => {
  const opts = parseNewControlArgs(argv);
  if (opts.help) {
    console.log(help(CLI_SPEC));
    console.log(`
Example:
  node script/tool/new-control.mjs FooControl --description="Foo the map" --icon=🧪`);
    return 0;
  }
  if (!opts.name || opts.errors.length) {
    if (opts.errors.length) console.error(opts.errors.join("\n"));
    console.error("Usage: node script/tool/new-control.mjs <NameControl> [options]");
    console.error(help(CLI_SPEC));
    return 1;
  }
  if (!isValidControlName(opts.name)) {
    console.error(
      `${FAIL} name must be PascalCase ending in Control (got "${opts.name}")`,
    );
    return 1;
  }
  if (!POSITIONS.has(opts.position)) {
    console.error(
      `${FAIL} --position must be one of ${[...POSITIONS].join(", ")} (got "${opts.position}")`,
    );
    return 1;
  }
  try {
    report(scaffoldControl(opts, resolve(opts.root)));
  } catch (err) {
    console.error(`${FAIL} scaffold failed: ${err.message}`);
    return 1;
  }
};

// CLI entry point: `node script/tool/new-control.mjs <NameControl> [options]`.
// Guarded so importing this module (for tests) has no side effects.
runCli(main, import.meta.url);
