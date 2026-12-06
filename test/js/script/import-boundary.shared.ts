// test/js/script/import-boundary.shared.ts — tree walk, path normalizers and the
// declaration scanner shared by the import-boundary guard aspects.
// The aspects (tier matrix, test/js barrel rule, core/layer runtime -> resolve
// sub-rule) judge different edges over the SAME tree walk and path normalizers.
// The aspects that need declaration kinds (test/js barrel, runtime -> resolve)
// share ONE import/export scanner, so a new spelling cannot bypass one of them;
// the tier matrix keeps its own regex matcher for #control and tier direction.
import { readFileSync, readdirSync } from "node:fs";
import { join, posix, resolve } from "node:path";

export const REPO_ROOT = resolve(".");
export const JS_ROOT = resolve(REPO_ROOT, "foliplus/js");

// "#foliplus/<layer>/x.js" and "#<layer>/x.js" name the same module; fold the
// longer spelling onto the short one before matching a rule.
export const canonical = (spec: string): string =>
  spec.startsWith("#foliplus/") ? `#${spec.slice("#foliplus/".length)}` : spec;

// ── Source walk ───────────────────────────────────────────────
const walk = (dir: string): string[] => {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walk(full));
    } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) {
      out.push(full);
    }
  }
  return out;
};

// This file scans the production tree (318 files / 3.2 MB) and test/js
// (424 files / 7.2 MB) in several tests, and every one of them used to walk +
// read the trees again. Under --coverage the repeated reads (and the per-import
// line-number slice below) pushed the test/js deep-import scan past its 10 s
// ceiling, so the walk and the file reads are cached for the run.
const walkCache = new Map<string, string[]>();
export const walkOnce = (dir: string): string[] => {
  let files = walkCache.get(dir);
  if (!files) {
    files = walk(dir);
    walkCache.set(dir, files);
  }
  return files;
};

const sourceCache = new Map<string, string>();
export const sourceOf = (file: string): string => {
  let src = sourceCache.get(file);
  if (src === undefined) {
    src = readFileSync(file, "utf-8");
    sourceCache.set(file, src);
  }
  return src;
};

export const RELATIVE_RE = /^\.{1,2}\//;
/** Newline offsets, built once per source: the old
 *  `src.slice(0, i).split("\n").length` per import is O(source) and made the
 *  walk quadratic on the 7.2 MB test tree once coverage slowed every line down. */
const newlineIndexes = (src: string): number[] => {
  const out: number[] = [];
  for (let k = 0; k < src.length; k++) if (src[k] === "\n") out.push(k);
  return out;
};

const lineOf = (newlines: readonly number[], at: number): number => {
  let lo = 0;
  let hi = newlines.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (newlines[mid] < at) lo = mid + 1;
    else hi = mid;
  }
  return lo + 1;
};

/** What a declaration clause binds at runtime. \`import type { A }\` and
 *  \`import { type A }\` bind nothing; a mixed clause keeps only the non-type
 *  names. Namespace (\`* as ns\`), star re-export (\`*\`) and default bindings are
 *  values. */
const clauseBindings = (
  clause: string,
): { typeOnly: boolean; valueBindings: string[] } => {
  if (/^\s*type\s/.test(clause)) return { typeOnly: true, valueBindings: [] };
  const named = /\{([\s\S]*)\}/.exec(clause);
  if (named) {
    const valueBindings = named[1]
      .split(",")
      .map(b => b.trim())
      .filter(b => b && !/^type\s/.test(b))
      .map(b => b.replace(/^[\w$]+\s+as\s+/, ""));
    return { typeOnly: valueBindings.length === 0, valueBindings };
  }
  const star = /\*\s*(?:as\s+([\w$]+))?/.exec(clause);
  if (star) return { typeOnly: false, valueBindings: [star[1] ?? "*"] };
  const def = /^\s*([\w$]+)/.exec(clause);
  return { typeOnly: false, valueBindings: def ? [def[1]] : [] };
};

/** Index of the \`from\` keyword at or after start, skipping string literals;
 *  -1 when the declaration has none. */
const findFrom = (src: string, start: number): number => {
  const n = src.length;
  let f = start;
  while (f < n) {
    const c = src[f];
    if (c === '"' || c === "'" || c === "\`") {
      const q = c;
      let ff = f + 1;
      while (ff < n) {
        if (src[ff] === "\\") {
          ff += 2;
          continue;
        }
        if (src[ff] === q) {
          ff++;
          break;
        }
        ff++;
      }
      f = ff;
      continue;
    }
    if (
      src.startsWith("from", f) &&
      !/[\w$]/.test(src[f - 1] || "") &&
      /[\s"']/.test(src[f + 4] || " ")
    ) {
      return f;
    }
    f++;
  }
  return -1;
};

export type RealImport = {
  spec: string;
  line: number;
  typeOnly: boolean;
  valueBindings: string[];
};

export const readRealImports = (
  src: string,
  options: { keepRelative?: boolean } = {},
): RealImport[] => {
  const out: RealImport[] = [];
  // The # alias is the normal spelling; a relative specifier is kept on request
  // so a sub-rule that judges a same-tree edge (runtime -> resolve) sees it.
  const keep = (spec: string): boolean =>
    spec.startsWith("#") || (options.keepRelative === true && RELATIVE_RE.test(spec));
  const newlines = newlineIndexes(src);
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === "/" && src[i + 1] === "/") {
      while (i < n && src[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      i += 2;
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      const q = c;
      i++;
      while (i < n) {
        if (src[i] === "\\") {
          i += 2;
          continue;
        }
        if (src[i] === q) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (src.startsWith("import", i) && !/[\w$]/.test(src[i - 1] || "")) {
      let k = i + 6;
      while (k < n && /\s/.test(src[k])) k++;
      if (src[k] === '"' || src[k] === "'") {
        const q2 = src[k];
        let k2 = k + 1;
        while (k2 < n && src[k2] !== q2) k2++;
        const spec = src.slice(k + 1, k2);
        const line = lineOf(newlines, i);
        if (keep(spec)) out.push({ spec, line, typeOnly: false, valueBindings: [] });
        i = k2 + 1;
        continue;
      }
      // `import("...")` — dynamic import, resolved at call time.
      if (src[k] === "(") {
        let d = k + 1;
        while (d < n && /\s/.test(src[d])) d++;
        if (src[d] === '"' || src[d] === "'") {
          const qd = src[d];
          let d2 = d + 1;
          while (d2 < n && src[d2] !== qd) d2++;
          const spec = src.slice(d + 1, d2);
          const line = lineOf(newlines, i);
          if (keep(spec)) out.push({ spec, line, typeOnly: false, valueBindings: [] });
          i = d2 + 1;
          continue;
        }
      }
      // `import x = require("...")` — import-equals.
      {
        let e = k;
        while (e < n && /[\w$]/.test(src[e])) e++;
        let eq = e;
        while (eq < n && /\s/.test(src[eq])) eq++;
        if (e > k && src[eq] === "=") {
          let rq = eq + 1;
          while (rq < n && /\s/.test(src[rq])) rq++;
          if (src.startsWith("require", rq)) {
            let p = rq + "require".length;
            while (p < n && /\s/.test(src[p])) p++;
            if (src[p] === "(") {
              p++;
              while (p < n && /\s/.test(src[p])) p++;
              if (src[p] === '"' || src[p] === "'") {
                const qe = src[p];
                let p2 = p + 1;
                while (p2 < n && src[p2] !== qe) p2++;
                const spec = src.slice(p + 1, p2);
                const line = lineOf(newlines, i);
                if (keep(spec)) {
                  out.push({ spec, line, typeOnly: false, valueBindings: [] });
                }
                i = p2 + 1;
                continue;
              }
            }
          }
        }
      }
      // Static import: import { ... } from "...", import * as X from "...".
      const f = findFrom(src, k);
      if (f >= 0) {
        let g = f + 4;
        while (g < n && /\s/.test(src[g])) g++;
        if (src[g] === '"' || src[g] === "'") {
          const qq = src[g];
          let g2 = g + 1;
          while (g2 < n && src[g2] !== qq) g2++;
          const spec = src.slice(g + 1, g2);
          const line = lineOf(newlines, i);
          if (keep(spec)) {
            out.push({ spec, line, ...clauseBindings(src.slice(i + 6, f)) });
          }
          i = g2 + 1;
          continue;
        }
      }
      i = k;
      continue;
    }
    // Re-export spellings: export { ... } from, export * from,
    // export type { ... } from. A re-export is the same edge as an import.
    if (src.startsWith("export", i) && !/[\w$]/.test(src[i - 1] || "")) {
      let k = i + 6;
      while (k < n && /\s/.test(src[k])) k++;
      const rest = src.slice(k, k + 16);
      if (/^\{/.test(rest) || /^\*/.test(rest) || /^type\s*[{*]/.test(rest)) {
        const f = findFrom(src, k);
        if (f >= 0) {
          let g = f + 4;
          while (g < n && /\s/.test(src[g])) g++;
          if (src[g] === '"' || src[g] === "'") {
            const qq = src[g];
            let g2 = g + 1;
            while (g2 < n && src[g2] !== qq) g2++;
            const spec = src.slice(g + 1, g2);
            const line = lineOf(newlines, i);
            if (keep(spec)) {
              out.push({ spec, line, ...clauseBindings(src.slice(i + 6, f)) });
            }
            i = g2 + 1;
            continue;
          }
        }
      }
      i = k;
      continue;
    }
    i++;
  }
  return out;
};

// Resolve a relative specifier to the repo-relative path it names.
// Returns null when the path climbs out of foliplus/js: it then names no tier
// and cannot be judged by the layer matrix (reported separately).
export const resolveRelative = (fromRel: string, spec: string): string | null => {
  const target = posix.normalize(posix.join(posix.dirname(fromRel), spec));
  return target.startsWith("foliplus/js/") ? target : null;
};

// The alias an equivalent "#" import would use, so a relative import reaches
// the SAME rule path (tier direction, control namespace, barrel) as the alias.
export const aliasForTarget = (target: string): string | null => {
  const control = target.match(/^foliplus\/js\/control\/([A-Za-z0-9]+)\/(.+)$/);
  if (control) return `#control/${control[1]}/${control[2]}`;
  const tier = target.match(/^foliplus\/js\/(platform|ui|core)\/(.+)$/);
  if (tier) return `#${tier[1]}/${tier[2]}`;
  const root = target.match(/^foliplus\/js\/(.+)$/);
  return root ? `#foliplus/${root[1]}` : null;
};
