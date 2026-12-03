// test/js/guard/rail-listener-scope — rail pointer wakeups stay on one delegated container.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const RAIL_DIR = join(ROOT, "foliplus/js/control/LayerControl/ui/listPanel");
const ADAPTER = "foliplus/js/control/LayerControl/ui/listPanel/railAdapter.ts";

/** Exact delegated statements, with the reason each must survive a refactor. */
const ALLOWED = [
  {
    file: ADAPTER,
    statement: 'container.addEventListener("pointerover", onPointerOver)',
    reason: "container-level pointer delegation for rail wakeups",
  },
  {
    file: ADAPTER,
    statement: 'container.addEventListener("pointerout", onPointerOut)',
    reason: "container-level pointer delegation for rail sleep",
  },
  {
    file: ADAPTER,
    statement: 'container.removeEventListener("pointerover", onPointerOver)',
    reason: "paired teardown of the delegated pointer wakeup",
  },
  {
    file: ADAPTER,
    statement: 'container.removeEventListener("pointerout", onPointerOut)',
    reason: "paired teardown of the delegated pointer sleep",
  },
] as const;

/** Blank comments without moving lines: a quoted listener in a note is not code. */
const codeOnly = (src: string): string =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, (m: string) => m.replace(/[^\r\n]/g, " "))
    .replace(/\/\/[^\r\n]*/g, (m: string) => m.replace(/[^\r\n]/g, " "));

const sources = (): { rel: string; code: string }[] => {
  const out: { rel: string; code: string }[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (name.endsWith(".ts")) {
        out.push({
          rel: relative(ROOT, path).replace(/\\/g, "/"),
          code: codeOnly(readFileSync(path, "utf8")),
        });
      }
    }
  };
  walk(RAIL_DIR);
  return out;
};

/** A raw listener on a row is a second wake path: it bypasses the reducer,
 *  survives row rebuild and leaks on unmount. Only the four pinned delegated
 *  container statements may exist in these modules. */
const violations = (files: { rel: string; code: string }[]): string[] => {
  const findings: string[] = [];
  for (const { rel, code } of files) {
    for (const [index, line] of code.split(/\r?\n/).entries()) {
      if (!/\b(?:add|remove)EventListener\s*\(/.test(line)) continue;
      const allowed = ALLOWED.some(
        site => site.file === rel && line.includes(site.statement),
      );
      if (!allowed) {
        findings.push(
          `${rel}:${index + 1}: raw listener outside the delegated container`,
        );
      }
    }
  }
  return findings;
};

describe("rail listener scope", () => {
  it("has no row-bound listener in the listPanel modules", () => {
    const files = sources();
    expect(files.length).toBeGreaterThan(0);
    expect(violations(files)).toEqual([]);
  });

  it("keeps all four delegated statements pinned", () => {
    const byFile = new Map(sources().map(file => [file.rel, file.code]));
    for (const site of ALLOWED) {
      expect(byFile.get(site.file), `${site.file} missing: ${site.reason}`).toContain(
        site.statement,
      );
    }
  });

  it("goes RED on a per-row listener", () => {
    const files = sources().map(file =>
      file.rel === "foliplus/js/control/LayerControl/ui/listPanel/rowView.ts"
        ? { ...file, code: `${file.code}\nrow.addEventListener("pointerover", fn);` }
        : file,
    );
    expect(violations(files).some(v => v.includes("rowView.ts:"))).toBe(true);
  });

  it("goes RED when the delegated listener moves off the container", () => {
    const files = sources().map(file =>
      file.rel === ADAPTER
        ? {
            ...file,
            code: file.code.replace(
              'container.addEventListener("pointerover", onPointerOver)',
              'document.addEventListener("pointerover", onPointerOver)',
            ),
          }
        : file,
    );
    expect(
      violations(files).some(
        v =>
          v.includes("railAdapter.ts:") &&
          v.endsWith("raw listener outside the delegated container"),
      ),
    ).toBe(true);
  });
});
