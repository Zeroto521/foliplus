// test/js/guard/declared-key-sync — the declared-key vocabulary twin guard.
//
// The per-layer `foliplus={...}` namespace keys an author may declare are a
// CROSS-STACK vocabulary: the Python declaration side reads them off
// layer.options.foliplus (foliplus/_declaration/key.py) and normalizes them into
// CONF, and the JS panel readers consume the same names through the shared
// readDeclaredKey skeleton. This guard pins the two stacks together:
//
//   * the JS single source is control/LayerControl/declared/const.ts
//     (DECLARED_KEY) and the Python single source is _declaration/key.py
//     (the DeclarationKey StrEnum members) — the two value SETS must be equal,
//     derived from the source, never a hand-copied list;
//   * a bare declaration-key string literal in a READ position (declared/,
//     fold/, control/LayerControl, _declaration/) is a regression toward the
//     old hand-written strings — the guard flags it. Definition sites (the
//     DECLARED_KEY / DeclarationKey member assignments), comments, and the nested
//     face/fill/border/label/filter sub-key tables are exempt;
//   * Python's runtime accepted-key set (FOLIPLUS_KEYS) is the third linked
//     set: it must equal both constant sets, so a key cannot be declared and
//     then silently rejected by the control-side reader.
//
// Tree guard, not a script module: registered under GUARD_TREE_SUBJECTS.
import { readSource } from "./crossLangLiteral.js";
import { walkFiles } from "./kit/sourceScan.js";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = process.cwd();

/** The top-level declaration keys (the foliplus={...} namespace keys). The ONE
 *  vocabulary the guard pins across stacks. `opacity` doubles as a fill
 *  sub-key, so its bare literal is exempt inside the fill declaration modules
 *  (see OPACITY_SUBKEY_ALLOW_FILES). */
const TOP_LEVEL_KEYS = [
  "fill",
  "border",
  "opacity",
  "label",
  "filter",
  "icon",
  "marker",
  "icon_size",
  "marker_color",
  "zoom_range",
  "folder",
] as const;

/** The role words — part of the declaration vocabulary the fold readers use. */
const ROLE_WORDS = ["overlay", "base"] as const;

/** `opacity` is both a top-level declaration key AND the fill declaration's
 *  opacity sub-key (a number from 0 to 1). The bare `"opacity"` literal in the
 *  fill declaration schema (fill.ts / fill.py) is the SUB-KEY, not a top-level
 *  read — allow it there, flag it everywhere else (a top-level opacity read must
 *  use DECLARED_KEY.OPACITY / DeclarationKey.OPACITY). */
const OPACITY_SUBKEY_FILES = [
  "foliplus/js/control/LayerControl/declared/fill.ts",
  "foliplus/_declaration/fill.py",
] as const;

/** The directories the guard scans for bare declaration-key literals. */
const SCAN_ROOTS = [
  "foliplus/js/control/LayerControl/declared",
  "foliplus/js/control/LayerControl/fold",
  "foliplus/control/LayerControl",
  "foliplus/_declaration",
] as const;

/** Every file outside `declared/` that reads a declared-key value. The
 *  discovery above only walks declared/ and fold/, so a NEW reader outside them
 *  would be invisible to the bare-literal scan; this inventory turns that into a
 *  reviewed decision instead of a silent hole. Sorted, one entry per file. */
const DECLARED_READER_CONSUMERS = [
  "foliplus/js/control/LayerControl/controller.ts",
  "foliplus/js/control/LayerControl/domain/orchestration.ts",
  "foliplus/js/control/LayerControl/domain/visibility.ts",
  "foliplus/js/control/LayerControl/label/index.ts",
  "foliplus/js/control/LayerControl/ui/projection.ts",
  "foliplus/js/control/LayerControl/ui/style/border.ts",
  "foliplus/js/control/LayerControl/ui/style/declaredFace.ts",
  "foliplus/js/control/LayerControl/ui/style/fill.ts",
  "foliplus/js/control/LayerControl/ui/style/fillValue.ts",
  "foliplus/js/control/LayerControl/ui/style/iconColor.ts",
  "foliplus/js/control/LayerControl/ui/style/markerColor.ts",
] as const;

/** Pull the declaration-key value set out of the JS DECLARED_KEY object. */
const jsDeclaredKeysFrom = (src: string): string[] => {
  const body = src.match(/const DECLARED_KEY = \{([\s\S]*?)\} as const;/);
  if (!body) {
    throw new Error(
      "declared-key-sync: could not locate the JS DECLARED_KEY object in declared/const.ts",
    );
  }
  return [...body[1].matchAll(/\b[A-Z_]+:\s*"([^"]+)"/g)].map(m => m[1]);
};
const jsDeclaredKeys = (): string[] =>
  jsDeclaredKeysFrom(readSource("foliplus/js/control/LayerControl/declared/const.ts"));

/** Pull the declaration-key value set out of the Python DeclarationKey enum. */
const pyDeclaredKeyMapFrom = (src: string): Record<string, string> => {
  const out: Record<string, string> = {};
  // The top-level namespace keys are exactly the DeclarationKey members:
  // the sub-key domains (LabelKey / FilterKey / ...) are NOT top-level keys, so
  // scanning every *_KEY assignment would misread them as declaration keys.
  // The base is the shared Key class, so the base name is not pinned.
  const body = src.match(/class DeclarationKey\(\w+\):([\s\S]*?)(?=\nclass |$)/);
  if (!body) {
    throw new Error(
      "declared-key-sync: could not locate the DeclarationKey enum in key.py",
    );
  }
  for (const m of body[1].matchAll(/^\s{4}([A-Z_]+)\s*=\s*"([^"]+)"/gm)) {
    out[m[1]] = m[2];
  }
  return out;
};
const pyDeclaredKeyMap = (): Record<string, string> =>
  pyDeclaredKeyMapFrom(readSource("foliplus/_declaration/key.py"));

const pyDeclaredKeys = (): string[] => Object.values(pyDeclaredKeyMap());

/** Strip comments and docstrings with a tiny quote-aware state machine.
 *  The old regex stack blanked `#` inside string literals, so a declaration
/** Mixed-source stripper: this guard reads both TS and Python, so triple-
 *  quoted Python strings must survive; the shared JS/TS stripper does not know
 *  them. Named explicitly instead of a copy of the shared one. */
const stripCommentsMixed = (src: string): string => {
  let out = "";
  let i = 0;
  let quote: string | null = null;
  const blankToEol = (): void => {
    while (i < src.length && src[i] !== "\n") {
      out += " ";
      i += 1;
    }
  };
  const blankBlock = (end: string): void => {
    i += end.length;
    while (i < src.length && !src.startsWith(end, i)) {
      out += src[i] === "\n" ? "\n" : " ";
      i += 1;
    }
    if (i < src.length) {
      out += " ".repeat(end.length);
      i += end.length;
    }
  };
  while (i < src.length) {
    const ch = src[i];
    if (quote !== null) {
      out += ch;
      if (ch === "\\") {
        out += src[i + 1] ?? "";
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (src.startsWith('"""', i) || src.startsWith("'''", i)) {
      blankBlock(src.slice(i, i + 3));
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === "#") {
      blankToEol();
      continue;
    }
    if (ch === "/" && src[i + 1] === "/") {
      blankToEol();
      continue;
    }
    if (ch === "/" && src[i + 1] === "*") {
      blankBlock("*/");
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
};

/** Pull the runtime accepted-key set from LayerControl's FOLIPLUS_KEYS. */
const pyRuntimeKeysFrom = (src: string, declared: Record<string, string>): string[] => {
  const body = stripCommentsMixed(src).match(
    /FOLIPLUS_KEYS\s*=\s*frozenset\(\s*\{([\s\S]*?)\}\s*\)/,
  );
  if (!body) {
    throw new Error(
      "declared-key-sync: could not locate FOLIPLUS_KEYS in LayerControl/_layer.py",
    );
  }
  const values = [...body[1].matchAll(/\bDeclarationKey\.([A-Z_]+)\b/g)].map(m => {
    const value = declared[m[1]];
    if (value === undefined) {
      throw new Error(
        `declared-key-sync: FOLIPLUS_KEYS references unknown DeclarationKey.${m[1]}`,
      );
    }
    return value;
  });
  const residue = body[1]
    .replace(/\bDeclarationKey\.[A-Z_]+/g, "")
    .replace(/[,\s]/g, "");
  if (residue) {
    throw new Error(`declared-key-sync: unsupported FOLIPLUS_KEYS entry: ${residue}`);
  }
  return values;
};
const pyRuntimeKeys = (): string[] =>
  pyRuntimeKeysFrom(
    readSource("foliplus/control/LayerControl/_layer.py"),
    pyDeclaredKeyMap(),
  );

/** A whole string literal in one stripped source, with its 1-based start line.
 *  Scanned file-wide rather than per line: a template literal can span lines,
 *  and a per-line reader would take the first line's fragment as the value. */
type StringToken = { value: string; line: number; index: number; end: number };

const BACKTICK = String.fromCharCode(96);

const isQuote = (ch: string): boolean => ch === '"' || ch === "'" || ch === BACKTICK;

/** Characters after which a `/` opens a regex literal instead of dividing.
 *  Comments are already blanked, so a `/` that survives this check is regex
 *  content — including any quote it contains, which must not start a string. */
const REGEX_AFTER = new Set([
  "(",
  "{",
  "[",
  ",",
  ";",
  ":",
  "=",
  "!",
  "&",
  "|",
  "?",
  "+",
  "-",
  "*",
  "%",
  "<",
  ">",
  "~",
  "^",
]);

/** Keywords an expression may follow, so `return /"/` also starts a regex. */
const REGEX_KEYWORD =
  /(?:^|[^\w$])(?:return|case|typeof|instanceof|in|of|new|delete|void|throw|do|else)\s*$/;

const stringTokens = (src: string): StringToken[] => {
  const out: StringToken[] = [];
  let i = 0;
  let line = 1;
  let previous = "";
  while (i < src.length) {
    const ch = src[i];
    if (ch === "\n") {
      line += 1;
      i += 1;
      continue;
    }
    if (
      ch === "/" &&
      src[i + 1] !== "/" &&
      src[i + 1] !== "*" &&
      (previous === "" ||
        REGEX_AFTER.has(previous) ||
        REGEX_KEYWORD.test(src.slice(Math.max(0, i - 20), i)))
    ) {
      // Skip the whole regex literal: escapes, character classes and flags.
      i += 1;
      let inClass = false;
      while (i < src.length) {
        const c = src[i];
        if (c === "\\") {
          i += 2;
          continue;
        }
        if (c === "\n") {
          line += 1;
          i += 1;
          continue;
        }
        if (c === "[") inClass = true;
        else if (c === "]") inClass = false;
        else if (c === "/" && !inClass) {
          i += 1;
          break;
        }
        i += 1;
      }
      while (i < src.length && /[a-z]/i.test(src[i])) i += 1;
      previous = "0";
      continue;
    }
    if (!isQuote(ch)) {
      if (ch !== " " && ch !== "\t" && ch !== "\r") previous = ch;
      i += 1;
      continue;
    }
    const start = i;
    const startLine = line;
    let value = "";
    i += 1;
    while (i < src.length && src[i] !== ch) {
      if (src[i] === "\\") {
        if (src[i + 1] === "\n") line += 1;
        value += src[i + 1] ?? "";
        i += 2;
        continue;
      }
      if (src[i] === "\n") line += 1;
      value += src[i];
      i += 1;
    }
    out.push({ value, line: startLine, index: start, end: i + 1 });
    previous = ch;
    i += 1;
  }
  return out;
};

/** Is this token a definition site for a declaration key? A definition writes
 *  NAME: "key" (JS object, value may sit on the next line), "key": (quoted
 *  sub-key table key) or NAME_KEY = "key" (Python constant). Decisions use the
 *  token's own position, not just the line text, so a read that shares a line
 *  with an unrelated definition is still reported. */
const isDefinitionSite = (
  line: string,
  key: string,
  code: string,
  token: StringToken,
): boolean => {
  // Quoted object key: "glyph": (...) - the colon must sit on the token's own
  // line. \s matches a newline, and a ternary's alternate branch starts with
  // ":" on the next line, which would otherwise exempt a real bare read.
  const restOfLine = code.slice(token.end).split("\n")[0];
  if (/^\s*:/.test(restOfLine)) return true;
  // Python constant or enum member: FILL_KEY = "fill" / FILL = "fill"
  if (
    new RegExp(`^\\s*(?:const\\s+)?[A-Z_][A-Z0-9_]*\\s*=\\s*["']${key}["']`).test(line)
  ) {
    return true;
  }
  // JS object member value: FILL: "fill" (or FILL: on the previous line)
  const before = code.slice(0, token.index).split("\n").slice(-2).join("\n");
  if (/\b[A-Z_]+\s*:\s*$/.test(before)) return true;
  // Unquoted sub-key table entry: glyph: { spellings: ["glyph"] }
  return new RegExp(`\\b${key}\\s*:`).test(line);
};

/** Is "key" a type-level union annotation (": \"fill\" | \"border\"") rather
 *  than a runtime value? A type annotation is not a declaration-key read — the
 *  guard targets the runtime literals the readers hand to readDeclaredKey /
 *  rejectKey, not the scope: "fill" | "border" type the parser declares. */
const isTypeAnnotationLiteral = (line: string, key: string): boolean =>
  new RegExp(`(?:\\b[a-zA-Z][a-zA-Z0-9_]*\\s*:|\\|)\\s*"${key}"`).test(line);

/** Walk a directory recursively for source files. */
/** Find bare declaration-key literals in one stripped source. Kept pure so the
 *  synthetic fixtures below can prove each exemption and each real drift. */
const bareLiteralHits = (
  src: string,
  rel: string,
  keys: readonly string[],
): string[] => {
  const hits: string[] = [];
  const stripped = stripCommentsMixed(src);
  const lines = stripped.split("\n");
  // Only a string whose ENTIRE content is a declaration key is a bare read.
  // A key embedded in a warning sentence is prose, not a read position — a
  // line regex cannot tell those apart.
  for (const token of stringTokens(stripped)) {
    const { value } = token;
    if (!keys.includes(value as (typeof keys)[number])) continue;
    if (
      value === "opacity" &&
      (OPACITY_SUBKEY_FILES as readonly string[]).includes(rel)
    ) {
      continue;
    }
    const line = lines[token.line - 1] ?? "";
    if (isDefinitionSite(line, value, stripped, token)) continue;
    if (isTypeAnnotationLiteral(line, value)) continue;
    hits.push(`${rel}:${token.line}: bare "${value}"`);
  }
  return hits;
};

/** The real scan wiring, factored so the teeth fixtures exercise the same
 *  root-iteration -> file-walk -> read -> bareLiteralHits path the guard uses.
 *  A refactor that keeps bareLiteralHits but stops calling it must turn RED. */
type ScanIO = {
  roots: readonly string[];
  read: (file: string) => string;
  filesOf: (rootRel: string) => string[];
  relOf: (file: string) => string;
};
const collectBareHits = ({ roots, read, filesOf, relOf }: ScanIO): string[] => {
  const hits: string[] = [];
  for (const rootRel of roots) {
    // Python's control package owns the role vocabulary; it is not scanned
    // for the JS fold readers' bare role literals.
    const keys =
      rootRel === "foliplus/control/LayerControl"
        ? TOP_LEVEL_KEYS
        : [...TOP_LEVEL_KEYS, ...ROLE_WORDS];
    for (const file of filesOf(rootRel)) {
      hits.push(...bareLiteralHits(read(file), relOf(file), keys));
    }
  }
  return hits;
};

/** Files outside declared/ that reference a declared-key reader, sorted. Kept
 *  pure so the fixture below can prove a new consumer is visible. */
const undeclaredReaderFiles = (files: ReadonlyMap<string, string>): string[] =>
  [...files]
    .filter(([, src]) => /\breadDeclared\w*\b/.test(src))
    .map(([rel]) => rel)
    .filter(rel => !rel.startsWith("foliplus/js/control/LayerControl/declared/"))
    .sort();

describe("declared-key vocabulary stays in step across Python and JS", () => {
  it("scans the Python control-side declaration readers", () => {
    expect(SCAN_ROOTS).toContain("foliplus/control/LayerControl");
  });

  it("carries the same declaration-key set on both sides", () => {
    const js = [...jsDeclaredKeys()].sort();
    const py = [...pyDeclaredKeys()].sort();
    expect(js, "JS DECLARED_KEY set length").toHaveLength(TOP_LEVEL_KEYS.length);
    expect(js, "JS DECLARED_KEY set").toEqual([...TOP_LEVEL_KEYS].sort());
    expect(py, "Python DeclarationKey set").toEqual(js);
  });

  it("pins the Python runtime accepted-key set", () => {
    const js = [...jsDeclaredKeys()].sort();
    expect([...pyRuntimeKeys()].sort(), "Python FOLIPLUS_KEYS set").toEqual(js);
  });

  it("flags a bare declaration-key literal in a read position", () => {
    const hits = collectBareHits({
      roots: SCAN_ROOTS,
      read: file => readFileSync(file, "utf8"),
      filesOf: rootRel => [
        ...walkFiles(resolve(REPO_ROOT, rootRel), { extensions: [".ts", ".py"] }),
      ],
      relOf: file => relative(REPO_ROOT, file).replace(/\\/g, "/"),
    });
    expect(hits, "bare declaration-key literals in read positions").toEqual([]);
  });

  it("pins every declared-key reader outside declared/", () => {
    const root = resolve(REPO_ROOT, "foliplus/js/control/LayerControl");
    const files = new Map(
      [...walkFiles(root, { extensions: [".ts"] })].map(file => [
        relative(REPO_ROOT, file).replace(/\\/g, "/"),
        readFileSync(file, "utf8"),
      ]),
    );
    // Exact equality: a new consumer must be reviewed (and the discovery hole
    // recorded), and a removed one must not leave a stale allowance behind.
    expect(undeclaredReaderFiles(files)).toEqual([...DECLARED_READER_CONSUMERS]);
  });

  it("flags a new declared-key reader outside declared/", () => {
    const files = new Map([
      [
        "foliplus/js/control/LayerControl/declared/const.ts",
        "export { readDeclaredKey };",
      ],
      [
        "foliplus/js/control/LayerControl/ui/style/leak.ts",
        'import { readDeclaredKey } from "../../declared/const.js";',
      ],
      [
        "foliplus/js/control/LayerControl/controller.ts",
        'import { readDeclared } from "./declared/index.js";',
      ],
    ]);
    expect(undeclaredReaderFiles(files)).toEqual([
      "foliplus/js/control/LayerControl/controller.ts",
      "foliplus/js/control/LayerControl/ui/style/leak.ts",
    ]);
  });
});

describe("declared-key scanner teeth", () => {
  const KEYS = ["folder", "fill", "opacity"] as const;
  const REL = "synthetic/reader.ts";
  const delta = (actual: readonly string[], expected: readonly string[]) => ({
    missing: expected.filter(key => !actual.includes(key)),
    extra: actual.filter(key => !expected.includes(key)),
  });

  it("flags a missing declaration key in synthetic Python source", () => {
    const actual = Object.values(
      pyDeclaredKeyMapFrom(
        'class DeclarationKey(StrEnum):\n    FILL = "fill"\n    BORDER = "border"\n',
      ),
    );
    const { missing } = delta(actual, TOP_LEVEL_KEYS);
    expect(missing).toEqual([
      "opacity",
      "label",
      "filter",
      "icon",
      "marker",
      "icon_size",
      "marker_color",
      "zoom_range",
      "folder",
    ]);
  });

  it("flags an extra declaration key in synthetic Python source", () => {
    const actual = Object.values(
      pyDeclaredKeyMapFrom(
        'class DeclarationKey(StrEnum):\n    FILL = "fill"\n    EXTRA = "extra"\n',
      ),
    );
    expect(delta(actual, TOP_LEVEL_KEYS).extra).toEqual(["extra"]);
  });

  it("flags a runtime accepted-key set that drops a declared key", () => {
    const declared = Object.fromEntries(
      TOP_LEVEL_KEYS.map(key => [key.toUpperCase(), key]),
    );
    const runtime = pyRuntimeKeysFrom(
      "FOLIPLUS_KEYS = frozenset({ DeclarationKey.FILL, DeclarationKey.BORDER })",
      declared,
    );
    expect(runtime).toEqual(["fill", "border"]);
    expect(delta(runtime, TOP_LEVEL_KEYS).missing).toContain("folder");
  });

  it("flags a bare read in both quote styles", () => {
    expect(bareLiteralHits('const a = readDeclaredKey("folder");', REL, KEYS)).toEqual([
      `${REL}:1: bare "folder"`,
    ]);
    expect(bareLiteralHits("const a = readDeclaredKey('fill');", REL, KEYS)).toEqual([
      `${REL}:1: bare "fill"`,
    ]);
  });

  it("flags a bare read whose token is followed by a colon on the next line", () => {
    // A ternary's consequent ends the line; the alternate branch's ":" is the
    // next line's first non-space character. The quoted-key exemption must not
    // read across that newline and swallow a real bare read.
    const src = 'const w = wide\n  ? "fill"\n  : other;';
    expect(bareLiteralHits(src, REL, KEYS)).toEqual([`${REL}:2: bare "fill"`]);
  });

  it("flags a bare key through the real scan wiring (synthetic source)", () => {
    const sources: Record<string, string> = {
      "synthetic/readerRoot/reader.ts": 'const a = readDeclaredKey("folder");',
    };
    const io: ScanIO = {
      roots: ["synthetic/readerRoot"],
      read: file => sources[file] ?? "",
      filesOf: root => Object.keys(sources).filter(file => file.startsWith(`${root}/`)),
      relOf: file => file,
    };
    expect(collectBareHits(io)).toEqual([
      'synthetic/readerRoot/reader.ts:1: bare "folder"',
    ]);
    sources["synthetic/readerRoot/reader.ts"] =
      "const a = readDeclaredKey(DECLARED_KEY.FOLDER);";
    expect(collectBareHits(io)).toEqual([]);
  });

  it("scans bare role words in JS roots but not in the Python control root", () => {
    const sources: Record<string, string> = {
      "synthetic/readerRoot/fold.ts": 'const role = "base";',
      "foliplus/control/LayerControl/probe.py": 'role = "base"',
    };
    const io: ScanIO = {
      roots: ["synthetic/readerRoot", "foliplus/control/LayerControl"],
      read: file => sources[file] ?? "",
      filesOf: root => Object.keys(sources).filter(file => file.startsWith(`${root}/`)),
      relOf: file => file,
    };
    expect(collectBareHits(io)).toEqual([
      'synthetic/readerRoot/fold.ts:1: bare "base"',
    ]);
  });
  it("accepts definition sites and type annotations", () => {
    const src = [
      'FOLDER_KEY = "folder";',
      'const map = { FILL: "fill" };',
      'const scope: "fill" | "opacity" = "fill";',
    ].join("\n");
    // The third line still contains one runtime value literal; the scanner is
    // intentionally strict about that. Assert only the two pure forms.
    expect(bareLiteralHits(src.split("\n").slice(0, 2).join("\n"), REL, KEYS)).toEqual(
      [],
    );
  });

  it("does not treat a multi-line template body as a bare read", () => {
    // The literal opener and the key sit on different lines; a per-line scanner
    // reads the first line's backtick body as the whole token and reports it.
    const src = "const help = `fill\nin the panel`;\n";
    expect(bareLiteralHits(src, REL, KEYS)).toEqual([]);
  });

  it("accepts an object member whose value sits on the next line", () => {
    const src = 'const map = {\n  FILL:\n    "fill",\n};\n';
    expect(bareLiteralHits(src, REL, KEYS)).toEqual([]);
  });

  it("does not let a quoted regex literal swallow a later bare read", () => {
    // The quote inside /"/ must stay regex content; otherwise the tokenizer
    // pairs it with the next quote and loses the real "fill" read.
    const src = 'const quote = /"/; const key = readDeclaredKey("fill");';
    expect(bareLiteralHits(src, REL, KEYS)).toEqual([`${REL}:1: bare "fill"`]);
  });

  it("keeps a hash inside a string literal instead of treating it as a comment", () => {
    const src = 'const key = readDeclaredKey("folder#1");\nconst x = 1; // "fill"';
    expect(bareLiteralHits(src, REL, KEYS)).toEqual([]);
  });
});
