import { stripComments, walkFiles } from "./shared/source-scan.js";
// test/js/script/check/vocabulary — guard that LayerRole is the single word for the
// overlay/base grouping, with no `section` middle-layer.
//
// The user rule is "no section, one word role": a `section` identifier anywhere in
// foliplus/js or test/js is a regression toward the old vocabulary. Comments and
// CSS-class string literals are exempt (they are panel chrome or historical prose),
// as are RFC references and the persisted-record prose in persistence.ts.
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = process.cwd();

// Identifiers that are NOT LayerRole section vocabulary (panel chrome / other concepts).
const ALLOWED_WORDS = new Set([
  "sectionDivider", // panel/form divider CSS class
  "SECTION_BLOCK", // heatmap section-block CSS class
  "SECTION_BLOCK_LAST",
  "STYLE_LABEL_SECTION", // style panel label section header CSS class
  "SECTION_DIVIDER", // panelClassName section-divider CSS class
  "sections", // legacy persisted v1 shape (legacy pre-rename shape)
  "isIntersectionTypeNode", // TypeScript compiler API name, not a foliplus identifier
]);

// Files/dirs exempt from the scan (documentation, history, locale).
const EXEMPT_DIRS = new Set(["node_modules", ".git", "dist", "coverage", ".agents"]);
// The guard must not scan itself: its own regex literals and string-stripping
// patterns leave a mangled `section` token after the crude comment/string strip.
const EXEMPT_FILES = new Set(["test/js/guard/vocabulary.test.ts"]);

function codeLines(src: string): string {
  // Strip comments and string literals crudely so only identifiers remain.
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\n]*/g, "")
    .replace(/"([^"\\]|\\.)*"/g, '""')
    .replace(/'([^'\\]|\\.)*'/g, "''")
    .replace(/`[\s\S]*?`/g, "");
}

function collectWords(src: string): string[] {
  const cssClassLine = /foliplus-[a-z-]*s[e]ction[a-z-]*/;
  const srcLines = src.split("\n").filter(l => !cssClassLine.test(l));
  const body = codeLines(srcLines.join("\n"));
  const words = body.match(/\b[A-Za-z_][A-Za-z0-9_]*\b/g) ?? [];
  return words.filter(w => /[Ss]ection/.test(w) && !ALLOWED_WORDS.has(w));
}

describe("vocabulary guard: no section middle-layer", () => {
  it("scans the tree for section identifiers", () => {
    const hits: string[] = [];
    const roots = [join(REPO_ROOT, "foliplus", "js"), join(REPO_ROOT, "test", "js")];
    for (const root of roots) {
      for (const file of walkFiles(root, {
        skip: EXEMPT_DIRS,
        extensions: [".ts", ".js"],
      })) {
        const rel = relative(REPO_ROOT, file).replace(/\\/g, "/");
        if (EXEMPT_FILES.has(rel)) continue;
        const src = readFileSync(file, "utf8");
        const words = collectWords(src);
        if (words.length > 0) {
          hits.push(`${rel}: ${[...new Set(words)].join(", ")}`);
        }
      }
    }
    expect(hits).toEqual([]);
  });

  it("whitelist drift fails loudly", () => {
    // Every whitelisted word must actually occur in the scanned tree's raw
    // source. A whitelist entry that masks no occurrence is drift: it lets
    // the guard silently swallow a real regression, or is a stale entry that
    // should be removed. Adding a bogus entry to ALLOWED_WORDS fails this
    // loudly instead of passing silently.
    const roots = [join(REPO_ROOT, "foliplus", "js"), join(REPO_ROOT, "test", "js")];
    const seen = new Set<string>();
    for (const root of roots) {
      for (const file of walkFiles(root, {
        skip: EXEMPT_DIRS,
        extensions: [".ts", ".js"],
      })) {
        const rel = relative(REPO_ROOT, file).replace(/\\/g, "/");
        if (EXEMPT_FILES.has(rel)) continue;
        const src = readFileSync(file, "utf8");
        for (const w of ALLOWED_WORDS) {
          if (new RegExp(`\\b${w}\\b`).test(src)) seen.add(w);
        }
      }
    }
    const missing = [...ALLOWED_WORDS].filter(w => !seen.has(w));
    expect(
      missing,
      `whitelist entries masking no source occurrence (drift): ${missing.join(", ")}`,
    ).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Three-way vocabulary guard: role / folder / group / container
//
// The user split (2026-11-23) is: role = overlay/base grouping, folder = a
// user-created group inside a role, group = a Leaflet layer group shown as one
// row, and container = a DOM node or the map's own container ONLY. A
// "container" identifier that means a layer group is a regression toward the
// pre-rename vocabulary, exactly like a stray "section" above.
//
// The guard bans the identifier SHAPES that only ever mean a layer group
// (ContainerLike, isContainerNode, isContainerLayer, isContainerDrag, ...). DOM
// and map container names (uiContainer, getContainer, _container, containerId,
// latLngToContainerPoint, ...) carry different shapes and are unaffected, so no
// allow-list is needed — a false positive here means the new name really does
// read as a layer group and should be renamed.
// ---------------------------------------------------------------------------
const BANNED_CONTAINER_SHAPES: RegExp[] = [
  /\bContainerLike\b/,
  /\bisContainer[A-Z][a-zA-Z]*\b/,
  /\bContainerNode\b/,
  /\bContainerLayer\b/,
  /\bContainerRow\b/,
];

// A makeContainer is a layer-group fixture factory ONLY when it does not build
// an HTMLElement. FullscreenControl and focus tests legitimately name a DOM
// container factory makeContainer (returns HTMLElement), which is the allowed
// container meaning. A layer-group makeContainer takes a children list and
// returns an object with eachLayer/_layers, so those signatures fail here.
function containerViolations(src: string): string[] {
  const hits: string[] = [];
  for (const shape of BANNED_CONTAINER_SHAPES) {
    if (shape.test(src)) hits.push(shape.source);
  }
  // Heuristic, not exhaustive: a makeContainer is a layer-group fixture factory
  // ONLY when it does not build an HTMLElement. FullscreenControl and focus tests
  // legitimately name a DOM container factory makeContainer (returns
  // HTMLElement), which is the allowed container meaning. A layer-group
  // makeContainer takes a children list and returns an object with
  // eachLayer/_layers, so those signatures fail here. Matches both the arrow
  // (const makeContainer = ...) and function (function makeContainer(...) {...})
  // declaration styles; a factory declared some other way is not caught — this
  // guard narrows the common cases, it does not prove absence.
  const declPattern =
    /(?:const makeContainer\s*=\s*|function makeContainer\s*)\(([^)]*)\)[^\n]*/g;
  let m: RegExpExecArray | null;
  while ((m = declPattern.exec(src)) !== null) {
    const params = m[1];
    const tail = src.slice(m.index, m.index + 400);
    const isDomFactory =
      /HTMLElement/.test(m[0]) || /document\.createElement/.test(tail);
    const isGroupFactory =
      /children/.test(params) || /eachLayer/.test(tail) || /_layers/.test(tail);
    if (isGroupFactory && !isDomFactory) {
      hits.push(`makeContainer (layer-group factory, params: ${params.trim()})`);
    }
  }
  return hits;
}

describe("vocabulary guard: no layer-group 'container' identifiers", () => {
  it("scans the tree for container identifiers that mean a layer group", () => {
    const hits: string[] = [];
    const roots = [join(REPO_ROOT, "foliplus", "js"), join(REPO_ROOT, "test", "js")];
    for (const root of roots) {
      for (const file of walkFiles(root, {
        skip: EXEMPT_DIRS,
        extensions: [".ts", ".js"],
      })) {
        const rel = relative(REPO_ROOT, file).replace(/\\/g, "/");
        if (EXEMPT_FILES.has(rel)) continue;
        const src = readFileSync(file, "utf8");
        for (const v of containerViolations(src)) {
          hits.push(`${rel}: ${v}`);
        }
      }
    }
    expect(
      hits,
      `layer-group 'container' identifiers are a vocabulary regression; rename to group: ${hits.join(
        "; ",
      )}`,
    ).toEqual([]);
  });
});
// ---------------------------------------------------------------------------
// Role union is never hand-rolled: the two role words come from ROLE through
// LayerRole, so a literal `"base" | "overlay"` pair is a second spelling that
// would silently survive a third role. config-schema.ts is the cross-stack CONF
// contract, generated independently of the JS vocabulary, and is the one
// reviewed spelling (pinned with a stale check below).
// ---------------------------------------------------------------------------
const ROLE_UNION = /(["'])(?:base|overlay)\1\s*\|\s*(["'])(?:base|overlay)\2/;
const ROLE_UNION_ALLOWED = new Set(["foliplus/js/config-schema.ts"]);

describe("role vocabulary is never hand-rolled", () => {
  it("spells the role union through LayerRole only", () => {
    const hits: string[] = [];
    for (const file of walkFiles(join(REPO_ROOT, "foliplus", "js"), {
      skip: EXEMPT_DIRS,
      extensions: [".ts"],
    })) {
      const rel = relative(REPO_ROOT, file).replace(/\\/g, "/");
      if (ROLE_UNION_ALLOWED.has(rel)) continue;
      if (ROLE_UNION.test(stripComments(readFileSync(file, "utf8")))) hits.push(rel);
    }
    expect(
      hits,
      `hand-rolled role union; import LayerRole instead: ${hits.join(", ")}`,
    ).toEqual([]);
  });

  it("keeps the config-schema allowlist honest (no stale entry)", () => {
    for (const rel of ROLE_UNION_ALLOWED) {
      const src = stripComments(readFileSync(join(REPO_ROOT, rel), "utf8"));
      expect(ROLE_UNION.test(src), `${rel} no longer spells the role union`).toBe(true);
    }
  });
});
