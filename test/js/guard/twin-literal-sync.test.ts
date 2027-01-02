// test/js/guard/twin-literal-sync — every cross-language twin literal in one table.
//
// A constant that exists twice by hand (once per runtime) is a drift waiting to
// happen: Python accepts a value JS rejects, or the two channels paint one
// chassis color differently. crossLangLiteral.ts is the executor; this file is
// the ONE subjects table. Each subject names where both twins live, what to
// pull out, and the extra contract assertions beyond byte identity.
//
// declared-key-sync keeps its own file: it is a full declared-key scanner
// (Python readers, JS readers, the runtime accepted set, bare-read teeth), not
// a twin-literal pin.
import {
  type TwinSubject,
  assertCrossLangLiteral,
  assertUniqueTwinSubjects,
  extractLiteral,
  readSource,
  runTwinSubjects,
} from "./crossLangLiteral.js";
import { NORMALIZER_TWIN_SUBJECTS, pyLiteralWords } from "./normalizerTwins.js";
import { describe, expect, it } from "vitest";
import { FOLDER_NAME_MAX } from "#core/layer/index.js";
import { CLASS_COUNT } from "#core/value/index.js";
import { isHexColor, normalizeHexColor } from "#platform/color.js";
import { NUMBER_FORMAT } from "#platform/format.js";
import { foldSharedWhitespace, trimSharedWhitespace } from "#platform/whitespace.js";
import { LABEL_SIZE } from "#ui/index.js";

const PY_FOLDER = "foliplus/control/LayerControl/_folder.py";
const PY_FOLDER_NAME = "foliplus/_declaration/folder.py";
const PY_KEY = "foliplus/_declaration/key.py";
const PY_LABEL = "foliplus/_declaration/label.py";
const PY_PAINT = "foliplus/_declaration/paint.py";
const PY_ROLE = "foliplus/control/LayerControl/_role.py";
const PY_SPEC = "foliplus/control/LayerControl/_spec.py";
const PY_FILL_SCALE = "foliplus/control/LayerControl/_fill_author/scale.py";
const JS_FOLDER = "foliplus/js/core/layer/model/folderName.ts";
const JS_FORM = "foliplus/js/ui/form/form.ts";
const JS_COLOR = "foliplus/js/platform/color.ts";
const JS_ROLE = "foliplus/js/core/layer/const.ts";
const JS_FORMAT = "foliplus/js/platform/format.ts";
const TS_SCHEMA = "foliplus/js/config-schema.ts";
const PY_FACE = "foliplus/_declaration/face.py";
const JS_FACE = "foliplus/js/control/LayerControl/declared/face.ts";
const JS_DECLARED_PARSE = "foliplus/js/control/LayerControl/declared/parse.ts";
const JS_DECLARED_FILL = "foliplus/js/control/LayerControl/declared/fill.ts";
const PY_FILTER = "foliplus/_declaration/filter.py";
const JS_FILTER_AST = "foliplus/js/core/layer/model/filterAst.ts";
const PY_HEATMAP_SPEC = "foliplus/control/HeatmapControl/_spec.py";
const PY_HEATMAP_CONTROL = "foliplus/control/HeatmapControl/control.py";
const PY_SEARCH = "foliplus/control/SearchControl.py";
const PY_EXPORT = "foliplus/control/ExportControl.py";
const JS_CLASSIFY = "foliplus/js/core/value/classify.ts";
const JS_HEATMAP_CONST = "foliplus/js/control/HeatmapControl/const.ts";
const JS_PALETTE = "foliplus/js/core/value/palette.ts";
const JS_SEARCH_CONST = "foliplus/js/control/SearchControl/const.ts";
const JS_EXPORT_CONST = "foliplus/js/control/ExportControl/const.ts";
/** LABEL_SIZE_MIN / LABEL_SIZE_MAX in the Python declaration, as text. */
const pyLabelBound = (name: "LABEL_SIZE_MIN" | "LABEL_SIZE_MAX"): RegExp =>
  new RegExp(`${name}\\s*(?::\\s*[A-Za-z]\\w*)?\\s*=\\s*(\\d+)`);
/** SIZE_MIN / SIZE_MAX in the JS LABEL_SIZE record, as text. */
const jsLabelBound = (name: "SIZE_MIN" | "SIZE_MAX"): RegExp =>
  new RegExp(`${name}:\\s*(\\d+)`);

/** Role words out of the JS ROLE object, in declaration order. */
const jsRoleWords = (literal: string): string[] =>
  literal
    .split(",")
    .map(entry => entry.trim().match(/:\s*["']([^"']+)["']/)?.[1] ?? "")
    .filter(Boolean);

/** Scheme names out of a DEFAULT_SCHEMES literal (Python tuple or JS array). */
const schemeNames = (literal: string): string[] =>
  literal
    .split(",")
    .map(word => word.trim().replace(/^["']|["']$/g, ""))
    .filter(Boolean);

/** The JS isHexColor shape regex, located by its owning function name.
 *  A literal-shape locator snapped when the function was formatted across
 *  lines: the regex was unchanged but the guard threw. Anchor on isHexColor
 *  instead, so formatting stays free and only the literal itself is pinned. */
const JS_COLOR_FILE = JS_COLOR;
const hexReFrom = (src: string): string => {
  const match = /const\s+isHexColor\b[\s\S]*?\/(\^[^/\n]+)\/\.test\(value\)/.exec(src);
  if (!match) {
    throw new Error(
      "twin-literal-sync (hex colour shape): no hex regex found in isHexColor",
    );
  }
  return match[1];
};
const MULTILINE_IS_HEX = `const isHexColor = (value: unknown): value is string =>
  typeof value === "string" &&
  /^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(value);`;

/** A broad hex-shaped sample set: valid 3/6-digit (mixed case), malformed
 *  lengths, non-hex digits, missing hash, whitespace, empty, non-string, and
 *  CSS color forms that must NOT be mistaken for a hex shape. */
const HEX_SAMPLES: unknown[] = [
  "#fff",
  "#FFF",
  "#AbC",
  "#FfF",
  "#000",
  "#abc",
  "#12abef",
  "#123ABC",
  "#12AbEf",
  "#FfFfFf",
  "#abcdef",
  "#000000",
  "#1234",
  "#12345",
  "#1234567",
  "#12",
  "#12345678",
  "#ggg",
  "#12ag",
  "#12g",
  "fff",
  "red",
  "blue",
  "rgb(1, 2, 3)",
  "rgba(1, 2, 3, 0.5)",
  "#",
  "",
  "  #fff",
  "#fff  ",
  "white",
  "##fff",
  "#12345G",
  "#abcd",
  "#abcde",
  "12abef",
  123,
  null,
  undefined,
  "#f00",
  "#F00",
  "#0f0",
  "#00f",
];

/** Member values out of a Python StrEnum class body, in declaration order.
 *  The locator captures the class body (``NAME = "value"`` lines); a member is
 *  a ``str`` subclass, so the values are the twin words. */
const pyEnumBodyWords = (body: string): string[] =>
  [...body.matchAll(/^\s+([A-Z_][A-Z0-9_]*)\s*=\s*"([^"]+)"/gm)].map(m => m[2]);

/** The Python fill shell's complete key set: MODE plus the value-mode keys
 *  (ShellKey.value_keys) plus the per-mode fill extras (ShellKey.fill_extra_keys,
 *  which reaches into DeclarationKey.OPACITY). Derived from the class bodies and
 *  classmethod return tuples, so dropping or renaming a member changes the set. */
const pyFillShellWords = (shellBody: string): string[] => {
  const wordsOf = (body: string): Record<string, string> =>
    Object.fromEntries(
      [...body.matchAll(/^\s+([A-Z_][A-Z0-9_]*)\s*=\s*"([^"]+)"/gm)].map(m => [
        m[1]!,
        m[2]!,
      ]),
    );
  const declarationBody = /class DeclarationKey\b[^\n]*\n([\s\S]*?)\n(?=class )/.exec(
    readSource(PY_KEY),
  )?.[1];
  if (declarationBody === undefined) {
    throw new Error("fill shell: DeclarationKey class body not found in key.py");
  }
  const shellWords = wordsOf(shellBody);
  const declarationWords = wordsOf(declarationBody);
  const memberRefs = (method: string): string[] => {
    const body = new RegExp(
      `def ${method}\\(cls\\)[\\s\\S]*?return \\(([^)]*)\\)`,
    ).exec(shellBody)?.[1];
    if (body === undefined) throw new Error(`fill shell: ShellKey.${method} not found`);
    return body
      .split(",")
      .map(ref => ref.trim())
      .filter(ref => ref.length > 0);
  };
  const wordOf = (ref: string): string => {
    const [owner, member] = ref.split(".");
    const table = owner === "DeclarationKey" ? declarationWords : shellWords;
    const key = owner === "DeclarationKey" ? member : ref.replace(/^cls\./, "");
    const word = key === undefined ? undefined : table[key];
    if (word === undefined) throw new Error(`fill shell: unknown Python member ${ref}`);
    return word;
  };
  if (!("MODE" in shellWords)) throw new Error("fill shell: ShellKey.MODE not found");
  return [
    wordOf("cls.MODE"),
    ...memberRefs("value_keys").map(wordOf),
    ...memberRefs("fill_extra_keys").map(wordOf),
  ];
};

/** Quoted values out of a JS const object body, in declaration order.
 *  A non-literal entry (e.g. ``DEFAULT: CONFIG.agg``) is a runtime default,
 *  not a vocabulary word, so it is excluded — but only when its key is in
 *  `skipNonLiteral`. A non-literal under any other key is a RED: a value the
 *  author meant to be part of the twin vocabulary would silently vanish from
 *  the comparison. */
const jsObjectValues = (block: string, skipNonLiteral: string[] = []): string[] => {
  const skip = new Set(skipNonLiteral);
  const values: string[] = [];
  for (const entry of block.matchAll(/(\w+):\s*([^,}]+)/g)) {
    const key = entry[1];
    const value = entry[2].trim();
    const literal = value.match(/^["']([^"']+)["']$/);
    if (literal) {
      values.push(literal[1]);
    } else if (!skip.has(key)) {
      throw new Error(`jsObjectValues: ${key} has a non-literal value ${value}`);
    }
  }
  return values;
};

/** Top-level keys of a JS const object body: entries indented by exactly two
 *  spaces, so a nested record's keys (mime/ext/...) are not mistaken for the
 *  outer vocabulary. */
const jsTopLevelKeys = (block: string): string[] =>
  [...block.matchAll(/^\s{2}(\w+):\s*\{/gm)].map(m => m[1]);

/** Every integer in a literal fragment, in source order. A bound, a table body
 *  and a threshold are the same numbers written more than once, so a subject
 *  that carries a window plus a default compares digit sequences instead of
 *  demanding one capture group per number. */
const intsOf = (raw: string): string[] => raw.match(/\d+/g) ?? [];

/** Move the first number inside the first match of pattern up by three. A drift
 *  probe derived from the current text, so the RED self-test keeps applying
 *  after a legitimate value change instead of pinning today's digits. */
const widenFirstNumber = (raw: string, pattern: RegExp): string =>
  raw.replace(pattern, entry =>
    entry.replace(/\d+/, digits => String(Number(digits) + 3)),
  );

const PY_NUMBER_FORMATS = {
  file: PY_LABEL,
  locator: /NumberStyle\s*=\s*Literal\[([^\]]+)\]/,
};
const JS_NUMBER_FORMATS = {
  file: JS_FORMAT,
  locator: /const NUMBER_FORMAT = \{([^}]+)\} as const/,
};
const TS_NUMBER_STYLES = {
  file: TS_SCHEMA,
  locator: /type NumberStyle = ([^;]+);/,
};

/** Strip the quotes around a Python/TS string literal word. */
const bareWord = (word: string): string => word.trim().replace(/^["']|["']$/g, "");

/** Format words out of the Python NumberStyle Literal alias, in order.
 *  Single- and double-quoted literals alike: a quote-style change is not a
 *  vocabulary change. */
const pythonFormats = (literal: string): string[] =>
  literal.split(",").map(bareWord).filter(Boolean);
/** Format words out of the JS NUMBER_FORMAT preset object, in order. */
const jsFormats = (literal: string): string[] =>
  literal
    .split(",")
    .map(entry => entry.trim().match(/:\s*["']([^"']+)["']/)?.[1] ?? "")
    .filter(Boolean);
/** Format words out of the generated NumberStyle union alias, in order. */
const schemaFormats = (literal: string): string[] =>
  literal.split("|").map(bareWord).filter(Boolean);

/** The Python _ICON_FACE_KEYS table body, as text. */
const pyIconFaceBlock = (src: string): string =>
  /_ICON_FACE_KEYS[^=]*=\s*\{([\s\S]*?)\n\}/.exec(src)?.[1] ?? "";
/** The Python _MARKER_FACE_KEYS table body, as text. */
const pyMarkerFaceBlock = (src: string): string =>
  /_MARKER_FACE_KEYS[^=]*=\s*\{([\s\S]*?)\n\}/.exec(src)?.[1] ?? "";
/** Face sub-key vocabulary out of a Python table body: canonical key ->
 *  accepted spellings, read as data rather than by line shape. */
const pyFaceKeys = (block: string): Record<string, string[]> => {
  const out: Record<string, string[]> = {};
  for (const m of block.matchAll(/"([^"]+)":\s*\(([^)]*)\)/g)) {
    out[m[1]] = [...m[2].matchAll(/"([^"]+)"/g)].map(x => x[1]);
  }
  return out;
};
/** The same vocabulary out of the JS ICON_FACE_KEYS record body. */
const jsFaceKeys = (block: string): Record<string, string[]> => {
  const out: Record<string, string[]> = {};
  for (const m of block.matchAll(/(\w+):\s*\{[^}]*?spellings:\s*\[([^\]]*)\]/g)) {
    out[m[1]] = [...m[2].matchAll(/"([^"]+)"/g)].map(x => x[1]);
  }
  return out;
};

/** The JS ICON_FACE_KEYS record body, as text — the symmetric counterpart of
 *  {@link pyIconFaceBlock}, so neither side is parsed from the whole file. */
const jsIconFaceBlock = (src: string): string =>
  /const ICON_FACE_KEYS[^=]*=\s*\{([\s\S]*?)\n\};/.exec(src)?.[1] ?? "";
/** The JS MARKER_FACE_KEYS record body, as text — the symmetric counterpart of
 *  {@link pyMarkerFaceBlock}. */
const jsMarkerFaceBlock = (src: string): string =>
  /const MARKER_FACE_KEYS[^=]*=\s*\{([\s\S]*?)\n\};/.exec(src)?.[1] ?? "";

/** True when name is imported from module, whatever the import style: one
 *  line, parenthesised multi-line, reordered names, or aliased. Pinning one
 *  exact import statement would false-fail on a legal reformat. */
const importsName = (source: string, module: string, name: string): boolean => {
  const fromImport = new RegExp(
    `from\\s+${module.replace(/\./g, "\\.")}\\s+import\\s+(?:\\(([^)]*)\\)|([^\\n]*))`,
    "g",
  );
  return [...source.matchAll(fromImport)].some(match =>
    (match[1] ?? match[2] ?? "")
      // A one-line import may end in an inline comment (e.g. # noqa: F401).
      // A name never contains #, so dropping the comment before splitting the
      // list keeps the legal shape green.
      .split("#")[0]
      .split(",")
      .map(part =>
        part
          .trim()
          .split(/\s+as\s+/)[0]
          .trim(),
      )
      .includes(name),
  );
};

const TWIN_SUBJECTS: TwinSubject[] = [
  {
    name: "folder-name fold",
    reason:
      "the Python and JS folder identity fold runs the same steps in the same order",
    py: {
      file: PY_FOLDER,
      locator: /def _folder_key\(([\s\S]*?return\s+[^\n]+)\n/,
    },
    js: {
      file: JS_FOLDER,
      locator:
        /const normalizeFolderName\s*=\s*\([^)]*\)\s*:?\s*string\s*=>\s*([^;]+);/,
    },
    compare: (py, js) => {
      // Step 1 - NFC normalization. Python: unicodedata.normalize("NFC", ...);
      // JS: .normalize("NFC"). Both must name the NFC form (not NFD/NFKC).
      expect(py).toContain('normalize("NFC"');
      expect(js).toContain('.normalize("NFC")');

      // Step 2 - the whitespace fold and trim are the SHARED helpers, never
      // the host default: the code-point set itself is pinned by the
      // "shared whitespace set" subject below.
      expect(py).toContain("fold_shared_whitespace(");
      expect(py).toContain("trim_shared_whitespace(");
      expect(py).not.toMatch(/\\s\+/);
      expect(py).not.toContain(".strip()");
      expect(js).toContain("foldSharedWhitespace(");
      expect(js).toContain("trimSharedWhitespace(");
      expect(js).not.toMatch(/\\s\+/);
      expect(js).not.toContain(".trim()");

      // Step 3 - case fold. Both must use the ASCII-only case fold
      // (.lower() / .toLowerCase()), NOT a full Unicode casefold - a full fold
      // would merge "Straße"/"STRASSE" that the two channels deliberately keep
      // distinct. A switch to Python .casefold() or JS toLocaleLowerCase is a
      // real contract change that must be mirrored, not a silent swap.
      expect(py).toContain(".lower()");
      expect(py).not.toContain(".casefold()");
      expect(js).toContain(".toLowerCase()");
      expect(js).not.toContain("toLocaleLowerCase");
    },
    extras: [
      {
        name: "both folds agree on a representative input set (behavioral pin)",
        run: () => {
          // The pipeline above is only half the contract - these representative
          // inputs name the collision classes the fold must agree on. The fold
          // under test is the real JS implementation (the Python twin is pinned
          // structurally above): NFC -> shared fold -> shared trim -> lower.
          const fold = (name: string): string =>
            trimSharedWhitespace(
              foldSharedWhitespace(name.normalize("NFC")),
            ).toLowerCase();

          // Plain ASCII, differing case + spacing must collide to one key.
          expect(fold("  Foo  Bar ")).toBe("foo bar");
          expect(fold("FOO BAR")).toBe("foo bar");

          // NBSP and other Unicode whitespace fold to a single ASCII space.
          expect(fold("foo\u00a0bar")).toBe("foo bar");

          // NFC/NFD composed/decomposed accents fold to the same key.
          expect(fold("\u00e9")).toBe(fold("e\u0301"));

          // ASCII case fold only: "Straße" keeps its sharp-s.
          expect(fold("Straße")).toBe("straße");

          // Trim: leading/trailing whitespace never reaches the key.
          expect(fold("  spaced  ")).toBe("spaced");

          // The host-split code points are one class: a pasted BOM and the
          // C0/C1 separators fold identically on both stacks.
          for (const char of [
            "\uFEFF",
            "\u001C",
            "\u001D",
            "\u001E",
            "\u001F",
            "\u0085",
          ]) {
            expect(fold(`A${char}B`), JSON.stringify(char)).toBe("a b");
          }
        },
      },
      {
        name: "is the only whitespace decision the folder readers make",
        run: () => {
          const jsFolder = readSource(JS_FOLDER);
          expect(jsFolder).toContain("foldSharedWhitespace(");
          expect(jsFolder).toContain("trimSharedWhitespace(");
          expect(jsFolder).not.toContain("replace(/\\s+/");
          expect(jsFolder).not.toContain(".trim()");
          for (const file of [PY_FOLDER_NAME, PY_FOLDER]) {
            const pyFolder = readSource(file);
            expect(pyFolder).toContain("fold_shared_whitespace(");
            expect(pyFolder).toContain("trim_shared_whitespace(");
            expect(pyFolder).not.toContain('re.sub(r"\\s+"');
            expect(pyFolder).not.toContain(".strip()");
          }
        },
      },
    ],
  },
  {
    name: "folder-name max",
    reason: "FOLDER_NAME_MAX is one number, not two hand-copied literals",
    py: { file: PY_KEY, locator: /FOLDER_NAME_MAX\s*=\s*(\d+)/ },
    js: { file: JS_FOLDER, locator: /FOLDER_NAME_MAX\s*=\s*(\d+)/ },
    extras: [
      {
        name: "the shared bound is the value both channels enforce",
        run: py => {
          expect(py).toBe("64");
        },
      },
    ],
  },
  {
    name: "folder-name limit",
    reason: "the JS FOLDER_NAME_MAX constant equals the Python upper bound",
    py: { file: PY_KEY, locator: /^FOLDER_NAME_MAX\s*=\s*(\d+)\s*$/m },
    js: { file: JS_FOLDER, locator: /FOLDER_NAME_MAX\s*=\s*(\d+)/ },
    extras: [
      {
        name: "the runtime barrel exports the same bound",
        run: py => {
          expect(String(FOLDER_NAME_MAX)).toBe(py);
        },
      },
    ],
  },
  {
    name: "label size min",
    reason: "LABEL_SIZE_MIN on the Python side equals SIZE_MIN on the JS side",
    py: { file: PY_LABEL, locator: pyLabelBound("LABEL_SIZE_MIN") },
    js: { file: JS_FORM, locator: jsLabelBound("SIZE_MIN") },
    extras: [
      {
        name: "keeps the value both channels enforce",
        run: (py, js) => {
          expect([py, js]).toEqual(["6", "6"]);
        },
      },
      {
        name: "exposes the same bound at runtime as form.ts declares",
        run: py => {
          expect(String(LABEL_SIZE.SIZE_MIN)).toBe(py);
        },
      },
    ],
  },
  {
    name: "label size max",
    reason: "LABEL_SIZE_MAX on the Python side equals SIZE_MAX on the JS side",
    py: { file: PY_LABEL, locator: pyLabelBound("LABEL_SIZE_MAX") },
    js: { file: JS_FORM, locator: jsLabelBound("SIZE_MAX") },
    extras: [
      {
        name: "keeps the value both channels enforce",
        run: (py, js) => {
          expect([py, js]).toEqual(["32", "32"]);
        },
      },
      {
        name: "exposes the same bound at runtime as form.ts declares",
        run: py => {
          expect(String(LABEL_SIZE.SIZE_MAX)).toBe(py);
        },
      },
    ],
  },
  {
    name: "role words",
    reason: "the layer-role vocabulary is the same set on the Python and JS sides",
    py: {
      file: PY_ROLE,
      locator:
        /class LayerRole\b[^\n]*\r?\n((?:[ \t]+[A-Z_][A-Z0-9_]*\s*=\s*"[^"]*"\r?\n)+)/,
    },
    js: { file: JS_ROLE, locator: /const ROLE = {([^}]+)} as const;/ },
    compare: (py, js) => {
      // Same vocabulary as a set: the two declarations are unordered maps
      // (Python StrEnum class and JS object key order are independent), so the
      // guard compares sorted words - a missing or extra word still fails.
      assertCrossLangLiteral(
        JSON.stringify([...pyEnumBodyWords(py)].sort()),
        JSON.stringify([...jsRoleWords(js)].sort()),
        "role words",
      );
    },
    extras: [
      {
        name: "pins the two roles, so a third word is a real vocabulary change",
        run: py => {
          expect(pyEnumBodyWords(py)).toEqual(["base", "overlay"]);
        },
      },
    ],
  },
  {
    name: "hex colour shape",
    reason:
      "the Python declaration reader and the JS colour primitive judge one hex shape",
    py: {
      file: PY_PAINT,
      locator: /_HEX_COLOR_RE = re\.compile\(r"([^"]+)"\)/,
    },
    js: {
      file: JS_COLOR_FILE,
      locator: /const\s+isHexColor\b[\s\S]*?\/(\^[^/\n]+)\/\.test\(value\)/,
    },
    extras: [
      {
        name: "locates the JS regex by owner name, not by source formatting",
        run: () => {
          expect(hexReFrom(MULTILINE_IS_HEX)).toBe(
            "^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$",
          );
        },
      },
      {
        name: "keeps both twins anchored end to end",
        run: (py, js) => {
          // The JS RegExp here is an approximation of Python re: the sample set
          // is the shared contract, not a claim of full regex-engine
          // equivalence. Anchors are asserted explicitly: dropping ^ or $
          // widens what the Python reader accepts and the JS reader would
          // reject for the same string.
          for (const [label, re] of [
            ["python", py],
            ["js", js],
          ] as const) {
            expect(re.startsWith("^"), `${label} regex must start with ^`).toBe(true);
            expect(re.endsWith("$"), `${label} regex must end with $`).toBe(true);
          }
        },
      },
      {
        name: "judges the same hex sample set consistently on both sides",
        run: (py, js) => {
          const pyRegExp = new RegExp(py);
          const jsRegExp = new RegExp(js);
          for (const s of HEX_SAMPLES) {
            const pyVerdict = pyRegExp.test(String(s));
            const jsVerdict = jsRegExp.test(String(s));
            expect(pyVerdict, `py vs js for ${JSON.stringify(s)}`).toBe(jsVerdict);
            if (typeof s === "string") {
              // The runtime JS primitive must agree with its own extracted regex.
              expect(isHexColor(s), `isHexColor for ${JSON.stringify(s)}`).toBe(
                jsVerdict,
              );
            }
          }
        },
      },
      {
        name: "normalises a 3-digit hex to the same #rrggbb lowercase on both sides",
        run: () => {
          // The JS primitive expands and lowers; the Python source must carry
          // the same expansion for one chassis string.
          const pySrc = readSource(PY_PAINT);
          expect(pySrc).toContain('f"#{r}{r}{g}{g}{b}{b}".lower()');
          for (const s of ["#fff", "#AbC", "#FfF", "#000", "#abc", "#f00"]) {
            expect(normalizeHexColor(s)).toBe(
              `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`.toLowerCase(),
            );
          }
        },
      },
    ],
  },
  {
    name: "label number formats",
    reason: "the Python declaration and the JS presets carry one identical format list",
    py: PY_NUMBER_FORMATS,
    js: JS_NUMBER_FORMATS,
    compare: (py, js) => {
      assertCrossLangLiteral(
        JSON.stringify(pythonFormats(py)),
        JSON.stringify(jsFormats(js)),
        "label number formats",
      );
    },
    extras: [
      {
        name: "keeps the vocabulary at the four formats the panels render",
        run: py => {
          expect(pythonFormats(py)).toEqual(["auto", "int", "comma", "percent"]);
        },
      },
      {
        name: "exposes the same words at runtime as platform/format.ts declares",
        run: py => {
          expect(Object.values(NUMBER_FORMAT)).toEqual(pythonFormats(py));
        },
      },
      {
        name: "references the format vocabulary type in LayerControl's descriptor instead of copying it",
        run: () => {
          const specSource = readSource(PY_SPEC);
          // The descriptor annotates `format: NumberStyle`, so the reflector
          // derives the literal values from the type: it references the single
          // source by type rather than importing the value tuple. The import
          // is pinned so the descriptor cannot silently fall back to a copied
          // list or an unrelated annotation.
          expect(
            importsName(specSource, "foliplus._declaration.label", "NumberStyle"),
            "LayerControl/_spec.py must reference NumberStyle (the type the reflector derives the format vocabulary from) from the declaration package",
          ).toBe(true);
          // A re-copied literal list is the drift this guard exists to stop;
          // the literal's quote style is the formatter's business.
          expect(specSource).not.toMatch(
            /["']auto["']\s*,\s*["']int["']\s*,\s*["']comma["']\s*,\s*["']percent["']/,
          );
          // And label.py owns the words once: the tuple is derived, not a
          // second list.
          expect(readSource(PY_LABEL)).toMatch(
            /NUMBER_FORMATS\s*(?::\s*[^=\n]+)?=\s*get_args\(\s*NumberStyle\s*\)/,
          );
        },
      },
      {
        name: "accepts an inline comment on a one-line import",
        run: () => {
          // A legal \`from x import NAME  # noqa: F401\` must not look like a
          // missing import: the comment is not part of the imported name list.
          const source =
            "from foliplus._declaration import NUMBER_FORMATS  # noqa: F401\n";
          expect(importsName(source, "foliplus._declaration", "NUMBER_FORMATS")).toBe(
            true,
          );
        },
      },
    ],
  },
  {
    name: "face sub-key vocabulary",
    reason:
      "the Python declaration normaliser accepts one author spelling and the JS face reader accepts the two wire spellings",
    py: {
      file: PY_FACE,
      locator: /_ICON_FACE_KEYS[^=]*=\s*\{([\s\S]*?)\n\}/,
    },
    js: {
      file: JS_FACE,
      locator: /const ICON_FACE_KEYS[^=]*=\s*\{([\s\S]*?)\n\};/,
    },
    compare: (py, js) => {
      // The canonical record key each stack emits differs (Python snake
      // `color_opacity`, JS camel `colorOpacity`). The wire spelling is
      // VERSION-DEPENDENT — folium's serialization recursively camelizes the
      // nested dict keys from 0.16+ but keeps them snake on 0.15.x — so the JS
      // face reader accepts BOTH (camel canonical + snake wire) while Python
      // reads the author's live dict (always snake). The cross-stack contract is
      // the snake → camel mapping: every Python snake canonical has exactly the
      // camel counterpart the JS table reads, and the JS table additionally
      // accepts the snake form.
      const pyEntries = Object.entries(pyFaceKeys(py));
      const jsEntries = Object.entries(jsFaceKeys(js));
      expect(pyEntries).toHaveLength(jsEntries.length);
      const camelize = (key: string): string => {
        const [head, ...rest] = key.split("_");
        return (
          head + rest.map(part => part.charAt(0).toUpperCase() + part.slice(1)).join("")
        );
      };
      const snakeize = (key: string): string =>
        key.replace(/[A-Z]/g, m => `_${m.toLowerCase()}`);
      const pyCanonicals = pyEntries.map(([key, accepted]) => {
        expect(accepted).toEqual([key]);
        return camelize(key);
      });
      const jsCanonicals = jsEntries.map(([key, accepted]) => {
        const snake = snakeize(key);
        expect(accepted).toEqual(snake === key ? [key] : [key, snake]);
        return key;
      });
      expect(pyCanonicals.sort()).toEqual(jsCanonicals.sort());
    },
    extras: [
      {
        name: "the compound face sub-key is snake on Python and dual-wire on JS",
        run: () => {
          const py = pyFaceKeys(pyIconFaceBlock(readSource(PY_FACE)));
          const js = jsFaceKeys(jsIconFaceBlock(readSource(JS_FACE)));
          // The one author spelling is the snake form on Python (the live object
          // the author wrote); the JS reader accepts both wire spellings (camel,
          // what newer folium writes, and snake, what old folium keeps).
          expect(py.color_opacity).toEqual(["color_opacity"]);
          expect(js.colorOpacity).toEqual(["colorOpacity", "color_opacity"]);
        },
      },
      {
        name: "the marker face carries exactly the alpha key on both sides",
        run: () => {
          expect(
            Object.keys(pyFaceKeys(pyMarkerFaceBlock(readSource(PY_FACE)))),
          ).toEqual(["color_opacity"]);
          // The JS marker block aliases the icon key spec (`colorOpacity:
          // ICON_FACE_KEYS.colorOpacity`), so it is read by key name rather
          // than by an inline spellings array — same as its Python twin.
          const marker = jsMarkerFaceBlock(readSource(JS_FACE));
          expect([...marker.matchAll(/(\w+):/g)].map(m => m[1])).toEqual([
            "colorOpacity",
          ]);
        },
      },
    ],
  },
  {
    name: "generated NumberStyle",
    reason: "the generated NumberStyle union is derived from the Python format list",
    py: PY_NUMBER_FORMATS,
    js: TS_NUMBER_STYLES,
    compare: (py, js) => {
      // config-schema.ts is generated from the Python schema dump, so this
      // proves the HeatmapControl alias reached the committed file.
      assertCrossLangLiteral(
        JSON.stringify(pythonFormats(py)),
        JSON.stringify(schemaFormats(js)),
        "generated NumberStyle",
      );
    },
  },
  {
    name: "filter op between",
    reason:
      "the Python declaration writer emits the op word the JS filter AST and evaluator switch on",
    py: {
      file: PY_FILTER,
      locator: /FILTER_OP_BETWEEN\s*=\s*"([^"]+)"/,
    },
    js: {
      file: JS_FILTER_AST,
      locator: /BETWEEN\s*:\s*"([^"]+)"/,
    },
  },
  {
    name: "heatmap classification methods",
    reason:
      "the Python Heatmap METHOD literal and the JS classifier METHOD table list the same method words",
    py: {
      file: PY_HEATMAP_SPEC,
      locator: /METHOD\s*=\s*Literal\[([^\]]+)\]/,
    },
    js: {
      file: JS_CLASSIFY,
      locator: /const METHOD = \{([^}]+)\} as const;/,
    },
    compare: (py, js) => {
      assertCrossLangLiteral(
        JSON.stringify(pyLiteralWords(py)),
        JSON.stringify(jsObjectValues(js)),
        "heatmap classification methods",
      );
    },
    extras: [
      {
        name: "keeps the four methods the panels offer",
        run: py => {
          expect(pyLiteralWords(py)).toEqual(["jenks", "quantile", "equal", "heads"]);
        },
      },
    ],
  },
  {
    name: "fill scale kinds",
    reason:
      "the Python AuthorScale Literal and the JS FILL_SCALE_KIND table name the same author-scale shapes",
    py: {
      file: PY_SPEC,
      locator: /kind:\s*Literal\[([^\]]+)\]/,
    },
    js: {
      file: "foliplus/js/core/layer/model/type.ts",
      locator: /const FILL_SCALE_KIND = \{([^}]+)\} as const;/,
    },
    compare: (py, js) => {
      assertCrossLangLiteral(
        JSON.stringify(pyLiteralWords(py)),
        JSON.stringify(jsObjectValues(js)),
        "fill scale kinds",
      );
    },
    extras: [
      {
        name: "keeps the two author-scale kinds",
        run: py => {
          expect(pyLiteralWords(py)).toEqual(["continuous", "stepped"]);
        },
      },
    ],
  },
  {
    name: "heatmap aggregation words",
    reason:
      "the Python Heatmap AGG literal and the JS AGG table name the same aggregates",
    py: {
      file: PY_HEATMAP_SPEC,
      locator: /AGG\s*=\s*Literal\[([^\]]+)\]/,
    },
    js: {
      file: JS_HEATMAP_CONST,
      locator: /const AGG = \{([^}]+)\};/,
    },
    compare: (py, js) => {
      assertCrossLangLiteral(
        JSON.stringify(pyLiteralWords(py)),
        JSON.stringify(jsObjectValues(js, ["DEFAULT"])),
        "heatmap aggregation words",
      );
    },
    extras: [
      {
        name: "keeps the five aggregates the panel offers",
        run: py => {
          expect(pyLiteralWords(py)).toEqual(["count", "sum", "avg", "min", "max"]);
        },
      },
    ],
  },
  {
    name: "heatmap class count window",
    reason:
      "the Python numClasses bound and the JS CLASS_COUNT table name one 2..9 window with one default",
    py: {
      file: PY_HEATMAP_CONTROL,
      // The whole annotation fragment, not one number: the window and its
      // default are one contract, and intsOf reads them in source order.
      locator: /num_classes:\s*(Annotated\[int,\s*Bound\([^)]*\)\]\s*=\s*\d+)/,
    },
    js: {
      file: JS_CLASSIFY,
      // `as const` is optional: dropping it is a typing change, not a
      // vocabulary change, and the guard pins the numbers either way.
      locator: /const CLASS_COUNT = \{([^}]+)\}(?: as const)?;/,
    },
    compare: (py, js) => {
      assertCrossLangLiteral(
        JSON.stringify(intsOf(py)),
        JSON.stringify(intsOf(js)),
        "heatmap class count window",
      );
    },
    extras: [
      {
        name: "keeps the 2..9 window and the 6 default the panels offer",
        run: py => {
          expect(intsOf(py)).toEqual(["2", "9", "6"]);
        },
      },
      {
        name: "exposes the same numbers at runtime as core/value/classify.ts declares",
        run: js => {
          // The picker, the persistence clamp and the declared-fill validator
          // read this table; the extracted body must still be its source.
          expect(Object.values(CLASS_COUNT).map(String)).toEqual(intsOf(js));
        },
      },
      {
        name: "pins the fill-author threshold to the same upper bound",
        run: js => {
          // scale.py cannot import the TS constant, so it keeps a literal with a
          // comment pointing at classify.ts. A comment is not a guard; this is:
          // widening CLASS_COUNT.MAX alone must fail here.
          const threshold =
            /^FILL_AUTHOR_CONTINUOUS_THRESHOLD\s*=\s*(\d+)/m.exec(
              readSource(PY_FILL_SCALE),
            )?.[1] ?? "";
          expect(
            threshold,
            "scale.py must keep FILL_AUTHOR_CONTINUOUS_THRESHOLD as a literal",
          ).not.toBe("");
          expect(intsOf(js)).toContain(threshold);
          expect(threshold).toBe(String(CLASS_COUNT.MAX));
        },
      },
      {
        name: "goes RED when either side widens the window",
        run: (py, js) => {
          const drift: readonly (readonly [string, string, string])[] = [
            ["python", py, widenFirstNumber(py, /Bound\(\d+,\s*\d+\)/)],
            ["js", js, widenFirstNumber(js, /MAX:\s*\d+/)],
          ];
          for (const [side, source, drifted] of drift) {
            expect(drifted, `${side} mutation must apply`).not.toBe(source);
            expect(
              () =>
                assertCrossLangLiteral(
                  JSON.stringify(intsOf(source)),
                  JSON.stringify(intsOf(drifted)),
                  "heatmap class count window",
                ),
              `${side} drift must fail the twin pin`,
            ).toThrow(/diverged/);
          }
        },
      },
    ],
  },
  {
    name: "search mode words",
    reason:
      "the Python Search SearchType literal and the JS MODE table name the same modes",
    py: {
      file: PY_SEARCH,
      locator: /SearchType\s*=\s*Literal\[([^\]]+)\]/,
    },
    js: {
      file: JS_SEARCH_CONST,
      locator: /const MODE = \{([^}]+)\} as const;/,
    },
    compare: (py, js) => {
      assertCrossLangLiteral(
        JSON.stringify(pyLiteralWords(py)),
        JSON.stringify(jsObjectValues(js)),
        "search mode words",
      );
    },
    extras: [
      {
        name: "keeps the two modes the search panel offers",
        run: py => {
          expect(pyLiteralWords(py)).toEqual(["coord", "addr"]);
        },
      },
    ],
  },
  {
    name: "export format words",
    reason:
      "the Python Export ExportImageFormat literal and the JS format table name the same formats",
    py: {
      file: PY_EXPORT,
      locator: /ExportImageFormat\s*=\s*Literal\[([^\]]+)\]/,
    },
    js: {
      file: JS_EXPORT_CONST,
      locator: /const EXPORT_FORMAT_SPEC[^=]*=\s*\{([\s\S]*?)\n\};/,
    },
    compare: (py, js) => {
      assertCrossLangLiteral(
        JSON.stringify(pyLiteralWords(py)),
        JSON.stringify(jsTopLevelKeys(js)),
        "export format words",
      );
    },
    extras: [
      {
        name: "keeps the four formats the export panel offers",
        run: py => {
          expect(pyLiteralWords(py)).toEqual(["png", "jpeg", "webp", "geotiff"]);
        },
      },
    ],
  },
  {
    name: "declaration shell keys",
    reason:
      "the Python mode-shell key tuple and the JS border reader's KNOWN_KEYS accept one word set",
    py: { file: PY_KEY, locator: /class ShellKey\b[^\n]*\n([\s\S]*?)\n(?=class )/ },
    js: {
      file: JS_DECLARED_PARSE,
      locator: /KNOWN_KEYS: ReadonlySet<string> = new Set\(\[([\s\S]*?)\]\)/,
    },
    compare: (py, js) => {
      // The Python StrEnum class is the source and the JS set mirrors it; both
      // are unordered, so compare sorted words - a missing or extra key fails.
      assertCrossLangLiteral(
        JSON.stringify(pyEnumBodyWords(py).sort()),
        JSON.stringify(pyLiteralWords(js).sort()),
        "declaration shell keys",
      );
    },
  },
  {
    name: "declaration mode: follow_fill",
    reason: "the Python border mode word and the JS border reader accept one spelling",
    py: { file: PY_KEY, locator: /FOLLOW_FILL = "(\w+)"/ },
    js: {
      file: JS_DECLARED_PARSE,
      locator: /DECLARED_BORDER_MODE_FOLLOW_FILL = "(\w+)"/,
    },
  },
  {
    name: "declaration mode: value",
    reason: "the Python value mode word and the JS border reader accept one spelling",
    py: { file: PY_KEY, locator: /VALUE = "(\w+)"/ },
    js: {
      file: JS_DECLARED_PARSE,
      locator: /DECLARED_BORDER_MODE_VALUE = "(\w+)"/,
    },
  },
  {
    name: "declaration mode: solid",
    reason: "the Python solid mode word and the JS border reader accept one spelling",
    py: { file: PY_KEY, locator: /SOLID = "(\w+)"/ },
    js: {
      file: JS_DECLARED_PARSE,
      locator: /DECLARED_BORDER_MODE_SOLID = "(\w+)"/,
    },
  },
  {
    name: "declaration mode: original",
    reason:
      "the Python original mode word and the JS border reader accept one spelling",
    py: { file: PY_KEY, locator: /ORIGINAL = "(\w+)"/ },
    js: {
      file: JS_DECLARED_PARSE,
      locator: /DECLARED_BORDER_MODE_ORIGINAL = "(\w+)"/,
    },
  },
  {
    name: "fill shell keys",
    reason:
      "the Python fill shell (mode + value-mode keys + fill extras) and the JS fill reader accept one complete key set",
    py: { file: PY_KEY, locator: /class ShellKey\b[^\n]*\n([\s\S]*?)\n(?=class )/ },
    js: {
      file: JS_DECLARED_FILL,
      locator: /KNOWN_KEYS: ReadonlySet<string> = new Set\(\[([\s\S]*?)\]\)/,
    },
    compare: (pyShellBody, js) => {
      // Set equality, not "contains": the Python fill shell is the union of
      // MODE + VALUE_KEYS + FILL_EXTRA_KEYS, so a dropped or renamed JS key
      // (scheme, method, ...) fails here. declared-key-sync exempts the nested
      // fill table, so this is the only cross-stack pin of its complete set.
      const pyWords = pyFillShellWords(pyShellBody);
      expect(pyWords, "Python fill shell words").not.toEqual([]);
      assertCrossLangLiteral(
        JSON.stringify([...pyWords].sort()),
        JSON.stringify([...pyLiteralWords(js)].sort()),
        "fill shell keys",
      );
    },
  },
  {
    name: "heatmap default schemes",
    reason:
      "the Python HeatmapControl default list and the JS palette vocabulary offer the same scheme names",
    py: {
      file: PY_HEATMAP_SPEC,
      locator: /DEFAULT_SCHEMES: tuple\[str, \.\.\.\] = \(([\s\S]*?)\)/,
    },
    js: {
      file: JS_PALETTE,
      locator: /DEFAULT_SCHEMES = \[([\s\S]*?)\] as const/,
    },
    compare: (py, js) => {
      expect(schemeNames(js), "JS palette names").toEqual(schemeNames(py));
    },
  },
  ...NORMALIZER_TWIN_SUBJECTS,
];

runTwinSubjects(TWIN_SUBJECTS);

describe("twin table hygiene", () => {
  const probe = (name: string, extras: string[] = []): TwinSubject => ({
    name,
    reason: "probe",
    py: { file: PY_KEY, locator: /(\d+)/ },
    js: { file: JS_FOLDER, locator: /(\d+)/ },
    extras: extras.map(extra => ({ name: extra, run: () => {} })),
  });

  it("accepts the real table", () => {
    assertUniqueTwinSubjects(TWIN_SUBJECTS);
  });

  it("rejects a duplicated subject name", () => {
    expect(() => assertUniqueTwinSubjects([probe("dup"), probe("dup")])).toThrow(
      /twin subject name duplicated: dup/,
    );
  });

  it("rejects a duplicated extra name inside one subject", () => {
    expect(() => assertUniqueTwinSubjects([probe("x", ["e", "e"])])).toThrow(
      /twin extra name duplicated in x: e/,
    );
  });

  it("goes RED when two twin vocabularies diverge", () => {
    expect(() =>
      assertCrossLangLiteral(
        JSON.stringify(["a", "b"]),
        JSON.stringify(["a", "c"]),
        "probe",
      ),
    ).toThrow(/probe: Python and JS twins diverged/);
  });
});

describe("normalizer twin subjects are RED when one side diverges (injection)", () => {
  const findSubject = (name: string): TwinSubject => {
    const found = TWIN_SUBJECTS.find(subject => subject.name === name);
    if (!found) throw new Error(`twin subject missing: ${name}`);
    return found;
  };

  // Take the real Python literal and a mutated JS literal (as if the JS source
  // had been edited at the locator) and run the subject's own check: the
  // injection must change the literal and the check must throw.
  const expectDiverges = (
    name: string,
    mutateJs: (jsLiteral: string) => string,
  ): void => {
    const subject = findSubject(name);
    const pyLiteral = extractLiteral(subject.py.file, subject.py.locator);
    const jsLiteral = extractLiteral(subject.js.file, subject.js.locator);
    const mutated = mutateJs(jsLiteral);
    expect(mutated).not.toBe(jsLiteral);
    expect(() => {
      if (subject.compare) subject.compare(pyLiteral, mutated);
      else assertCrossLangLiteral(pyLiteral, mutated, subject.name);
    }).toThrow(`${subject.name}: Python and JS twins diverged`);
  };

  it("max nodes: a JS bound of 257 diverges from the Python 256", () => {
    expectDiverges("normalizer max nodes", js => js.replace("256", "257"));
  });

  it("max depth: a JS bound of 33 diverges from the Python 32", () => {
    expectDiverges("normalizer max depth", js => js.replace("32", "33"));
  });

  it("max path length: a JS bound of 513 diverges from the Python 512", () => {
    expectDiverges("normalizer max path length", js => js.replace("512", "513"));
  });

  it("slots: a JS union that drops reverse diverges from the Python tuple", () => {
    expectDiverges("normalizer slots", js => js.replace(' | "reverse"', ""));
  });

  it("forbidden keys: an extra JS key diverges from the Python set", () => {
    expectDiverges("normalizer forbidden keys", js =>
      js.replace('"prototype"', '"prototype", "extra"'),
    );
  });

  it("fill shell: a JS key set that drops scheme diverges from the Python fill shell", () => {
    expectDiverges("fill shell keys", js => js.replace(/  "scheme",\r?\n/, ""));
  });
});

describe("crossLangLiteral locator", () => {
  it("returns the first capture group for a matching locator", () => {
    expect(extractLiteral(PY_KEY, /VALUE = "(\w+)"/)).toBe("value");
  });

  it("goes RED when a locator matches nothing", () => {
    // A locator that stops matching (the twin was renamed or restructured)
    // must fail loudly, not assert against an empty string and pass.
    expect(() => extractLiteral(PY_KEY, /__never_matches__/)).toThrow(
      /crossLangLiteral: locator .* matched nothing in .*key\.py/,
    );
  });

  it("goes RED when jsObjectValues finds a non-literal under a non-skipped key", () => {
    // A vocabulary word written as a non-literal (e.g. a CONFIG read) must not
    // silently vanish from the twin comparison.
    expect(() => jsObjectValues('BAD: CONFIG.x,\nGOOD: "ok",')).toThrow(
      /jsObjectValues: BAD has a non-literal value CONFIG\.x/,
    );
  });

  it("allows an explicitly skipped non-literal entry", () => {
    expect(
      jsObjectValues('DEFAULT: CONFIG.agg,\nCOUNT: "count",', ["DEFAULT"]),
    ).toEqual(["count"]);
  });
});
