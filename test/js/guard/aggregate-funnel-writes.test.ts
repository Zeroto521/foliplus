// test/js/guard/aggregate-funnel-writes — visibility-input writes stay in funnels that bump panelVersion; folds never bump.
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const JS_ROOT = join(process.cwd(), "foliplus", "js");
const EXEMPT = new Set(["node_modules", "dist", "coverage", ".agents"]);

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (EXEMPT.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else if (entry.name.endsWith(".ts")) yield full;
  }
}
const realSources = (): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const file of walk(JS_ROOT)) {
    out[relative(JS_ROOT, file).replace(/\\/g, "/")] = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  }
  return out;
};

// Blank comments and strings: prose mentions of a write never count.
const strip = (src: string): string => {
  const out = src.split("");
  const blank = (a: number, b: number) => {
    for (let k = a; k < b; k += 1) if (out[k] !== "\n" && out[k] !== "\r") out[k] = " ";
  };
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "/" && src[i + 1] === "/") {
      let j = i;
      while (j < src.length && src[j] !== "\n") j += 1;
      blank(i, j);
      i = j;
    } else if (ch === "/" && src[i + 1] === "*") {
      let j = i + 2;
      while (j < src.length && !(src[j] === "*" && src[j + 1] === "/")) j += 1;
      blank(i, Math.min(src.length, j + 2));
      i = Math.min(src.length, j + 2);
    } else if (ch === '"' || ch === "'" || ch === "\u0060") {
      const q = ch;
      let j = i + 1;
      while (j < src.length) {
        if (src[j] === "\\") {
          j += 2;
          continue;
        }
        if (src[j] === q) break;
        j += 1;
      }
      blank(i, Math.min(src.length, j + 1));
      i = Math.min(src.length, j + 1);
    } else i += 1;
  }
  return out.join("");
};

interface Range {
  start: number;
  end: number;
}
// Only a DEFINITION counts: after the parameter list, the next brace must
// appear before any semicolon, so a call site cannot absorb another body.
const functionRange = (code: string, name: string): Range | undefined => {
  const re = new RegExp(`\\b${name}\\s*=?\\s*\\(`, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(code))) {
    const paren = m.index + m[0].length - 1;
    let depth = 0;
    let after = -1;
    for (let k = paren; k < code.length; k += 1) {
      if (code[k] === "(") depth += 1;
      else if (code[k] === ")") {
        depth -= 1;
        if (depth === 0) {
          after = k;
          break;
        }
      }
    }
    if (after < 0) continue;
    const open = code.indexOf("{", after);
    if (open < 0 || open - after > 200) continue;
    if (code.slice(after + 1, open).includes(";")) continue;
    depth = 0;
    for (let k = open; k < code.length; k += 1) {
      if (code[k] === "{") depth += 1;
      else if (code[k] === "}") {
        depth -= 1;
        if (depth === 0) return { start: m.index, end: k };
      }
    }
  }
  return undefined;
};

interface Rule {
  token: string;
  file: string;
  funnels: string[];
  why: string;
  versioned: boolean;
}
const RULES: Rule[] = [
  {
    token: "intentStore.set(",
    file: "control/LayerControl/ui/state.ts",
    funnels: ["setVisibleIntent"],
    why: "user visibility must bump",
    versioned: true,
  },
  {
    token: "runtimeStore.setAuthorVisible(",
    file: "control/LayerControl/ui/index.ts",
    funnels: ["setAuthorVisible"],
    why: "author defaults must bump",
    versioned: true,
  },
  {
    token: "this.orderDoc =",
    file: "control/LayerControl/controller.ts",
    funnels: ["init", "applyDoc"],
    why: "order doc writes happen only in init/applyDoc",
    versioned: true,
  },
  {
    token: "listPanel.foldedRoles[",
    file: "control/LayerControl/ui/listPanel/drag.ts",
    funnels: ["toggleFold"],
    why: "role folds stay version-free",
    versioned: false,
  },
  {
    token: "listPanel.foldedFolders[",
    file: "control/LayerControl/ui/listPanel/drag.ts",
    funnels: ["toggleFolderFold"],
    why: "folder folds stay version-free",
    versioned: false,
  },
  {
    token: "listPanel.foldedFolders[",
    file: "control/LayerControl/ui/overlayPanel/menu.ts",
    funnels: ["setAllFoldersFolded"],
    why: "expand-all stays version-free",
    versioned: false,
  },
];

const violations = (sources: Record<string, string>): string[] => {
  const hits: string[] = [];
  const stripped = new Map<string, string>();
  for (const [rel, src] of Object.entries(sources)) stripped.set(rel, strip(src));
  const codes = new Map<string, Map<string, Range>>();
  for (const [rel, code] of stripped) {
    const ranges = new Map<string, Range>();
    for (const rule of RULES) {
      for (const fn of rule.funnels) {
        const r = functionRange(code, fn);
        if (r) ranges.set(fn, r);
      }
    }
    codes.set(rel, ranges);
  }
  // Any occurrence of a rule token must be inside SOME rule's legal funnel.
  for (const rule of RULES) {
    for (const [rel, code] of stripped) {
      let from = 0;
      while (from < code.length) {
        const at = code.indexOf(rule.token, from);
        if (at < 0) break;
        const legal = RULES.filter(r => r.token === rule.token && r.file === rel).some(
          r =>
            r.funnels.some(fn => {
              const range = codes.get(rel)?.get(fn);
              return !!range && range.start <= at && at <= range.end;
            }),
        );
        if (!legal) {
          const line = code.slice(0, at).split("\n").length;
          hits.push(`${rel}:${line} ${rule.token} outside its funnel — ${rule.why}`);
        }
        from = at + rule.token.length;
      }
    }
  }
  // Funnel liveness: each named funnel exists, performs its write, and bumps only when versioned.
  for (const rule of RULES) {
    const code = stripped.get(rule.file);
    if (code === undefined) {
      hits.push(`missing source ${rule.file}`);
      continue;
    }
    for (const fn of rule.funnels) {
      const range = codes.get(rule.file)?.get(fn);
      if (!range) {
        hits.push(`${rule.file}: missing funnel ${fn}()`);
        continue;
      }
      const body = code.slice(range.start, range.end);
      if (!body.includes(rule.token)) {
        hits.push(`${rule.file}: funnel ${fn}() has no ${rule.token}`);
      }
      if (rule.versioned && fn !== "init" && !body.includes("bumpPanelVersion(")) {
        hits.push(`${rule.file}: funnel ${fn}() writes without bumpPanelVersion()`);
      }
      if (!rule.versioned && body.includes("bumpPanelVersion(")) {
        hits.push(`${rule.file}: fold funnel ${fn}() bumps panelVersion`);
      }
    }
  }
  return hits;
};

describe("role-aggregate version funnels", () => {
  it("writes visibility inputs only in version-bumping funnels", () => {
    expect(
      violations(realSources()),
      "a count-affecting write escaped its funnel",
    ).toEqual([]);
  });
  it("never bumps the aggregate version from a fold funnel", () => {
    const sources = realSources();
    for (const file of [
      "control/LayerControl/ui/listPanel/drag.ts",
      "control/LayerControl/ui/overlayPanel/menu.ts",
    ]) {
      expect(strip(sources[file]), `${file} must stay version-free`).not.toContain(
        "bumpPanelVersion(",
      );
    }
  });
  it("goes RED when a visibility write escapes its funnel", () => {
    const sources = realSources();
    const file = "control/LayerControl/ui/color.ts";
    sources[file] = sources[file].replace(
      "const hideSolidBasemap = (ui: LayerUI) => {",
      'const hideSolidBasemap = (ui: LayerUI) => {\n  ui.intentStore.set("x", INTENT.VISIBLE, true);',
    );
    expect(violations(sources).some(h => h.includes("intentStore.set("))).toBe(true);
  });
  it("goes RED when a funnel writes without bumping", () => {
    const sources = realSources();
    const file = "control/LayerControl/ui/state.ts";
    sources[file] = sources[file].replace(
      "  ui.bumpPanelVersion();\n  if (persist)",
      "  if (persist)",
    );
    expect(
      violations(sources).some(h =>
        h.includes("funnel setVisibleIntent() writes without bump"),
      ),
    ).toBe(true);
  });
  it("goes RED when a fold funnel bumps the version", () => {
    const sources = realSources();
    const file = "control/LayerControl/ui/listPanel/drag.ts";
    sources[file] = sources[file].replace(
      "  ui.listPanel.foldedRoles[role] = !current;",
      "  ui.listPanel.foldedRoles[role] = !current;\n  ui.bumpPanelVersion();",
    );
    expect(
      violations(sources).some(h => h.includes("fold funnel toggleFold() bumps")),
    ).toBe(true);
  });
});
