// test/js/guard/aggregate-funnel-writes — every visibility-input write channel stays in a funnel that bumps panelVersion; folds never bump.
import { walkFiles } from "./shared/source-scan.js";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const JS_ROOT = join(process.cwd(), "foliplus", "js");
const EXEMPT = new Set(["node_modules", "dist", "coverage", ".agents"]);

const realSources = (): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const file of walkFiles(JS_ROOT, { skip: EXEMPT, extensions: [".ts"] })) {
    // CI checks out LF; Windows working trees are CRLF. Normalise before both
    // the scan and any injected negative control (P1-1).
    out[relative(JS_ROOT, file).replace(/\\/g, "/")] = readFileSync(
      file,
      "utf8",
    ).replace(/\r\n/g, "\n");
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
  // Generic arrow definitions put `<T>` between the name and the parameter
  // list; method definitions put nothing. Both are bodies, call sites are not.
  const re = new RegExp(`\\b${name}\\s*(?:=\\s*)?(?:<[^<>]*>\\s*)?(?:=\\s*)?\\(`, "g");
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
    // Walk from the close paren to the body brace. A `: {` introduces a TS
    // return-type literal (which may contain `;`) and is skipped; any other
    // top-level `;` means this is a declaration/call, not a definition.
    let k = after + 1;
    let open = -1;
    while (k < code.length) {
      // A comma ends a call/declaration argument too: without it, a call
      // followed by a braced arrow in the same statement would absorb that
      // arrow's body as a fake funnel range.
      if (code[k] === ";" || code[k] === ",") break;
      if (code[k] === "{") {
        const before = code.slice(after + 1, k).replace(/\s/g, "");
        if (before.endsWith(":")) {
          let nested = 0;
          while (k < code.length) {
            if (code[k] === "{") nested += 1;
            else if (code[k] === "}" && --nested === 0) {
              k += 1;
              break;
            }
            k += 1;
          }
          continue;
        }
        open = k;
        break;
      }
      k += 1;
    }
    if (open < 0 || open - after > 400) continue;
    depth = 0;
    for (let j = open; j < code.length; j += 1) {
      if (code[j] === "{") depth += 1;
      else if (code[j] === "}") {
        depth -= 1;
        if (depth === 0) return { start: m.index, end: j };
      }
    }
  }
  return undefined;
};

// Every mutating method of the store is a write channel. A read method may be
// called anywhere; a NEW write method is rejected as unregistered until a rule
// with an explicit reason is added (no silent expansion of the write surface).
const INTENT_WRITES = new Set([
  "set",
  "setValue",
  "setRaw",
  "clear",
  "clearValue",
  "dropRow",
  "seedValues",
  "seedProvenance",
  "replaceProvenance",
  "replaceIntents",
  "clearAll",
]);
const RUNTIME_WRITES = new Set(["setAuthorVisible"]);

interface Rule {
  key: string;
  file: string;
  funnels: string[];
  versioned: boolean;
  why: string;
}
// Key = "<owner>.<method>" or "raw:<literal>". One rule per write *channel*,
// not per token spelling: setValue / setRaw / seedValues / clear / dropRow all
// reach intentVisibleOf and must be declared with their funnel and reason.
const RULES: Rule[] = [
  {
    key: "intentStore.set",
    file: "control/LayerControl/ui/state.ts",
    funnels: ["setVisibleIntent"],
    versioned: true,
    why: "user visibility (visible) must bump",
  },
  {
    key: "intentStore.clear",
    file: "control/LayerControl/ui/state.ts",
    funnels: ["clearVisibleIntent"],
    versioned: true,
    why: "visibility reset is the mirror of setVisibleIntent and must bump",
  },
  {
    key: "intentStore.mark",
    file: "control/LayerControl/ui/state.ts",
    funnels: ["markOverride"],
    versioned: false,
    why: "provenance only; the value write is setVisibleIntent",
  },
  {
    key: "intentStore.unmark",
    file: "control/LayerControl/ui/state.ts",
    funnels: ["unmarkOverride"],
    versioned: false,
    why: "provenance only; the visibility reset is setVisibleIntent",
  },
  {
    key: "intentStore.dropRow",
    file: "control/LayerControl/ui/state.ts",
    funnels: ["dropPersistedLayerState"],
    versioned: true,
    why: "dropRow clears visible intent; the funnel itself bumps (no order-slot dependency)",
  },
  {
    key: "intentStore.setValue",
    file: "control/LayerControl/ui/intent.ts",
    funnels: ["setIntent"],
    versioned: false,
    why: "name-only value helper; visible writes must use setVisibleIntent",
  },
  {
    key: "intentStore.clearValue",
    file: "control/LayerControl/ui/intent.ts",
    funnels: ["clearIntent", "dropIntent"],
    versioned: false,
    why: "name/style value clears; visible writes must use setVisibleIntent",
  },
  {
    key: "intentStore.seedValues",
    file: "control/LayerControl/ui/intent.ts",
    funnels: ["seedIntentMap"],
    versioned: false,
    why: "test / bulk-restore seed; no runtime visible seed path",
  },
  {
    key: "intentStore.setRaw",
    file: "control/LayerControl/ui/style/dimensionRegistry.ts",
    funnels: ["writeIntentKeys"],
    versioned: false,
    why: "descriptor style patch; visible is not a style dimension",
  },
  {
    key: "intentStore.clear",
    file: "control/LayerControl/ui/style/dimensionRegistry.ts",
    funnels: ["resetIntentKeys"],
    versioned: false,
    why: "descriptor style reset; visible is not a style dimension",
  },
  {
    key: "intentStore.setValue",
    file: "control/LayerControl/ui/style/zoomRange.ts",
    funnels: ["applyZoomRangeLive"],
    versioned: false,
    why: "zoom-range dimension only; visible has its own funnel",
  },
  {
    key: "intentStore.dropRow",
    file: "control/LayerControl/domain/orchestration.ts",
    funnels: ["deleteEntry"],
    versioned: false,
    why: "layer deletion; controller applies the doc and bumps",
  },
  {
    key: "intentStore.clearValue",
    file: "control/LayerControl/domain/orchestration.ts",
    funnels: ["deleteEntry"],
    versioned: false,
    why: "name clear on deletion; no visibility effect",
  },
  {
    key: "runtimeStore.setAuthorVisible",
    file: "control/LayerControl/ui/index.ts",
    funnels: ["setAuthorVisible"],
    versioned: true,
    why: "author-default visible must bump",
  },
  {
    key: "raw:this.orderDoc =",
    file: "control/LayerControl/controller.ts",
    funnels: ["setOrderDoc", "applyCommand"],
    versioned: true,
    why: "order doc writes happen only in the setOrderDoc storage port/applyCommand",
  },
  {
    key: "raw:writeRoleFold(",
    file: "control/LayerControl/ui/listPanel/drag.ts",
    funnels: ["toggleFold"],
    versioned: false,
    why: "role folds stay version-free",
  },
  {
    key: "raw:writeFolderFold(",
    file: "control/LayerControl/ui/listPanel/drag.ts",
    funnels: ["toggleFolderFold"],
    versioned: false,
    why: "folder folds stay version-free",
  },
  {
    key: "raw:writeFolderFold(",
    file: "control/LayerControl/ui/overlayPanel/menu.ts",
    funnels: ["setAllFoldersFolded"],
    versioned: false,
    why: "expand-all stays version-free",
  },
  {
    key: "raw:writeRoleFold(",
    file: "control/LayerControl/ui/reveal.ts",
    funnels: ["revealLayer"],
    versioned: false,
    why: "a reveal's unfold stays version-free",
  },
  {
    key: "raw:writeFolderFold(",
    file: "control/LayerControl/ui/reveal.ts",
    funnels: ["revealLayer"],
    versioned: false,
    why: "a reveal's folder unfold stays version-free",
  },
];

interface Hit {
  file: string;
  index: number;
  key: string;
}
// Find every mutating store call, including aliases (`const s = ui.intentStore;
// s.set(...)`) — a bare token whitelist cannot see either the alias or a new
// method name, which is the bypass P2-1 found.
const storeWrites = (rel: string, code: string): Hit[] => {
  const hits: Hit[] = [];
  for (const [owner, writes] of [
    ["intentStore", INTENT_WRITES],
    ["runtimeStore", RUNTIME_WRITES],
  ] as const) {
    const re = new RegExp(`\\b${owner}\\.(\\w+)\\s*\\(`, "g");
    let m: RegExpExecArray | null;
    while ((m = re.exec(code))) {
      if (writes.has(m[1])) {
        hits.push({ file: rel, index: m.index, key: `${owner}.${m[1]}` });
      }
    }
    const aliasRe = new RegExp(
      `\\b(?:const|let|var)\\s+([\\w$]+)\\s*=\\s*[^;\\n]*${owner}\\b`,
      "g",
    );
    let a: RegExpExecArray | null;
    while ((a = aliasRe.exec(code))) {
      if (a[1] === owner) continue;
      const callRe = new RegExp(`\\b${a[1]}\\.(\\w+)\\s*\\(`, "g");
      let c: RegExpExecArray | null;
      while ((c = callRe.exec(code))) {
        if (writes.has(c[1])) {
          hits.push({ file: rel, index: c.index, key: `${owner}.${c[1]}` });
        }
      }
    }
  }
  return hits;
};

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
  // Any write channel must be declared for its file and inside one of that
  // rule's funnels. A new channel has no rule -> violation, never a free pass.
  for (const [rel, code] of stripped) {
    for (const hit of storeWrites(rel, code)) {
      const legal = RULES.filter(r => r.key === hit.key && r.file === rel).some(r =>
        r.funnels.some(fn => {
          const range = codes.get(rel)?.get(fn);
          return !!range && range.start <= hit.index && hit.index <= range.end;
        }),
      );
      const line = code.slice(0, hit.index).split("\n").length;
      if (!legal) {
        hits.push(
          `${rel}:${line} ${hit.key} outside its funnel — unregistered or escaped write channel`,
        );
      }
    }
    // Raw writes: order doc + fold subscripts stay pinned to their funnels.
    for (const rule of RULES.filter(r => r.key.startsWith("raw:") && r.file === rel)) {
      const token = rule.key.slice(4);
      let from = 0;
      while (from < code.length) {
        const at = code.indexOf(token, from);
        if (at < 0) break;
        const legal = rule.funnels.some(fn => {
          const range = codes.get(rel)?.get(fn);
          return !!range && range.start <= at && at <= range.end;
        });
        if (!legal) {
          hits.push(
            `${rel}:${code.slice(0, at).split("\n").length} ${token} outside its funnel — ${rule.why}`,
          );
        }
        from = at + token.length;
      }
    }
  }
  // Funnel liveness: every declared funnel exists, performs its write, and
  // bumps exactly when its channel is versioned.
  for (const rule of RULES) {
    const code = stripped.get(rule.file);
    if (code === undefined) {
      hits.push(`missing source ${rule.file}`);
      continue;
    }
    const token = rule.key.startsWith("raw:") ? rule.key.slice(4) : `${rule.key}(`;
    for (const fn of rule.funnels) {
      const range = codes.get(rule.file)?.get(fn);
      if (!range) {
        hits.push(`${rule.file}: missing funnel ${fn}()`);
        continue;
      }
      const body = code.slice(range.start, range.end);
      if (!body.includes(token)) {
        hits.push(`${rule.file}: funnel ${fn}() has no ${token}`);
      }
      // init and its setOrderDoc storage port run before the panel exists, so
      // they cannot bump its version; the applyCommand commit bumps after the
      // view is recomputed.
      if (
        rule.versioned &&
        fn !== "init" &&
        fn !== "setOrderDoc" &&
        !body.includes("bumpPanelVersion(")
      ) {
        hits.push(`${rule.file}: funnel ${fn}() writes without bumpPanelVersion()`);
      }
      if (!rule.versioned && body.includes("bumpPanelVersion(")) {
        hits.push(`${rule.file}: unversioned funnel ${fn}() bumps panelVersion`);
      }
    }
  }
  // An unversioned helper must never receive INTENT.VISIBLE: its exemption is
  // for a non-visibility dimension, so passing visible would silently escape.
  for (const [rel, code] of stripped) {
    const re =
      /\b(?:setIntent|clearIntent|seedIntentMap|writeIntentKeys|resetIntentKeys|applyZoomRangeLive)\s*\([^)]*INTENT\.VISIBLE/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(code))) {
      hits.push(
        `${rel}:${code.slice(0, m.index).split("\n").length} unversioned helper receives INTENT.VISIBLE`,
      );
    }
  }
  return hits;
};

// Inject a line into the first function body of a source and assert it landed:
// a silently failed injection would make a negative control a fake green.
const inject = (
  sources: Record<string, string>,
  file: string,
  anchor: string,
  line: string,
): void => {
  const before = sources[file];
  expect(before, `missing injection anchor in ${file}`).toContain(anchor);
  const after = before.replace(anchor, `${anchor}\n  ${line}`);
  expect(after, `injection did not land in ${file}`).not.toBe(before);
  sources[file] = after;
};
const COLOR_FN = "const hideSolidBasemap = (ui: LayerUI) => {";

describe("role-aggregate version write channels", () => {
  it("routes every visibility-input write through a version-bumping funnel", () => {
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
  // P2-1 / P2-3: every bypass channel the review found must go RED. A cache
  // with no epoch fallback is only safe if a non-funnel write cannot hide.
  for (const [label, line] of [
    ["set", 'ui.intentStore.set("x", INTENT.VISIBLE, true);'],
    ["setValue", 'ui.intentStore.setValue("x", INTENT.VISIBLE, true);'],
    ["setRaw", 'ui.intentStore.setRaw("x", "visible", true);'],
    ["seedValues", 'ui.intentStore.seedValues("visible", { x: true });'],
    ["clear", 'ui.intentStore.clear("x", "visible");'],
    ["clearValue", 'ui.intentStore.clearValue("x", "visible");'],
    ["dropRow", 'ui.intentStore.dropRow("x");'],
    ["alias", 'const s = ui.intentStore; s.setValue("x", "visible", true);'],
    ["author default", 'ui.runtimeStore.setAuthorVisible("x", true);'],
  ] as const) {
    it(`goes RED when a non-funnel ${label} write bypasses the version bump`, () => {
      const sources = realSources();
      inject(sources, "control/LayerControl/ui/color.ts", COLOR_FN, line);
      expect(
        violations(sources).some(h => h.includes("outside its funnel")),
        `${label} bypass must be detected`,
      ).toBe(true);
    });
  }
  it("goes RED when a funnel writes without bumping (EOL-agnostic)", () => {
    const sources = realSources();
    const file = "control/LayerControl/ui/state.ts";
    // realSources() normalises CRLF to LF, so this anchor and its negation
    // hold on both Windows and Linux checkouts (Copilot P2): never build a
    // negative control from a raw readFileSync of a CRLF file.
    // The normalised source must be LF-only whatever the checkout used.
    expect(sources[file], "sources must be LF-normalised").not.toContain("\r\n");
    const anchor = "  ui.bumpPanelVersion();\n  if (persist)";
    expect(sources[file], "bump anchor missing").toContain(anchor);
    sources[file] = sources[file].replace(anchor, "  if (persist)");
    expect(sources[file], "bump removal did not land").not.toContain(anchor);
    expect(
      violations(sources).some(h =>
        h.includes("funnel setVisibleIntent() writes without bump"),
      ),
    ).toBe(true);
  });
  it("goes RED when a fold funnel bumps the version", () => {
    const sources = realSources();
    const file = "control/LayerControl/ui/listPanel/drag.ts";
    const anchor = "  writeRoleFold(ui.listPanel, role, !current);";
    inject(sources, file, anchor, "ui.bumpPanelVersion();");
    expect(
      violations(sources).some(h =>
        h.includes("unversioned funnel toggleFold() bumps"),
      ),
    ).toBe(true);
  });
});
