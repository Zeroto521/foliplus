// Guard: the single-source primitives keep exactly one definition and one
// driftable shape in the production tree.
//
// #1407 pulled three repeated shapes into one module each:
//   - attachMenuController — control/LayerControl/ui/overlayPanel/menu.ts, the
//     one layer/folder/role menu attach scaffold, keyed localId: "menu".
//   - createPickerHolder — control/LayerControl/ui/style/pickerHolder.ts, the
//     one per-UI scheme-picker slot: a WeakMap<LayerUI, SchemePicker> with one
//     dispose (the picker's overlay unregister is the listbox engine's now).
//   - createReplayGate — control/LayerControl/ui/style/replay.ts, the one per-UI
//     declared-replay gate: a WeakMap<LayerUI, Set<string>>.
//
// The same rule now covers the two primitives that make multi-map ownership and
// external-key safety structural, because a converged mechanism without a
// registry is only one hand-written copy away from drifting again (the overlay
// hint slot below was exactly that copy):
//   - perMap — core/perMap.ts, the one per-map instance lifecycle (get / peek /
//     delete + the unload hook and its generation gate). Its driftable shape is
//     the call-site signature `new WeakMap<L.Map, …>`, so the owner itself
//     defines no occurrence and every handwritten per-map WeakMap is an exact,
//     reasoned exception.
//   - protoSafe — platform/protoSafe.ts, the one prototype-reaching key
//     vocabulary and own-key dictionary (FORBIDDEN_KEYS / isSafeKey / ownDict),
//     so a copied "__proto__" check or a hand-built null-prototype dictionary
//     cannot re-open the hole the five original expressions closed.
//
// Extraction alone does not stop a later caller from hand-rolling the shape
// again, and the copies drift silently: a menu that skips one dismissal path, a
// picker slot the panel never disposes, a gate that repaints a declared
// dimension twice. So this guard reads the real foliplus/js/** tree and pins
// each primitive to exactly one definition and one occurrence of each driftable
// shape, all inside the owner module, printing file:line for every hit.
//
// A call-site shape (one whose canonical hits live outside its owner) pins every
// handwritten occurrence as an exception: file:line, why it is a different
// mechanism, and a stale check, so an exception that stops matching fails the
// guard instead of quietly widening it.
//
// Matching is deliberately unfussy about spelling, because the copy this guard
// exists to catch is written by hand:
//   - comments are blanked with the TypeScript parser, so a "//" inside a URL
//     string does not truncate the code that follows it on the line;
//   - whitespace runs collapse to one space before matching, so a signature
//     split across lines still counts;
//   - quotes are matched in all three forms ("menu", 'menu', `menu`) and a
//     definition accepts const/let/var/function.
import { repoPath } from "#test/path.js";
import { sourceFile } from "./kit/ast.js";
import { walkFiles } from "./kit/sourceScan.js";
import { readFileSync } from "node:fs";
import { relative, sep } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const JS_ROOT = repoPath("foliplus", "js");
const SKIP_DIR = new Set(["node_modules", "dist", "coverage"]);

/**
 * Blank every comment while keeping strings, template literals and regex
 * literals byte-for-byte. The parser decides what a comment is, so a URL such
 * as "https://…" does not swallow the code that follows it on the same line —
 * the failure mode of a hand-rolled `indexOf("//")`.
 */
export const blankComments = (text: string): string => {
  const source = sourceFile("scan.ts", text);
  const chars = text.split("");
  const blank = (ranges: readonly ts.CommentRange[] | undefined): void => {
    for (const range of ranges ?? []) {
      for (let i = range.pos; i < range.end; i++) {
        if (chars[i] !== "\n" && chars[i] !== "\r") chars[i] = " ";
      }
    }
  };
  const collect = (node: ts.Node): void => {
    blank(ts.getLeadingCommentRanges(source.text, node.getFullStart()));
    blank(ts.getTrailingCommentRanges(source.text, node.getEnd()));
    for (const child of node.getChildren(source)) collect(child);
  };
  collect(source);
  return chars.join("");
};

/**
 * Collapse every whitespace run to one space, so a signature broken across
 * lines matches, and keep a normalized-index → 1-based-line map so a hit still
 * reports the line it starts on.
 */
export const normalize = (text: string): { text: string; lineAt: number[] } => {
  const chars: string[] = [];
  const lineAt: number[] = [];
  let line = 1;
  let pendingSpace = false;
  for (const ch of text) {
    if (ch === "\n") {
      line += 1;
      pendingSpace = true;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\f" || ch === "\v") {
      pendingSpace = true;
      continue;
    }
    if (pendingSpace && chars.length > 0) {
      chars.push(" ");
      lineAt.push(line);
    }
    pendingSpace = false;
    chars.push(ch);
    lineAt.push(line);
  }
  return { text: chars.join(""), lineAt };
};

interface Hit {
  /** Path relative to foliplus/js, POSIX separators. */
  file: string;
  line: number;
  text: string;
}

interface Source {
  file: string;
  /** Raw lines, for the file:line report. */
  lines: string[];
  /** Whitespace-collapsed, comment-blanked code. */
  normalized: string;
  lineAt: number[];
}

// Read and parse once: every primitive below counts hits over this same tree.
const SOURCES: Source[] = [
  ...walkFiles(JS_ROOT, { skip: SKIP_DIR, extensions: [".ts"] }),
].map(path => {
  const raw = readFileSync(path, "utf8");
  const { text, lineAt } = normalize(blankComments(raw));
  return {
    file: relative(JS_ROOT, path).split(sep).join("/"),
    lines: raw.split(/\r?\n/),
    normalized: text,
    lineAt,
  };
});

/** Every occurrence of `pattern`, searched over the normalized code only. */
const hitsOf = (pattern: string): Hit[] => {
  const re = new RegExp(pattern, "g");
  const hits: Hit[] = [];
  for (const source of SOURCES) {
    for (const match of source.normalized.matchAll(re)) {
      const line = source.lineAt[match.index ?? 0] ?? 1;
      hits.push({
        file: source.file,
        line,
        text: (source.lines[line - 1] ?? "").trim(),
      });
    }
  }
  return hits;
};

const formatHits = (hits: Hit[]): string =>
  hits.length === 0
    ? "  (no hits)"
    : hits.map(hit => `  ${hit.file}:${hit.line}  ${hit.text}`).join("\n");

interface Shape {
  /** Regex source, matched against whitespace-normalized code. */
  pattern: string;
  /** Why a second copy is a behavior drift, not harmless duplication. */
  why: string;
  /** Handwritten occurrences of a call-site shape, each exact and reasoned.
   *  Present means the owner defines no occurrence of `pattern`: the hits are
   *  the registered exceptions, and a new one is RED. */
  exceptions?: Exception[];
}

interface Exception {
  /** Path relative to foliplus/js, POSIX separators. */
  file: string;
  /** 1-based line of the occurrence, pinned so a move re-registers it. */
  line: number;
  /** Why this handwritten copy is a different mechanism, not a drift. */
  reason: string;
}

interface Primitive {
  /** Exported symbol: exactly one definition, in the owner module. */
  name: string;
  /** Owner module, relative to foliplus/js. */
  owner: string;
  shapes: Shape[];
}

const PRIMITIVES: Primitive[] = [
  {
    name: "attachMenuController",
    owner: "control/LayerControl/ui/overlayPanel/menu.ts",
    shapes: [
      {
        pattern: "localId:\\s*(?:\"menu\"|'menu'|`menu`)",
        why: "the layer/folder/role menus share one attach scaffold; a second copy drops one of its dismissal, focus or teardown paths",
      },
    ],
  },
  {
    name: "createPickerHolder",
    owner: "control/LayerControl/ui/style/pickerHolder.ts",
    shapes: [
      {
        pattern: "WeakMap<\\s*LayerUI\\s*,\\s*SchemePicker\\s*>",
        why: "a second picker slot is a live SchemePicker the panel never disposes",
      },
    ],
  },
  {
    name: "createReplayGate",
    owner: "control/LayerControl/ui/style/replay.ts",
    shapes: [
      {
        pattern: "WeakMap<\\s*LayerUI\\s*,\\s*Set<string>\\s*>",
        why: "a second gate repaints a declared dimension twice on the same attach sweep",
      },
    ],
  },
  {
    name: "PATH_LANG_RE",
    owner: "platform/locale.ts",
    shapes: [
      {
        pattern: "\\(en\\|zh\\)",
        why: "a second path-language alternation drifts from the one marker reader (parent path / referrer / pathname)",
      },
    ],
  },
  {
    name: "leafProperties",
    owner: "core/value/field.ts",
    shapes: [
      {
        pattern: "feature\\?:\\s*\\{\\s*properties\\?:\\s*Record<string, unknown>",
        why: "a second leaf-to-feature.properties cast drifts from the owner's optional-chain read; label, value, paint, filter and stroke would disagree about which properties a leaf has",
      },
    ],
  },
  {
    name: "perMap",
    owner: "core/perMap.ts",
    shapes: [
      {
        pattern: "WeakMap<\\s*(?:L\\.)?(?:Map|MapLike)\\s*,",
        why: "a second per-map WeakMap is a second get-or-create lifecycle: it can forget the unload hook, let one mutable instance serve two maps, or retire the manager that replaced a stale generation",
        exceptions: [
          {
            file: "core/layer/api.ts",
            line: 28,
            reason:
              "a register/replace ownership slot, not get-or-create: registerLayerControl writes the owner plus its adapter and unregisterLayerControl already gates on the registered owner",
          },
          {
            file: "core/layer/runtime/layerLookup.ts",
            line: 10,
            reason:
              "a register/replace slot, not get-or-create: the registrar writes the lookup record, so there is no factory or unload lifecycle to share",
          },
          {
            file: "control/LayerControl/ui/panelController.ts",
            line: 243,
            reason:
              "a per-map Set of attached panel ids, not one mutable instance: perMap holds a single value per map and cannot express a set",
          },
        ],
      },
    ],
  },
  {
    name: "FORBIDDEN_KEYS",
    owner: "platform/protoSafe.ts",
    shapes: [
      {
        pattern: "(?:\"__proto__\"|'__proto__'|`__proto__`)",
        why: "a second prototype-reaching key literal re-opens the hole the shared vocabulary closes: the copied check drifts from the one three-name set",
      },
      {
        pattern:
          "(?:(?:\"constructor\"|'constructor')\\s*,\\s*(?:\"prototype\"|'prototype')|([A-Za-z_$][\\w$]*)\\s*===\\s*[\"']constructor[\"']\\s*\\|\\|\\s*\\1\\s*===\\s*[\"']prototype[\"'])",
        why: "a second forbidden-key check (a tuple, or a separated `key === 'constructor' || key === 'prototype'` comparison) drifts from the one vocabulary every external-key walk rejects through",
      },
    ],
  },
  {
    name: "isSafeKey",
    owner: "platform/protoSafe.ts",
    shapes: [
      {
        pattern: "FORBIDDEN_KEYS\\.has\\(",
        why: "a second membership test bypasses the one vocabulary: the rejection list is only safe when every walker reads it through isSafeKey",
      },
    ],
  },
  {
    name: "ownDict",
    owner: "platform/protoSafe.ts",
    shapes: [
      {
        pattern: "Object\\.create\\(null\\)",
        why: "a second null-prototype dictionary escapes the one own-key factory; a plain object would answer inherited names and drop a __proto__ write",
        exceptions: [
          {
            file: "core/event/producer.ts",
            line: 211,
            reason:
              "preserves a caller's null prototype while freezing a deep payload copy; it is not a dictionary factory and its other branch builds a plain object",
          },
        ],
      },
    ],
  },
];

const shapeOf = (name: string, index: number): Shape => {
  const primitive = PRIMITIVES.find(item => item.name === name);
  if (!primitive) throw new Error(`no primitive named ${name}`);
  const shape = primitive.shapes[index];
  if (!shape) throw new Error(`no shape ${index} for ${name}`);
  return shape;
};

const patternOf = (name: string, index: number): string => {
  return shapeOf(name, index).pattern;
};

/** Hits that neither the owner nor a registered exception accounts for. */
const unexpectedShapeHits = (
  hits: readonly Hit[],
  owner: string,
  exceptions: readonly Exception[],
): Hit[] =>
  hits.filter(
    hit =>
      hit.file !== owner &&
      !exceptions.some(
        exception => exception.file === hit.file && exception.line === hit.line,
      ),
  );

describe("single-source primitives", () => {
  it("scans the production tree, not an empty walk", () => {
    // A guard over zero files would pass every count below.
    expect(SOURCES.length, "walked no foliplus/js file").toBeGreaterThan(0);
  });

  it("finds every owner module in the scanned tree", () => {
    // Kept separate from the per-primitive counts so a renamed owner fails on
    // its own, before it is explained away as a count mismatch.
    const scanned = new Set(SOURCES.map(source => source.file));
    const missing = PRIMITIVES.filter(primitive => !scanned.has(primitive.owner)).map(
      primitive => primitive.owner,
    );
    expect(missing, "owner module missing from the walk").toEqual([]);
  });

  for (const primitive of PRIMITIVES) {
    describe(primitive.name, () => {
      it(`is defined exactly once, in ${primitive.owner}`, () => {
        const hits = hitsOf(`(?:const|let|var|function)\\s+${primitive.name}\\b`);
        expect(
          hits.length,
          `${primitive.name} must have one definition (${primitive.owner}); found:\n${formatHits(hits)}`,
        ).toBe(1);
        expect(
          hits[0].file,
          `${primitive.name} is defined outside its owner module:\n${formatHits(hits)}`,
        ).toBe(primitive.owner);
      });

      for (const shape of primitive.shapes) {
        const exceptions = shape.exceptions ?? [];
        const title =
          exceptions.length === 0
            ? `is the only place that repeats ${shape.pattern}`
            : `confines ${shape.pattern} to its registered call sites`;
        it(title, () => {
          const hits = hitsOf(shape.pattern);
          if (exceptions.length === 0) {
            expect(
              hits.length,
              `${shape.why} — found copies:\n${formatHits(hits)}`,
            ).toBe(1);
            expect(
              hits[0].file,
              `${primitive.name}'s shape appears outside ${primitive.owner}:\n${formatHits(hits)}`,
            ).toBe(primitive.owner);
            return;
          }
          const unregistered = unexpectedShapeHits(hits, primitive.owner, exceptions);
          expect(
            unregistered,
            `${shape.why} — unregistered copies:\n${formatHits(unregistered)}`,
          ).toEqual([]);
          for (const exception of exceptions) {
            expect(
              exception.reason.length,
              `${exception.file}:${exception.line} exception carries no reason`,
            ).toBeGreaterThan(20);
            expect(
              hits.some(
                hit => hit.file === exception.file && hit.line === exception.line,
              ),
              `${exception.file}:${exception.line} no longer repeats the shape — drop the exception, don't drift it`,
            ).toBe(true);
          }
        });
      }
    });
  }
});

describe("scan primitives", () => {
  it("keeps string contents when blanking comments", () => {
    const source = 'const endpoint = "https://example.test/x"; const kept = 1; // tail';
    const blanked = blankComments(source);
    expect(blanked).toContain("https://example.test/x");
    expect(blanked).toContain("const kept = 1;");
    expect(blanked).not.toContain("tail");
  });

  it("blanks a comment that quotes a guarded signature", () => {
    const source = "/* new WeakMap<LayerUI, Set<string>>() */\nconst kept = 1;";
    expect(blankComments(source)).not.toContain("WeakMap");
  });

  it("matches a signature split across lines", () => {
    const { text } = normalize(
      "const gate = new WeakMap<\n  LayerUI,\n  SchemePicker\n>();",
    );
    expect(new RegExp(patternOf("createPickerHolder", 0)).test(text)).toBe(true);
  });

  it("counts a duplicated path-language shape as RED", () => {
    // The primitive table pins the real tree to one hit; this proves the count
    // path itself rejects a second copy instead of only exercising the scanner.
    const pattern = patternOf("PATH_LANG_RE", 0);
    const count = (text: string): number =>
      text.match(new RegExp(pattern, "g"))?.length ?? 0;
    const owner = SOURCES.find(source => source.file === "platform/locale.ts");
    expect(owner, "the owner module must be in the walk").toBeDefined();
    expect(count(owner!.normalized)).toBe(1);
    expect(count(`${owner!.normalized}\nconst again = /(en|zh)/i;`)).toBe(2);
  });

  it("counts a duplicated per-map WeakMap as RED", () => {
    // The per-map shape is a call-site signature: its canonical hits are the
    // registered exceptions, so a second copy must fail the same assertion the
    // real tree passes, not merely match the pattern.
    const shape = shapeOf("perMap", 0);
    const exceptions = shape.exceptions ?? [];
    const hits = hitsOf(shape.pattern);
    expect(
      exceptions.length,
      "the per-map shape registers its call sites",
    ).toBeGreaterThan(0);
    expect(unexpectedShapeHits(hits, "core/perMap.ts", exceptions)).toEqual([]);
    const injected: Hit[] = [
      ...hits,
      {
        file: "core/newThing.ts",
        line: 12,
        text: "const again = new WeakMap<L.Map, Thing>();",
      },
    ];
    expect(unexpectedShapeHits(injected, "core/perMap.ts", exceptions)).toHaveLength(1);
  });

  it("counts a duplicated prototype-safe key fragment as RED", () => {
    // A hand-written check is the copy class F1 removed five times; a fragment
    // of the vocabulary in another module must raise the count above one.
    const pattern = patternOf("FORBIDDEN_KEYS", 0);
    const count = (text: string): number =>
      text.match(new RegExp(pattern, "g"))?.length ?? 0;
    const owner = SOURCES.find(source => source.file === "platform/protoSafe.ts");
    expect(owner, "the owner module must be in the walk").toBeDefined();
    expect(count(owner!.normalized)).toBe(1);
    expect(count(`${owner!.normalized}\nconst bad = key !== "__proto__";`)).toBe(2);
  });

  it("counts a separated forbidden-key comparison as RED", () => {
    // The tuple form is the shared vocabulary; a separated comparison
    // `key === 'constructor' || key === 'prototype'` is the same hand-written
    // check spread over two tests and must raise the count above one.
    const pattern = patternOf("FORBIDDEN_KEYS", 1);
    const count = (text: string): number =>
      text.match(new RegExp(pattern, "g"))?.length ?? 0;
    const owner = SOURCES.find(source => source.file === "platform/protoSafe.ts");
    expect(owner, "the owner module must be in the walk").toBeDefined();
    expect(count(owner!.normalized)).toBe(1);
    expect(
      count(
        `${owner!.normalized}\nconst bad = key === 'constructor' || key === 'prototype';`,
      ),
    ).toBe(2);
  });
});

// Platform exceptions are the handful of CSS declarations that deliberately
// cannot be expressed with the shared tokens (Chromium longhand quirks,
// gradient stops, Leaflet !important overrides). They used to live as scattered
// comments; the registry pins each one to file:line + reason so a drifted
// exception fails a guard instead of quietly becoming a second source of
// truth. A new !important on any registered selector is an incremental alarm:
// the baseline count is registered, anything above it is red.
describe("CSS platform exception registry", () => {
  interface Entry {
    file: string;
    from: number;
    to: number;
    /** One selector can own several rule blocks (grouped + pseudo); all count. */
    selectors: string[];
    anchor: string;
    importantCount: number;
    reason: string;
  }
  const registryPath = repoPath("test/js/guard/css-platform-exceptions.json");
  const registry = JSON.parse(readFileSync(registryPath, "utf8")) as {
    schema: number;
    entries: Entry[];
  };

  const ruleBlocks = (
    lines: string[],
    selector: string,
  ): Array<{ openAt: number; body: string[] }> => {
    const blocks: Array<{ openAt: number; body: string[] }> = [];
    for (let i = 0; i < lines.length; i += 1) {
      if (!lines[i].trim().startsWith(selector)) continue;
      const body: string[] = [];
      let depth = 0;
      let openAt = -1;
      for (let j = i; j < lines.length; j += 1) {
        body.push(lines[j]);
        for (const ch of lines[j]) {
          if (ch === "{") {
            if (openAt < 0) openAt = j;
            depth += 1;
          } else if (ch === "}") depth -= 1;
        }
        if (openAt >= 0 && depth === 0) {
          blocks.push({ openAt, body });
          break;
        }
      }
    }
    return blocks;
  };

  it("registers each exception exactly once with a reason", () => {
    expect(registry.schema).toBe(1);
    expect(registry.entries.length).toBeGreaterThan(0);
    const keys = registry.entries.map(e => `${e.file}:${e.selectors.join(",")}`);
    expect(new Set(keys).size).toBe(keys.length);
    for (const entry of registry.entries) {
      expect(entry.selectors.length).toBeGreaterThan(0);
      expect(entry.reason.length, `${entry.file}: missing reason`).toBeGreaterThan(20);
    }
  });

  it("keeps every exception on its declared file:line", () => {
    for (const entry of registry.entries) {
      const lines = readFileSync(repoPath(entry.file), "utf8").split(/\r?\n/);
      const slice = lines.slice(entry.from - 1, entry.to);
      const found = slice.findIndex(line => line.includes(entry.anchor));
      expect(
        found,
        `${entry.file}:${entry.from}-${entry.to} no longer contains "${entry.anchor}" — re-register the exception, don't drift it`,
      ).toBeGreaterThanOrEqual(0);
    }
  });

  it("rejects a new !important on a registered selector", () => {
    for (const entry of registry.entries) {
      // Only the registered range is in scope: a selector moved elsewhere in
      // the file is a new declaration, not the exception the table pins.
      const lines = readFileSync(repoPath(entry.file), "utf8")
        .split(/\r?\n/)
        .slice(entry.from - 1, entry.to);
      const seen = new Set<number>();
      const bodies: string[] = [];
      for (const selector of entry.selectors) {
        for (const block of ruleBlocks(lines, selector)) {
          if (seen.has(block.openAt)) continue;
          seen.add(block.openAt);
          bodies.push(block.body.join("\n"));
        }
      }
      expect(
        seen.size,
        `${entry.file}: selectors ${entry.selectors.join(", ")} are gone`,
      ).toBeGreaterThan(0);
      // Comments explain an !important they do not declare; strip them so the
      // count stays a declaration count.
      const declarations = bodies.join("\n").replace(/\/\*[\s\S]*?\*\//g, "");
      const count = declarations.split("!important").length - 1;
      expect(
        count,
        `${entry.file}:${entry.selectors.join(", ")} gained an unregistered !important`,
      ).toBe(entry.importantCount);
    }
  });
});
