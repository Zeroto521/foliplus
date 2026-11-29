// test/js/guard/state-class-vocabulary — state class tokens are single-sourced.
//
// The generic class-owner guard only sees foliplus-* tokens, so the four bare
// state words (is-on / loading / visible / open) had no owner at all. This guard
// flags only CLASS WRITES in production TS: comments, non-class strings (icon
// names, intent keys, CSS visibility values) and CSS selectors are readers and
// deliberately ignored. Owner files declare the token; consumers import it.
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = process.cwd();

const OWNERS: Record<string, string> = {
  "is-on": "foliplus/js/ui/sliderClassName.ts",
  loading: "foliplus/js/control/LocateControl/const.ts",
  visible: "foliplus/js/core/leaflet/deliconClassName.ts",
  open: "foliplus/js/control/LayerControl/const.ts",
};

// A bare literal is reported only where a class is actually written/read through
// the DOM API or a class attribute — not in an icon name, an intent key or prose.
const classWrite =
  /(?:classList\.(?:add|remove|toggle|contains)\s*\(|className\s*=\s*|class:\s*[`"])[^\n]*?["'`](is-on|loading|visible|open)["'`]/g;

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else if (/\.ts$/.test(entry.name)) yield full;
  }
}

const stripComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

const collect = (root: string): string[] => {
  const hits: string[] = [];
  for (const file of walk(join(root, "foliplus", "js"))) {
    const rel = relative(root, file).replace(/\\/g, "/");
    if (Object.values(OWNERS).includes(rel)) continue;
    const src = stripComments(readFileSync(file, "utf8"));
    for (const m of src.matchAll(classWrite)) {
      hits.push(`${rel}: bare "${m[1]}" class write`);
    }
  }
  return hits;
};

describe("state-class vocabulary", () => {
  it("has one owner per state token", () => {
    for (const [token, owner] of Object.entries(OWNERS)) {
      expect(
        readFileSync(join(REPO_ROOT, owner), "utf8"),
        `${token} owner missing`,
      ).toContain(`"${token}"`);
    }
  });

  it("flags no bare state-class write in production TS", () => {
    expect(collect(REPO_ROOT)).toEqual([]);
  });

  it("goes RED for a non-owner production class write", () => {
    const root = mkdtempSync(join(tmpdir(), "state-class-"));
    try {
      mkdirSync(join(root, "foliplus", "js", "control", "X"), { recursive: true });
      writeFileSync(
        join(root, "foliplus", "js", "control", "X", "ui.ts"),
        'const el = document.createElement("div");\nel.classList.add("is-on");',
      );
      expect(collect(root)).toEqual([
        'foliplus/js/control/X/ui.ts: bare "is-on" class write',
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("ignores comments, icon/intent strings and CSS selectors", () => {
    const root = mkdtempSync(join(tmpdir(), "state-class-reader-"));
    try {
      mkdirSync(join(root, "foliplus", "js", "control", "X"), { recursive: true });
      writeFileSync(
        join(root, "foliplus", "js", "control", "X", "ui.ts"),
        '// el.classList.add("is-on");\nconst icon = "loading";\nconst intent = "visible";',
      );
      expect(collect(root)).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
