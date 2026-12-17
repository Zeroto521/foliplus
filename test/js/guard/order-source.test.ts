import { walkFiles } from "./shared/source-scan.js";
// test/js/guard/order-source - guard that the layer-order document model
// (sections 4-7 of the layer-order design note) is the single source of
// panel order / map z / panel blocks in production code. Three legacy
// representations must not return: the v2 folder layout (layer_layout /
// FOLDER_LAYOUT_VERSION / roleBlocks), the saved flat id list
// (the pre-aggregation layer_state order / LayerOrder / savedOrder), and the
// one-way delete set (layer_state.removed / removedIds). No code may mutate the registry to
// change order (LayerInfoRegistry.reorder is deleted), a projection must not
// drop nested children with a kind==="layer" filter, and the move/drag path
// must route through the single applyCommand entry, never a legacy apply. The
// order doc itself has exactly two write sites (init seed + applyCommand); a
// derived cache writing the doc back is a second truth and stays red.
//
// Identifiers are matched as whole words on comment/string-stripped code, so
// prose and C§-class strings cannot false-positive. layer_layout is a
// localStorage key (a string literal), so it is scanned on raw source -
// stripping strings would hide it. Names that merely resemble the legacy
// tokens are deliberately NOT forbidden: forgetSavedOrder (kept public API,
// section 13), RECORD_VERSION (the control's own record, unrelated to layout), jsonv2 (nominatim
// format string) and SVG path v instructions are not version numbers.
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const JS_ROOT = join(process.cwd(), "foliplus", "js");
const EXEMPT_DIRS = new Set(["node_modules", "dist", "coverage", ".agents"]);

// Legacy layer-order identifiers that must not appear in production code.
const FORBIDDEN_IDENTIFIERS: { token: string; why: string }[] = [
  {
    token: "FOLDER_LAYOUT_VERSION",
    why: "legacy versioned folder-layout record (section 8)",
  },
  { token: "savedOrder", why: "layer_state.order flat id list (section 8)" },
  { token: "removedIds", why: "layer_state.removed one-way delete set (section 8)" },
  { token: "LayerOrder", why: "legacy saved-order class (section 6)" },
  { token: "roleBlocks", why: "legacy folder-layout block projection (section 6)" },
];

// localStorage keys that must not be referenced (they are string literals).
const FORBIDDEN_STORAGE_KEYS: { token: string; why: string }[] = [
  { token: "layer_layout", why: "legacy v2 folder-layout storage key (section 8)" },
];

// The one reviewed exception: the delete-only legacy cleanup must name each
// retired key. Exact per token (file + count), never a file-wide exemption.
const STORAGE_KEY_ALLOWANCE: Record<string, { file: string; count: number }> = {
  layer_layout: { file: "core/layer/model/layerDoc.ts", count: 1 },
};

// Manual scanner: replace comments and string literals with spaces so only
// identifiers remain. No regex, so the guard cannot be fooled by a string that
// merely mentions a forbidden name (C§ classes, prose, format strings).
function strip(src: string): string {
  const out = src.split("");
  let i = 0;
  const n = src.length;
  const blank = (from: number, to: number) => {
    for (let k = from; k < to; k += 1) {
      if (out[k] !== "\n" && out[k] !== "\r") out[k] = " ";
    }
  };
  while (i < n) {
    const ch = src[i];
    const next = src[i + 1];
    if (ch === "/" && next === "/") {
      let j = i;
      while (j < n && src[j] !== "\n") j += 1;
      blank(i, j);
      i = j;
    } else if (ch === "/" && next === "*") {
      let j = i + 2;
      while (j < n && !(src[j] === "*" && src[j + 1] === "/")) j += 1;
      blank(i, Math.min(n, j + 2));
      i = Math.min(n, j + 2);
    } else if (ch === '"' || ch === "'") {
      const q = ch;
      let j = i + 1;
      while (j < n) {
        if (src[j] === "\\") {
          j += 2;
          continue;
        }
        if (src[j] === q) break;
        j += 1;
      }
      blank(i, Math.min(n, j + 1));
      i = Math.min(n, j + 1);
    } else if (ch === "`") {
      let j = i + 1;
      while (j < n) {
        if (src[j] === "\\") {
          j += 2;
          continue;
        }
        if (src[j] === "`") break;
        j += 1;
      }
      blank(i, Math.min(n, j + 1));
      i = Math.min(n, j + 1);
    } else {
      i += 1;
    }
  }
  return out.join("");
}

// Comment-only stripper: removes comments but KEEPS string literals visible.
// Used for the kind-filter check, which must see the "layer" literal.
function stripComments(src: string): string {
  const out = src.split("");
  let i = 0;
  const n = src.length;
  const blank = (from: number, to: number) => {
    for (let k = from; k < to; k += 1) {
      if (out[k] !== "\n" && out[k] !== "\r") out[k] = " ";
    }
  };
  while (i < n) {
    const ch = src[i];
    const next = src[i + 1];
    if (ch === "/" && next === "/") {
      let j = i;
      while (j < n && src[j] !== "\n") j += 1;
      blank(i, j);
      i = j;
    } else if (ch === "/" && next === "*") {
      let j = i + 2;
      while (j < n && !(src[j] === "*" && src[j + 1] === "/")) j += 1;
      blank(i, Math.min(n, j + 2));
      i = Math.min(n, j + 2);
    } else {
      i += 1;
    }
  }
  return out.join("");
}

function isWordChar(ch: string): boolean {
  return /[A-Za-z0-9_]/.test(ch);
}

// Count whole-word occurrences of `token` in stripped code.
function countWord(code: string, token: string): number {
  let count = 0;
  let from = 0;
  while (from < code.length) {
    const idx = code.indexOf(token, from);
    if (idx < 0) break;
    const before = idx > 0 ? code[idx - 1] : "";
    const after = idx + token.length < code.length ? code[idx + token.length] : "";
    if (
      (before === "" || !isWordChar(before)) &&
      (after === "" || !isWordChar(after))
    ) {
      count += 1;
    }
    from = idx + token.length;
  }
  return count;
}

// Extract one function body from stripped code (brace counting). "" if absent.
function functionBody(code: string, name: string): string {
  // The name also appears as a facade key and as a call site, so prefer the
  // class-method declaration (two-space indent) over the first text hit.
  const declared = new RegExp(`^ {2}${name}\\s*\\(`, "m").exec(code);
  const start = declared ? declared.index : code.indexOf(`${name}(`);
  if (start < 0) return "";
  let i = code.indexOf("{", start);
  if (i < 0) return "";
  let depth = 0;
  for (; i < code.length; i += 1) {
    if (code[i] === "{") depth += 1;
    else if (code[i] === "}") {
      depth -= 1;
      if (depth === 0) return code.slice(start, i + 1);
    }
  }
  return code.slice(start);
}

/** Method ranges in stripped code: start of `name(` through the matching
 *  close brace. Used to attribute a doc write to its owning method. */
function methodRanges(code: string): { name: string; start: number; end: number }[] {
  const ranges: { name: string; start: number; end: number }[] = [];
  const re = /^ {2}(?:private\s+|public\s+|protected\s+)?([A-Za-z_$][\w$]*)\s*\(/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(code))) {
    // Skip the parameter list (which may itself contain object type literals)
    // to reach the method BODY brace — the first `{` can be a type literal.
    let i = m.index;
    let paren = 0;
    for (; i < code.length; i += 1) {
      if (code[i] === "(") paren += 1;
      else if (code[i] === ")") {
        paren -= 1;
        if (paren === 0) break;
      }
    }
    const open = code.indexOf("{", i);
    if (open < 0) continue;
    let depth = 0;
    let close = code.length - 1;
    for (let k = open; k < code.length; k += 1) {
      if (code[k] === "{") depth += 1;
      else if (code[k] === "}") {
        depth -= 1;
        if (depth === 0) {
          close = k;
          break;
        }
      }
    }
    ranges.push({ name: m[1], start: m.index, end: close });
  }
  return ranges;
}

/** Every ApplyPorts key must be wired to its single source. The key list comes
 *  from the interface, so a new port forces an assertion here and a stale
 *  assertion fails too; a port wired to the wrong source is invisible to a
 *  call-site count. */
const portViolations = (body: string, applySrc: string): string[] => {
  const out: string[] = [];
  const portsBlock = applySrc.match(/interface ApplyPorts \{([\s\S]*?)\n\}/)?.[1] ?? "";
  const portNames = [...portsBlock.matchAll(/^ {2}([A-Za-z_$][\w$]*)(?:\(|:)/gm)].map(
    m => m[1],
  );
  if (portNames.length === 0) return ["ApplyPorts not found"];
  const flat = strip(body).replace(/\s+/g, " ");
  const portWiring: Record<string, RegExp> = {
    current: /current: this\.orderDoc/,
    layers: /layers: this\.layerRegistry\.layers/,
    assign: /assign: doc => \{ this\.orderDoc = doc; \}/,
    commit:
      /commit: view => \{ this\.lastView = view; this\.folderViewValue = view\.folderView; this\.ui\?\.bumpPanelVersion\(\); \}/,
    normalizeGroups: /normalizeGroups: z => this\.layerRegistry\.normalizeGroups\(z\)/,
    persist: /persist: \(\) => this\.persistenceOrderDoc\.persistOrderDoc\(\)/,
    nextViewVersion: /nextViewVersion: \(\) => \+\+this\.viewVersion/,
    hasViewChangedListeners:
      /hasViewChangedListeners: \(\) => this\.events\.hasListeners\(EVENTS\.LAYER_VIEW_CHANGED\)/,
    rebuild: /rebuild: version => this\.rebuildPublicView\(version\)/,
    publish:
      /publish: \(version, hints\) => \{ void version; this\.publishViewChange\(this\.pendingViewHints \?\? hints\); \}/,
  };
  for (const name of portNames) {
    const re = portWiring[name];
    if (!re) {
      out.push(`${name}: port has no body assertion`);
    } else if (!re.test(flat)) {
      out.push(`${name}: port body does not match its single source`);
    }
  }
  for (const name of Object.keys(portWiring)) {
    if (!portNames.includes(name)) out.push(`${name}: stale port assertion`);
  }
  return out;
};

describe("order-source guard: one document model for order/z/blocks", () => {
  it("forbids legacy layer-order identifiers in production code", () => {
    // invariant-red: test:forbids legacy layer-order identifiers in production code
    const files = [
      ...walkFiles(JS_ROOT, { skip: EXEMPT_DIRS, extensions: [".ts", ".js"] }),
    ];
    // A scan over an empty tree would pass every toEqual([]) below vacuously.
    expect(files.length).toBeGreaterThan(0);
    const hits: string[] = [];
    for (const file of files) {
      const code = strip(readFileSync(file, "utf-8"));
      for (const { token, why } of FORBIDDEN_IDENTIFIERS) {
        const count = countWord(code, token);
        if (count > 0) {
          hits.push(`${relative(JS_ROOT, file)}: ${token} x${count} (${why})`);
        }
      }
    }
    expect(
      hits,
      `legacy layer-order identifiers must be gone:\n  ${hits.join("\n  ")}`,
    ).toEqual([]);
  });

  it("forbids legacy localStorage keys in production code", () => {
    const files = [
      ...walkFiles(JS_ROOT, { skip: EXEMPT_DIRS, extensions: [".ts", ".js"] }),
    ];
    // A scan over an empty tree would pass every toEqual([]) below vacuously.
    expect(files.length).toBeGreaterThan(0);
    const hits: string[] = [];
    for (const file of files) {
      const raw = readFileSync(file, "utf-8");
      for (const { token, why } of FORBIDDEN_STORAGE_KEYS) {
        const count = countWord(raw, token);
        const rel = relative(JS_ROOT, file).replace(/\\/g, "/");
        const allowance = STORAGE_KEY_ALLOWANCE[token];
        const allowed = allowance?.file === rel ? allowance.count : 0;
        if (count > allowed) {
          hits.push(`${relative(JS_ROOT, file)}: ${token} x${count} (${why})`);
        }
      }
    }
    expect(
      hits,
      `legacy localStorage keys must be gone:\n  ${hits.join("\n  ")}`,
    ).toEqual([]);
  });

  it("keeps every storage-key allowance non-stale", () => {
    // An allowance that no longer masks a real occurrence is a silent
    // permission: fail loudly instead.
    for (const [token, { file, count }] of Object.entries(STORAGE_KEY_ALLOWANCE)) {
      const raw = readFileSync(join(JS_ROOT, file), "utf-8");
      expect(countWord(raw, token), `${file}: ${token}`).toBe(count);
    }
  });

  it("forbids registry reorder mutations", () => {
    const files = [
      ...walkFiles(JS_ROOT, { skip: EXEMPT_DIRS, extensions: [".ts", ".js"] }),
    ];
    // A scan over an empty tree would pass every toEqual([]) below vacuously.
    expect(files.length).toBeGreaterThan(0);
    const hits: string[] = [];
    for (const file of files) {
      const code = strip(readFileSync(file, "utf-8"));
      const re = "reorder";
      let count = 0;
      let from = 0;
      while (from < code.length) {
        const idx = code.indexOf(`${re}(`, from);
        if (idx < 0) break;
        const before = idx > 0 ? code[idx - 1] : "";
        if (before === "" || !isWordChar(before)) count += 1;
        from = idx + re.length;
      }
      if (count > 0) {
        hits.push(
          `${relative(JS_ROOT, file)}: reorder() x${
            count
          } (section 6: LayerInfoRegistry.reorder is deleted)`,
        );
      }
    }
    expect(
      hits,
      `no code may mutate the registry to change order:\n  ${hits.join("\n  ")}`,
    ).toEqual([]);
  });

  it("forbids kind filter-drops in projections", () => {
    const files = [
      ...walkFiles(JS_ROOT, { skip: EXEMPT_DIRS, extensions: [".ts", ".js"] }),
    ];
    // A scan over an empty tree would pass every toEqual([]) below vacuously.
    expect(files.length).toBeGreaterThan(0);
    const hits: string[] = [];
    for (const file of files) {
      const code = stripComments(readFileSync(file, "utf-8"));
      const call = ".filter(";
      let from = 0;
      let count = 0;
      while (from < code.length) {
        const idx = code.indexOf(call, from);
        if (idx < 0) break;
        const window = code.slice(idx, idx + 160);
        if (
          window.includes("kind") &&
          window.includes("=== ") &&
          window.includes('"layer"')
        ) {
          count += 1;
        }
        from = idx + call.length;
      }
      if (count > 0) {
        hits.push(
          `${relative(JS_ROOT, file)}: kind filter-drop x${
            count
          } (section 6: blocks() is kind-generic)`,
        );
      }
    }
    expect(
      hits,
      `a projection must not drop nested children with a kind filter:\n  ${hits.join(
        "\n  ",
      )}`,
    ).toEqual([]);
  });

  it("keeps the first-rank literal and the order storage suffix single-sourced", () => {
    const files = [
      ...walkFiles(JS_ROOT, { skip: EXEMPT_DIRS, extensions: [".ts", ".js"] }),
    ];
    // A scan over an empty tree would pass every toEqual([]) below vacuously.
    expect(files.length).toBeGreaterThan(0);
    const allowRank = "core/layer/model/order.ts";
    const allowStorage = "core/layer/model/layerDoc.ts";
    const rankLiteral = /["'`]a0["'`]/g;
    const storageLiteral = /["'`](?:layer_order|layer_doc)["'`]/g;
    const hits: string[] = [];
    for (const file of files) {
      const rel = relative(JS_ROOT, file).replaceAll("\\", "/");
      const code = stripComments(readFileSync(file, "utf-8"));
      const ranks = (code.match(rankLiteral) ?? []).length;
      if (ranks > 0 && rel !== allowRank) {
        hits.push(`${rel}: first-rank literal x${ranks} (rankStart owns it)`);
      }
      const keys = (code.match(storageLiteral) ?? []).length;
      if (keys > 0 && rel !== allowStorage) {
        hits.push(`${rel}: LayerDoc key literal x${keys} (layerDoc.ts owns the keys)`);
      }
    }
    const owners: Record<string, RegExp> = {
      [allowRank]: rankLiteral,
      [allowStorage]: storageLiteral,
    };
    const staleOwners = (sources: Map<string, string>): string[] =>
      Object.entries(owners)
        .filter(([rel, re]) => !(sources.get(rel) ?? "").match(re))
        .map(([rel]) => `${rel}: owner no longer holds its literal`);
    const ownerSources = new Map([
      [allowRank, stripComments(readFileSync(join(JS_ROOT, allowRank), "utf-8"))],
      [allowStorage, stripComments(readFileSync(join(JS_ROOT, allowStorage), "utf-8"))],
    ]);
    expect(staleOwners(ownerSources)).toEqual([]);
    // Teeth: an owner that stops spelling its literal is reported, never
    // silently exempted.
    expect(staleOwners(new Map([[allowRank, "const x = 1;"]]))).toEqual([
      `${allowRank}: owner no longer holds its literal`,
      `${allowStorage}: owner no longer holds its literal`,
    ]);
    expect(
      hits,
      `the first rank and the order storage key have exactly one owner:\n  ${hits.join("\n  ")}`,
    ).toEqual([]);
  });

  it("routes order commands through the validated dispatch port", () => {
    const controller = readFileSync(
      join(JS_ROOT, "control", "LayerControl", "controller.ts"),
      "utf-8",
    );
    const range = methodRanges(controller).find(r => r.name === "applyCommand");
    expect(range, "applyCommand must exist").toBeDefined();
    const body = controller.slice(range!.start, range!.end);
    expect(countWord(body, "dispatchCommand")).toBe(1);
    expect(countWord(body, "applyOrder"), "no direct apply in control").toBe(0);
    expect(body).toMatch(/assign\s*:/);
    expect(body).toMatch(/commit\s*:/);
    expect(body).toMatch(/normalizeGroups\s*:/);
    const calls = body.match(/\b(?:resolveOrderViewOf|presentOf)\s*\(/g) ?? [];
    expect(calls, "no direct resolver call in control").toEqual([]);
    expect(body).toMatch(
      /persist\s*:\s*\(\)\s*=>\s*this\.persistenceOrderDoc\.persistOrderDoc/,
    );
    expect(body).toMatch(/nextViewVersion\s*:\s*\(\)\s*=>\s*\+\+this\.viewVersion/);
    expect(body).toMatch(/rebuild\s*:\s*version\s*=>\s*this\.rebuildPublicView/);
    const command = readFileSync(
      join(JS_ROOT, "core", "layer", "command", "dispatch.ts"),
      "utf-8",
    );
    expect(
      command.match(/\bapplyOrder\s*\(/g) ?? [],
      "one apply pipeline",
    ).toHaveLength(1);
    expect(command).toMatch(/validateCommand\(cmd\)/);
    expect(command).toMatch(/isOrderDoc\(cmd\.doc\)/);

    const applySrc = readFileSync(
      join(JS_ROOT, "core", "layer", "command", "apply.ts"),
      "utf-8",
    );
    expect(portViolations(body, applySrc), "every dispatch port body").toEqual([]);
  });

  it("turns RED when a dispatch port body is rewired", () => {
    const controller = readFileSync(
      join(JS_ROOT, "control", "LayerControl", "controller.ts"),
      "utf-8",
    );
    const range = methodRanges(controller).find(r => r.name === "applyCommand")!;
    const body = controller.slice(range.start, range.end);
    const applySrc = readFileSync(
      join(JS_ROOT, "core", "layer", "command", "apply.ts"),
      "utf-8",
    );
    const mutated = body.replace(
      "persist: () => this.persistenceOrderDoc.persistOrderDoc()",
      "persist: () => {}",
    );
    expect(mutated).not.toBe(body);
    expect(portViolations(mutated, applySrc)).toContain(
      "persist: port body does not match its single source",
    );
  });

  it("writes the order document only at the init seed and in applyCommand", () => {
    // The doc is the single order source: the only legitimate writes are the
    // setOrderDoc storage seed port and the dispatch funnel's post-command
    // assignment. A derived cache writing the doc back (saveOrder's old
    // registry → doc rerank) is a second truth and must stay red.
    const controller = readFileSync(
      join(JS_ROOT, "control", "LayerControl", "controller.ts"),
      "utf-8",
    );
    const code = strip(controller);
    const ranges = methodRanges(code);
    const hits: string[] = [];
    const write = /this\.orderDoc\s*=/g;
    let m: RegExpExecArray | null;
    while ((m = write.exec(code))) {
      const at = m.index;
      const owner = ranges
        .filter(r => r.start <= at && at <= r.end)
        .sort((a, b) => a.end - a.start - (b.end - b.start))[0]?.name;
      if (owner === "setOrderDoc" || owner === "applyCommand") continue;
      const line = code.slice(0, at).split("\n").length;
      const text = code.slice(at, code.indexOf("\n", at)).trim();
      hits.push(`line ${line} in ${owner ?? "<top-level>"}(): ${text}`);
    }
    expect(
      hits,
      `the order doc has exactly two write funnels (setOrderDoc seed + applyCommand):\n  ${hits.join("\n  ")}`,
    ).toEqual([]);
  });

  it("keeps legacy order-apply out of the move/drag path", () => {
    // The move/drag methods now live in domain/orderCommand.ts; scan both
    // surfaces so a relocation cannot turn this guard into an empty pass.
    const orderSources = [
      "control/LayerControl/controller.ts",
      "control/LayerControl/domain/orderCommand.ts",
    ].map(rel => strip(readFileSync(join(JS_ROOT, rel), "utf-8")));
    const partCode = orderSources[1];
    expect(partCode, "orderCommand must not write this.orderDoc directly").not.toMatch(
      /this\.orderDoc\s*=/,
    );
    const moveDragFns = [
      "commitReorder",
      "reorderLayer",
      "moveLayerUp",
      "moveLayerDown",
      "bringLayerToFront",
      "moveLayerToFolder",
      "moveLayerToRoot",
      "moveLayerToRootAt",
    ];
    const hits: string[] = [];
    let found = 0;
    for (const fn of moveDragFns) {
      const body =
        orderSources
          .map(src => functionBody(src, fn))
          .find(candidate => candidate.length > 0) ?? "";
      if (body.length === 0) continue;
      found += 1;
      for (const token of [
        "applySavedOrder",
        "orderApplySavedOrder",
        "replaySavedOrder",
      ]) {
        if (body.includes(token)) {
          hits.push(`${fn}: contains ${token}`);
        }
      }
    }
    expect(
      found,
      "move/drag methods must exist in one scanned file",
    ).toBeGreaterThanOrEqual(6);
    expect(
      hits,
      `move/drag must go through the single applyCommand entry:\n  ${hits.join("\n  ")}`,
    ).toEqual([]);
  });
});

//===========================================================================

// Pricing has one owner: the slot formula (index, count, role) is built only
// in domain/orchestration, and controller no longer calls zFor itself. A
// second slot literal or a new zFor entry in control/LayerControl is the
// "second pricing entry" this pins out.
describe("z-slot single source", () => {
  const LAYER_CONTROL = join(JS_ROOT, "control", "LayerControl");

  const scanPricing = (sources: Record<string, string>) => {
    const slotAtFiles: string[] = [];
    const slotHits: string[] = [];
    const zForFiles: string[] = [];
    const zForImports: string[] = [];
    for (const [rel, src] of Object.entries(sources)) {
      const code = strip(src);
      // The slot constructor and everyone who reads it live in one file.
      if (/\bslotAt\s*\(/.test(code)) slotAtFiles.push(rel);
      if (code.includes("count: this.layers.length")) slotHits.push(rel);
      if (/\bzFor\s*\(/.test(code)) zForFiles.push(rel);
      // The call scan cannot see an import that is not called yet; the
      // controller must not even gain the pricing entry point. A re-export
      // and a destructured dynamic import are the same gain, so they count.
      if (
        /(?:import|export)[^;]*\bzFor\b[^;]*from/.test(code) ||
        /\{[^}]*\bzFor\b[^}]*\}\s*=\s*(?:await\s*)?import\s*\(/.test(code)
      ) {
        zForImports.push(rel);
      }
    }
    return {
      slotAtFiles: slotAtFiles.sort(),
      slotHits: slotHits.sort(),
      zForFiles: zForFiles.sort(),
      zForImports: zForImports.sort(),
    };
  };

  const realSources = (): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const file of walkFiles(LAYER_CONTROL, {
      skip: EXEMPT_DIRS,
      extensions: [".ts", ".js"],
    })) {
      out[relative(JS_ROOT, file).replaceAll("\\", "/")] = readFileSync(file, "utf8");
    }
    expect(Object.keys(out).length).toBeGreaterThan(0);
    return out;
  };

  it("keeps the slot formula and its zFor callers to one owner", () => {
    expect(scanPricing(realSources())).toEqual({
      slotAtFiles: ["control/LayerControl/domain/orchestration.ts"],
      slotHits: ["control/LayerControl/domain/orchestration.ts"],
      zForFiles: [
        "control/LayerControl/domain/orchestration.ts",
        "control/LayerControl/ui/focus/pane.ts",
      ],
      zForImports: [
        "control/LayerControl/domain/orchestration.ts",
        "control/LayerControl/ui/focus/pane.ts",
      ],
    });
  });

  it("a second slot formula is RED", () => {
    const sources = realSources();
    const controller = "control/LayerControl/controller.ts";
    sources[controller] +=
      "\nconst slot = { index: 0, count: this.layers.length, role };\n";
    expect(scanPricing(sources).slotHits).toContain(controller);
  });

  it("a second zFor pricing entry is RED", () => {
    const sources = realSources();
    const controller = "control/LayerControl/controller.ts";
    sources[controller] += "\nconst z = zFor({ index: 0, count: 1, role });\n";
    expect(scanPricing(sources).zForFiles).toContain(controller);
  });

  it("a second slotAt caller is RED", () => {
    const sources = realSources();
    const controller = "control/LayerControl/controller.ts";
    sources[controller] += "\nconst z = this.slotAt(0, role);\n";
    expect(scanPricing(sources).slotAtFiles).toContain(controller);
  });

  it("a zFor import in the controller is RED even without a call", () => {
    const sources = realSources();
    const controller = "control/LayerControl/controller.ts";
    sources[controller] += '\nimport { zFor } from "#core/layer/index.js";\n';
    expect(scanPricing(sources).zForImports).toContain(controller);
  });

  it("a zFor re-export or dynamic-import alias is RED too", () => {
    const controller = "control/LayerControl/controller.ts";
    const reExport = realSources();
    reExport[controller] += '\nexport { zFor } from "#core/layer/index.js";\n';
    expect(scanPricing(reExport).zForImports).toContain(controller);

    const dynamic = realSources();
    dynamic[controller] += '\nconst { zFor } = await import("#core/layer/index.js");\n';
    expect(scanPricing(dynamic).zForImports).toContain(controller);
  });

  // The z policy is a table, not a habit: the three-family ladder lives in
  // css/common/token.css and the layer ladder in core/layer/runtime/z.ts.
  // order-source is the only guard that names zFor/zIndex, so the table pin
  // lives here instead of a second guard file.
  describe("z policy table and DOM z writers", () => {
    const TOKEN_CSS = join(process.cwd(), "foliplus", "css", "common", "token.css");

    /** [value, family] rows of the three-family ladder, in document order. */
    const parseZFamilies = (css: string): string[] => {
      const start = css.indexOf("Z-index");
      if (start === -1) return [];
      const rows: string[] = [];
      for (const line of css.slice(start).split("\n")) {
        const m = line.match(/^\s{5,}(\S+)\s{2,}(layer|control|export) z\b/);
        if (m) rows.push(`${m[1]} ${m[2]}`);
      }
      return rows;
    };

    // The one ladder: every row's value and family, in order. Editing a number
    // or moving a family is RED here, not only in a rendered-page test.
    const Z_FAMILY_ROWS = [
      "200+n·10 layer",
      "600+n·10 layer",
      "1001 control",
      "9490 export",
      "8990 layer",
      "9000 layer",
      "9500+N export",
      "9700 export",
      "9990 control",
      "10000 control",
      "99999 control",
      "100000 control",
    ];

    /** A DOM z write must name its price owner; a raw number is a second formula. */
    const pricedKind = (rhs: string): string => {
      if (/zFor\s*\(/.test(rhs)) return "zFor";
      if (/NATIVE_PANE_Z_OFFSET/.test(rhs)) return "nativePane";
      if (/FOCUS_Z/.test(rhs)) return "focus";
      if (/^String\(z\)$/.test(rhs)) return "focusLift";
      if (/zIndexBase\s*\(/.test(rhs)) return "hint";
      if (/^String\(base \+ \d+\)$/.test(rhs)) return "panelChrome";
      if (/^orig$/.test(rhs) || /^z$/.test(rhs)) return "restore";
      if (/^\s*"?\s*"?$/.test(rhs)) return "clear";
      return "UNPRICED";
    };

    /** file -> sorted write kinds, and read count per file. Multi-line RHS is
     *  joined up to the terminating semicolon before it is priced. */
    const scanZ = (sources: Record<string, string>) => {
      const writes: Record<string, string[]> = {};
      const reads: Record<string, number> = {};
      for (const [rel, src] of Object.entries(sources)) {
        const lines = strip(src).split(/\r?\n/);
        for (let i = 0; i < lines.length; i += 1) {
          // Compound assignments are writes too: a ||= / += that the scan
          // counted as a read would slip past the named-owner check.
          const start = lines[i].match(
            /\.style\.zIndex\s*(\|\|=|\+=|\?\?=|-=|&=|\*=|=)\s*(.*)$/,
          );
          if (!start) {
            if (/\.style\.zIndex\b/.test(lines[i])) reads[rel] = (reads[rel] ?? 0) + 1;
            continue;
          }
          const operator = start[1];
          let rhs = start[2];
          for (let j = i; !rhs.includes(";") && j + 1 < lines.length; j += 1) {
            rhs += ` ${lines[j + 1].trim()}`;
            i = j + 1;
          }
          const kind =
            operator === "="
              ? pricedKind(rhs.split(";")[0].trim())
              : `compound:${operator}`;
          (writes[rel] ??= []).push(kind);
        }
      }
      for (const kinds of Object.values(writes)) kinds.sort();
      return { writes, reads };
    };

    /** The pure checker: a second formula anywhere in the scanned sources. */
    const findZViolations = (sources: Record<string, string>): string[] => {
      const { writes } = scanZ(sources);
      return Object.entries(writes).flatMap(([rel, kinds]) =>
        kinds.filter(k => k === "UNPRICED" || k.startsWith("compound:")).map(() => rel),
      );
    };

    const realSources = (): Record<string, string> => {
      const out: Record<string, string> = {};
      for (const file of walkFiles(JS_ROOT, {
        skip: EXEMPT_DIRS,
        extensions: [".ts"],
      })) {
        out[relative(JS_ROOT, file).replaceAll("\\", "/")] = readFileSync(file, "utf8");
      }
      return out;
    };

    it("pins the three-family z ladder in token.css", () => {
      const rows = parseZFamilies(readFileSync(TOKEN_CSS, "utf8"));
      expect(rows.length).toBeGreaterThan(0);
      expect(rows).toEqual(Z_FAMILY_ROWS);
    });

    it("every DOM z write names its price owner and every read is allowlisted", () => {
      const { writes, reads } = scanZ(realSources());
      expect(Object.keys(writes).length).toBeGreaterThan(0);
      // Exact both ways: a new writer, a dropped writer, or a changed kind is
      // RED. Each entry is a named owner, never a bare literal.
      expect(writes).toEqual({
        "control/LayerControl/domain/orchestration.ts": [
          "nativePane",
          "nativePane",
          "nativePane",
        ],
        "control/LayerControl/ui/focus/overlay.ts": ["focus"],
        "control/LayerControl/ui/focus/pane.ts": [
          "focusLift",
          "restore",
          "restore",
          "zFor",
        ],
        "core/layer/runtime/layerFactory.ts": ["zFor"],
        "core/layer/runtime/layerSurface.ts": ["restore", "zFor"],
        "core/layer/runtime/pane.ts": ["zFor"],
        "core/overlay/hint.ts": ["hint"],
        "ui/panel/fold.ts": ["clear", "clear", "panelChrome", "panelChrome"],
      });
      // Reading an inline z is only the focus lift's save/restore and the
      // surface's override snapshot.
      expect(reads).toEqual({
        "control/LayerControl/ui/focus/pane.ts": 2,
        "core/layer/runtime/layerSurface.ts": 1,
      });
    });

    it("a second z formula in a resolve module is RED (the old scan stays green)", () => {
      const sources = realSources();
      const injected = {
        ...sources,
        "core/layer/resolve/view.ts": `${sources["core/layer/resolve/view.ts"]}\npane.style.zIndex = String(123);\n`,
      };
      // The old pricing scan cannot tell the two source maps apart: it looks for
      // zFor/slotAt, not for a raw zIndex formula. That blind spot is the gap.
      expect(scanPricing(injected)).toEqual(scanPricing(sources));
      expect(findZViolations(injected)).toEqual(["core/layer/resolve/view.ts"]);
      expect(findZViolations(sources)).toEqual([]);
    });

    it("a compound z assignment is RED, not counted as a read", () => {
      // ||= / += still write the inline z; a scan that only knows "=" would
      // count them as reads and let a second formula through.
      for (const op of ["||=", "+=", "??="]) {
        expect(
          findZViolations({
            "core/layer/resolve/view.ts": `pane.style.zIndex ${op} "1";`,
          }),
        ).toEqual(["core/layer/resolve/view.ts"]);
      }
      // A plain "=" with an owned price stays green.
      expect(
        findZViolations({
          "core/layer/runtime/pane.ts": "pane.style.zIndex = String(zFor({}));",
        }),
      ).toEqual([]);
    });
  });
});
