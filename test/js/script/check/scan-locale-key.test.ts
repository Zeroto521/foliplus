import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  collect,
  collectAll,
  extractLiterals,
  isFullKey,
  main,
  prefixFor,
} from "#script/check/scan-locale-key.mjs";
import { maskComments, walkSources } from "#script/check/source-scan.mjs";

// scan-locale-key.mjs — the locale-key scanner drives the Python test suite's
// _JS_USED_KEYS derivation. Test the pure extractors/collectors against
// synthetic sources so a matcher regression is caught without a full repo walk.

describe("walk", () => {
  it("skips every shared ignore dir, not a hand-copied subset", () => {
    // The walk once passed new Set(["node_modules", "dist"]) - four entries
    // fewer than SKIP_DIR - so a locale key under coverage/ or .agents/ was
    // scanned. The shared default owns the ignore set.
    const dir = mkdtempSync(join(tmpdir(), "locale-walk-"));
    try {
      for (const name of [
        "node_modules",
        "dist",
        "coverage",
        ".agents",
        ".venv",
        ".git",
      ]) {
        mkdirSync(join(dir, name), { recursive: true });
        writeFileSync(join(dir, name, "x.ts"), "export {};");
      }
      mkdirSync(join(dir, "keep"), { recursive: true });
      writeFileSync(join(dir, "keep", "a.ts"), "export {};");
      expect(
        walkSources(dir, { suffixes: [".ts", ".tsx"] }).map(f =>
          f.slice(dir.length).replace(/\\/g, "/"),
        ),
      ).toEqual(["/keep/a.ts"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("prefixFor", () => {
  it("maps control/<Name>/... to the control name", () => {
    expect(prefixFor("control/LayerControl/ui.ts")).toBe("LayerControl");
    expect(prefixFor("control/MeasureControl/logic/x.ts")).toBe("MeasureControl");
  });

  it("returns null for shared/core and unknown top segments", () => {
    expect(prefixFor("core/layer/registry.ts")).toBeNull();
    expect(prefixFor("platform/dom.ts")).toBeNull();
    expect(prefixFor("control/NopeControl/x.ts")).toBeNull();
  });
});

describe("maskComments", () => {
  it("removes block and line comments", () => {
    const src = 'translate("a") /* block */ // line\ntranslate("b")';
    const stripped = maskComments(src);
    expect(stripped).not.toContain("block");
    expect(stripped).not.toContain("line");
    expect(stripped).toContain('translate("a")');
    expect(stripped).toContain('translate("b")');
  });

  it("keeps // inside a string (the shared stripper is string-aware)", () => {
    // The one stripper lives in script/check/source-scan.mjs and does not
    // truncate a URL, so a locale key after it on the same line stays visible.
    expect(maskComments('const x = "http://example.com";')).toBe(
      'const x = "http://example.com";',
    );
    expect(maskComments('translate("a") // trailing comment').trim()).toBe(
      'translate("a")',
    );
  });
});

describe("extractLiterals", () => {
  it("pulls single- and double-quoted literals", () => {
    expect(extractLiterals("translate(\"a\") + _('b')")).toEqual(["a", "b"]);
  });

  it("does not cross an unescaped same-quote", () => {
    // The matcher is deliberately simple; it should not grab across an
    // intervening same quote in the same string region.
    expect(extractLiterals('"a" "b"')).toEqual(["a", "b"]);
  });
});

describe("isFullKey", () => {
  it("accepts dotted keys and rejects bare keys", () => {
    expect(isFullKey("LayerControl.title")).toBe(true);
    expect(isFullKey("title")).toBe(false);
  });
});

describe("collect", () => {
  it("scopes translate() keys under the control prefix and passes full keys through", () => {
    const keys = collect(
      "control/SearchControl/ui.ts",
      'translate("placeholder") translate("SearchControl.full") _("global_key")',
    );
    expect(keys).toContain("SearchControl.placeholder");
    expect(keys).toContain("SearchControl.full");
    expect(keys).toContain("global_key");
  });

  it("keeps unscoped _() keys as-is", () => {
    const keys = collect("control/ExportControl/ui.ts", '_("common_ok")');
    expect(keys).toContain("common_ok");
  });

  it("captures localeFallback second arg", () => {
    const keys = collect(
      "control/HeatmapControl/ui/panel.ts",
      'localeFallback("en", "heat.label", "Label")',
    );
    expect(keys).toContain("heat.label");
  });

  it("captures NAME_LABEL_KEY static props", () => {
    const keys = collect("control/ScaleControl/const.ts", 'NAME_LABEL_KEY = "short"');
    expect(keys).toContain("ScaleControl.short");
  });

  it("captures template literals with CONFIG.name suffix", () => {
    const keys = collect(
      "control/LayerControl/ui.ts",
      "const k = `${CONFIG.name}.popup_title_geo`;",
    );
    expect(keys).toContain("LayerControl.popup_title_geo");
  });

  it("skips commented-out keys", () => {
    const keys = collect("control/LayerControl/ui.ts", '// translate("commented")');
    expect(keys.has("LayerControl.commented")).toBe(false);
  });
});

describe("collectAll / walk", () => {
  it("reads the scan root from its argv parameter, never at module load", () => {
    // The module once read process.argv[2] in a top-level const, so importing
    // it picked up whatever argv the test runner had. The root is a parameter
    // of main() now; the CLI default stays the production tree.
    const src = readFileSync(
      resolve(process.cwd(), "script", "check", "scan-locale-key.mjs"),
      "utf-8",
    );
    expect(src).not.toContain("process.argv[2]");
    expect(src).toContain("const main = (argv = process.argv.slice(2))");
  });

  it("prints the sorted keys for the root passed in argv and returns 0", () => {
    const root = mkdtempSync(join(tmpdir(), "scan-locale-"));
    const spy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      mkdirSync(join(root, "control", "LayerControl"), { recursive: true });
      writeFileSync(
        join(root, "control", "LayerControl", "ui.ts"),
        'translate("title")',
      );
      expect(main([root])).toBe(0);
      const out = spy.mock.calls.map(call => String(call[0])).join("");
      expect(JSON.parse(out)).toEqual(["LayerControl.title"]);
    } finally {
      spy.mockRestore();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("walks a synthetic root and returns the sorted union of keys", () => {
    const root = mkdtempSync(join(tmpdir(), "scan-locale-"));
    try {
      mkdirSync(join(root, "control", "LayerControl"), { recursive: true });
      writeFileSync(
        join(root, "control", "LayerControl", "ui.ts"),
        'translate("title") translate("help")',
      );
      writeFileSync(
        join(root, "control", "LayerControl", "util.ts"),
        'translate("close")',
      );
      mkdirSync(join(root, "core"), { recursive: true });
      writeFileSync(join(root, "core", "x.ts"), '_("shared_key")');
      const keys = collectAll(root);
      expect(keys).toEqual([
        "LayerControl.close",
        "LayerControl.help",
        "LayerControl.title",
        "shared_key",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("skips node_modules and dist directories", () => {
    const root = mkdtempSync(join(tmpdir(), "scan-locale-"));
    try {
      mkdirSync(join(root, "node_modules", "dep"), { recursive: true });
      mkdirSync(join(root, "dist"), { recursive: true });
      writeFileSync(join(root, "node_modules", "dep", "x.ts"), 'translate("hidden")');
      writeFileSync(join(root, "dist", "y.ts"), 'translate("bundled")');
      writeFileSync(join(root, "a.ts"), '_("visible")');
      const files = walkSources(root, { suffixes: [".ts", ".tsx"] });
      expect(files.length).toBe(1);
      expect(collectAll(root)).toEqual(["visible"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
