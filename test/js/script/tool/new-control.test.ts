import { runCli, trapExit } from "../fixture.js";
import { spawnSync } from "child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  POSITIONS,
  SPEC,
  buildSkeleton,
  controlSlug,
  insertSortedLine,
  isValidControlName,
  main,
  parseArgs,
  patchApiRst,
  patchInitPy,
  patchLocaleKeys,
  patchReadme,
  report,
  scaffoldControl,
  splitArgv,
} from "#script/tool/new-control.mjs";

type NewControlArgs = {
  help: boolean;
  errors: string[];
  name: string | null;
  root: string;
  description: string;
  position: string;
  icon: string;
  force: boolean;
};

const nArgs = (argv: string[] = []): NewControlArgs =>
  parseArgs(argv) as unknown as NewControlArgs;

const COMPONENT_TS = `const COMPONENTS = {
  MeasureControl: "MeasureControl",
  ExportControl: "ExportControl",
  HeatmapControl: "HeatmapControl",
} as const;
`;

const API_RST = `.. autosummary::
   :toctree: api

   BaseControl
   ExportControl
   locale
`;

const INIT_PY = `from .BaseControl import BaseControl
from .ExportControl import ExportControl

__all__ = [
    "BaseControl",
    "ExportControl",
]
`;

const README = `| Control | Description |
| :------ | :---------- |
| 📷 **ExportControl**     | Capture a region. |
| 🔥 **HeatmapControl**    | Hexbin heatmap. |
`;

const LOCALE_PY = `_JS_USED_KEYS = {
    "foliplus.close_label",
    # ExportControl
    "ExportControl.btn_title",
}
`;

const SCANNER_MJS = `const CONTROLS = [
  "ExportControl",
  "FullscreenControl",
  "HeatmapControl",
  "LayerControl",
  "LocateControl",
  "MeasureControl",
  "ScaleControl",
  "SearchControl",
];
`;

/** Minimal repo fixture that scaffoldControl can patch. */
function mkFixture(files: Record<string, string>): string {
  const root = join(tmpdir(), `new-control-test-${Date.now()}${Math.random()}`);
  for (const [rel, content] of Object.entries(files)) {
    const path = join(root, ...rel.split("/"));
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, content, "utf-8");
  }
  return root;
}

const FIXTURE = {
  "foliplus/__init__.py": INIT_PY,
  "foliplus/js/core/lifecycle/componentRegistry.ts": COMPONENT_TS,
  "doc/source/api.rst": API_RST,
  "README.md": README,
  "test/python/test_locale.py": LOCALE_PY,
  "script/check/scan-locale-key.mjs": SCANNER_MJS,
};

let tmpRoot: string | undefined;

afterEach(() => {
  if (tmpRoot) {
    try {
      rmSync(tmpRoot, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    tmpRoot = undefined;
  }
});

describe("isValidControlName", () => {
  it("accepts PascalCase *Control", () => {
    expect(isValidControlName("FooControl")).toBe(true);
    expect(isValidControlName("ScaleControl")).toBe(true);
  });

  it("rejects non-Control or non-PascalCase names", () => {
    expect(isValidControlName("foo")).toBe(false);
    expect(isValidControlName("fooControl")).toBe(false);
    expect(isValidControlName("Control")).toBe(false);
    expect(isValidControlName("FooBar")).toBe(false);
    expect(isValidControlName("")).toBe(false);
  });
});

describe("controlSlug", () => {
  it("strips Control and lowercases", () => {
    expect(controlSlug("ScaleControl")).toBe("scale");
    expect(controlSlug("FullscreenControl")).toBe("fullscreen");
  });

  it("kebab-cases multi-word names", () => {
    expect(controlSlug("FooBarControl")).toBe("foo-bar");
  });
});

describe("splitArgv", () => {
  it("separates the positional name from flags", () => {
    const { positional, flagTokens } = splitArgv([
      "FooControl",
      "--description=hello",
      "--force",
    ]);
    expect(positional).toEqual(["FooControl"]);
    expect(flagTokens).toEqual(["--description=hello", "--force"]);
  });

  it("keeps space-separated flag values with their flag", () => {
    const { positional, flagTokens } = splitArgv([
      "FooControl",
      "--description",
      "hello world",
      "--icon",
      "🧪",
    ]);
    expect(positional).toEqual(["FooControl"]);
    expect(flagTokens).toEqual(["--description", "hello world", "--icon", "🧪"]);
  });

  it("handles empty argv", () => {
    expect(splitArgv([])).toEqual({ positional: [], flagTokens: [] });
  });
});

describe("parseArgs", () => {
  it("lifts the positional name onto the result", () => {
    const opts = nArgs(["FooControl", "--force"]);
    expect(opts.name).toBe("FooControl");
    expect(opts.force).toBe(true);
    expect(opts.errors).toEqual([]);
  });

  it("defaults position and leaves name null when absent", () => {
    const opts = nArgs([]);
    expect(opts.name).toBeNull();
    expect(opts.position).toBe("topleft");
    expect(opts.description).toBe("");
  });

  it("surfaces unknown-flag errors", () => {
    const opts = nArgs(["--nope"]);
    expect(opts.errors.length).toBeGreaterThan(0);
  });
});

describe("insertSortedLine", () => {
  it("inserts alphabetically among existing keys", () => {
    const out = insertSortedLine(
      COMPONENT_TS,
      { start: "const COMPONENTS = {", end: "} as const;" },
      'ScaleControl: "ScaleControl",',
    );
    expect(out).toContain('ScaleControl: "ScaleControl",');
    expect(out.indexOf("MeasureControl")).toBeLessThan(out.indexOf("ScaleControl"));
    expect(out.indexOf("ScaleControl")).toBeLessThan(out.indexOf("} as const;"));
  });

  it("skips comment lines when ordering", () => {
    const text = `const COMPONENTS = {
  // header
  ExportControl: "ExportControl",
} as const;
`;
    const out = insertSortedLine(
      text,
      { start: "const COMPONENTS = {", end: "} as const;" },
      'ScaleControl: "ScaleControl",',
    );
    expect(out.indexOf("ExportControl")).toBeLessThan(out.indexOf("ScaleControl"));
  });

  it("inserts in the middle when a later key sorts after the new one", () => {
    const text = `const COMPONENTS = {
  ExportControl: "ExportControl",
  MeasureControl: "MeasureControl",
  ScaleControl: "ScaleControl",
} as const;
`;
    const out = insertSortedLine(
      text,
      { start: "const COMPONENTS = {", end: "} as const;" },
      'HeatmapControl: "HeatmapControl",',
    );
    expect(out.indexOf("ExportControl")).toBeLessThan(out.indexOf("HeatmapControl"));
    expect(out.indexOf("HeatmapControl")).toBeLessThan(out.indexOf("MeasureControl"));
  });

  it("is a no-op when the line already exists", () => {
    const line = 'ExportControl: "ExportControl",';
    expect(
      insertSortedLine(
        COMPONENT_TS,
        { start: "const COMPONENTS = {", end: "} as const;" },
        line,
      ),
    ).toBe(COMPONENT_TS);
  });

  it("throws when the start marker is missing", () => {
    expect(() =>
      insertSortedLine("nope", { start: "const X = {", end: "}" }, "a: 1,"),
    ).toThrow(/marker not found/);
  });

  it("throws when the end marker is missing", () => {
    expect(() =>
      insertSortedLine(
        "const COMPONENTS = {\n  A: 1,\n",
        { start: "const COMPONENTS = {", end: "} as const;" },
        "B: 2,",
      ),
    ).toThrow(/end marker not found/);
  });
});

describe("patchInitPy", () => {
  it("adds the import and a sorted __all__ entry", () => {
    const out = patchInitPy(INIT_PY, "AlphaControl");
    expect(out).toContain("from .control.AlphaControl import AlphaControl");
    expect(out.indexOf('"AlphaControl"')).toBeLessThan(out.indexOf('"BaseControl"'));
    expect(out.indexOf('"BaseControl"')).toBeLessThan(out.indexOf('"ExportControl"'));
  });

  it("is idempotent when the import already exists", () => {
    const once = patchInitPy(INIT_PY, "AlphaControl");
    expect(patchInitPy(once, "AlphaControl")).toBe(once);
  });

  it("adds the missing __all__ entry even when the import already exists", () => {
    const text = `from .BaseControl import BaseControl
from .control.ScaleControl import ScaleControl

__all__ = [
    "BaseControl",
]
`;
    const out = patchInitPy(text, "ScaleControl");
    expect(out).toContain('"ScaleControl",');
    expect(out.indexOf('"BaseControl"')).toBeLessThan(out.indexOf('"ScaleControl"'));
  });

  it("adds the import when only __all__ already lists the name", () => {
    const text = `from .BaseControl import BaseControl

__all__ = [
    "BaseControl",
    "ScaleControl",
]
`;
    const out = patchInitPy(text, "ScaleControl");
    expect(out).toContain("from .control.ScaleControl import ScaleControl");
    expect(out.match(/"ScaleControl"/g)).toHaveLength(1);
  });

  it("tolerates blank lines in the __all__ body", () => {
    const text = `from .BaseControl import BaseControl

__all__ = [
    "BaseControl",

    "ScaleControl",
]
`;
    const out = patchInitPy(text, "FooControl");
    expect(out).toContain('"FooControl",');
    expect(out).not.toContain('""');
    expect(out).toContain('"ScaleControl",');
  });

  it("throws when the import anchor is missing", () => {
    expect(() =>
      patchInitPy('__all__ = [\n    "BaseControl",\n]\n', "FooControl"),
    ).toThrow(/import anchor/);
  });

  it("throws when the __all__ block is missing", () => {
    expect(() =>
      patchInitPy("from .BaseControl import BaseControl\n", "FooControl"),
    ).toThrow(/__all__ block/);
  });

  it("throws on an unrecognized __all__ entry instead of rewriting it", () => {
    const text = `from .BaseControl import BaseControl

__all__ = [
    "BaseControl",  # keep this comment
]
`;
    expect(() => patchInitPy(text, "FooControl")).toThrow(/unrecognized __all__ entry/);
  });

  it("throws instead of silently doing nothing when neither anchor exists", () => {
    expect(() =>
      patchInitPy("# package init without registries\n", "FooControl"),
    ).toThrow(/import anchor/);
  });
});

describe("patchApiRst", () => {
  it("inserts before locale", () => {
    const out = patchApiRst(API_RST, "ScaleControl");
    expect(out).toMatch(/\n\s+ScaleControl\n/);
    expect(out.indexOf("ScaleControl")).toBeLessThan(out.indexOf("locale"));
  });

  it("does not duplicate an existing entry", () => {
    expect(patchApiRst(API_RST, "ExportControl")).toBe(API_RST);
  });

  it("inserts the entry when the name only appears inside a comment", () => {
    const text = `.. autosummary::
   :toctree: api

   # ScaleControl is documented elsewhere
   BaseControl
   locale
`;
    const out = patchApiRst(text, "ScaleControl");
    expect(out).toMatch(/\n\s+ScaleControl\n/);
  });
});

describe("patchReadme", () => {
  it("appends a table row after the last Control row", () => {
    const out = patchReadme(README, "ScaleControl", "Scale bar.", "📐");
    expect(out).toContain("**ScaleControl**");
    expect(out.indexOf("HeatmapControl")).toBeLessThan(out.indexOf("ScaleControl"));
  });

  it("does not duplicate an existing row", () => {
    expect(patchReadme(README, "ExportControl", "x", "x")).toBe(README);
  });

  it("throws when no control table row exists", () => {
    expect(() => patchReadme("no table", "FooControl", "x")).toThrow(
      /README control table/,
    );
  });
});

describe("patchLocaleKeys", () => {
  it("seeds a per-control key block before the set close", () => {
    const out = patchLocaleKeys(LOCALE_PY, "ScaleControl");
    expect(out).toContain("# ScaleControl");
    expect(out).toContain('"ScaleControl.title"');
    expect(out.indexOf("ScaleControl.title")).toBeLessThan(out.indexOf("\n}"));
  });

  it("is a no-op when the key already exists", () => {
    const text = `_JS_USED_KEYS = {
    "ScaleControl.title",
}
`;
    expect(patchLocaleKeys(text, "ScaleControl")).toBe(text);
  });

  it("throws when _JS_USED_KEYS is missing", () => {
    expect(() => patchLocaleKeys("nothing", "FooControl")).toThrow(
      /_JS_USED_KEYS not found/,
    );
  });

  it("throws when the set has no closing brace line", () => {
    expect(() => patchLocaleKeys("_JS_USED_KEYS = {\n", "FooControl")).toThrow(
      /closing brace/,
    );
  });
});

describe("buildSkeleton", () => {
  const skeleton = buildSkeleton({
    name: "FooControl",
    description: "Foo the map.",
    position: "topleft",
    icon: "🧪",
  });

  it("creates the dual-stack file set", () => {
    expect([...skeleton.files.keys()].sort()).toEqual([
      "foliplus/control/FooControl.py",
      "foliplus/css/control/FooControl.css",
      "foliplus/js/control/FooControl/index.ts",
      "foliplus/locale/FooControl.en.json",
      "foliplus/locale/FooControl.zh.json",
      "test/python/control/FooControl/test_FooControl.py",
    ]);
  });

  it("uses the core controlEnv import (not the guard path)", () => {
    const ts = skeleton.files.get("foliplus/js/control/FooControl/index.ts");
    expect(ts).toContain('from "#core/lifecycle/index.js"');
    expect(ts).not.toContain("#core/lifecycle/guard.js");
  });

  it("only references design tokens that exist in token.css", () => {
    const css = skeleton.files.get("foliplus/css/control/FooControl.css");
    const tokens = [...css.matchAll(/var\((--[a-z0-9-]+)\)/g)].map(m => m[1]);
    const allowed = new Set([
      "--foliplus-space-sm",
      "--foliplus-space-md",
      "--foliplus-ctrl-bg",
      "--foliplus-text-primary",
      "--foliplus-border-thin",
      "--foliplus-divider-color",
      "--foliplus-radius-lg",
      "--foliplus-font-size-sm",
    ]);
    expect(tokens.length).toBeGreaterThan(0);
    for (const t of tokens) expect(allowed.has(t)).toBe(true);
  });

  it("writes matching en/zh locale tables without a language header", () => {
    const en = JSON.parse(skeleton.files.get("foliplus/locale/FooControl.en.json"));
    const zh = JSON.parse(skeleton.files.get("foliplus/locale/FooControl.zh.json"));
    expect(en["FooControl.title"]).toBe("Foo the map.");
    expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort());
    // The header is single-sourced in common; a scaffolded table must not
    // reintroduce the per-control copy.
    for (const table of [en, zh]) {
      expect(table["locale.code"]).toBeUndefined();
      expect(table["locale.name"]).toBeUndefined();
    }
  });

  it("accepts only known Leaflet positions", () => {
    expect([...POSITIONS].sort()).toEqual([
      "bottomleft",
      "bottomright",
      "topleft",
      "topright",
    ]);
  });
});

describe("scaffoldControl", () => {
  it("creates skeleton files and patches every registry", () => {
    tmpRoot = mkFixture(FIXTURE);
    const result = scaffoldControl(
      { name: "FooControl", description: "Foo.", position: "topright", icon: "🧪" },
      tmpRoot,
    );

    expect(result.created.sort()).toEqual([
      "foliplus/control/FooControl.py",
      "foliplus/css/control/FooControl.css",
      "foliplus/js/control/FooControl/index.ts",
      "foliplus/locale/FooControl.en.json",
      "foliplus/locale/FooControl.zh.json",
      "test/python/control/FooControl/test_FooControl.py",
    ]);
    expect(result.patched.sort()).toEqual([
      "README.md",
      "doc/source/api.rst",
      "foliplus/__init__.py",
      "script/check/scan-locale-key.mjs",
    ]);
    expect(result.skipped).toEqual([]);

    expect(readFileSync(join(tmpRoot, "foliplus", "__init__.py"), "utf-8")).toContain(
      "from .control.FooControl import FooControl",
    );
    // The roster is generated from the Python schema, so the scaffold must
    // leave it untouched: a hand-inserted name would be deleted by the next
    // regeneration and would disagree with the dump in between.
    expect(
      readFileSync(
        join(tmpRoot, "foliplus", "js", "core", "lifecycle", "componentRegistry.ts"),
        "utf-8",
      ),
    ).toBe(COMPONENT_TS);
    expect(readFileSync(join(tmpRoot, "doc", "source", "api.rst"), "utf-8")).toContain(
      "FooControl",
    );
    expect(readFileSync(join(tmpRoot, "README.md"), "utf-8")).toContain(
      "**FooControl**",
    );
    expect(
      readFileSync(join(tmpRoot, "script", "check", "scan-locale-key.mjs"), "utf-8"),
    ).toContain('"FooControl",');
    expect(
      readFileSync(
        join(tmpRoot, "foliplus", "js", "control", "FooControl", "index.ts"),
        "utf-8",
      ),
    ).toContain('from "#core/lifecycle/index.js"');
  });

  it("is idempotent on a second run without --force", () => {
    tmpRoot = mkFixture(FIXTURE);
    scaffoldControl({ name: "FooControl", description: "Foo." }, tmpRoot);
    const again = scaffoldControl({ name: "FooControl", description: "Foo." }, tmpRoot);
    expect(again.created).toEqual([]);
    expect(again.patched).toEqual([]);
    expect(again.skipped.length).toBeGreaterThan(0);
    expect(again.skipped).toContain("foliplus/__init__.py (already present)");
  });

  it("fails when a registry anchor is missing instead of reporting success", () => {
    // An __init__.py with neither the BaseControl import anchor nor an
    // `__all__` block cannot be wired. The run must fail, not claim the
    // registry is "already present".
    tmpRoot = mkFixture({
      ...FIXTURE,
      "foliplus/__init__.py": "# package init without registries\n",
    });
    expect(() =>
      scaffoldControl({ name: "FooControl", description: "Foo." }, tmpRoot),
    ).toThrow(/__init__/);
  });

  it("rolls back skeleton files and earlier patches when a later patch fails", () => {
    tmpRoot = mkFixture({ ...FIXTURE, "README.md": "no table here\n" });
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() =>
      scaffoldControl({ name: "FooControl", description: "x" }, tmpRoot),
    ).toThrow(/README control table/);
    // No skeleton file from the failed run survives...
    expect(existsSync(join(tmpRoot, "foliplus", "control", "FooControl.py"))).toBe(
      false,
    );
    expect(existsSync(join(tmpRoot, "foliplus", "locale", "FooControl.en.json"))).toBe(
      false,
    );
    // ...and the registries patched before the failure are restored.
    expect(readFileSync(join(tmpRoot, "foliplus", "__init__.py"), "utf-8")).toBe(
      INIT_PY,
    );
    expect(readFileSync(join(tmpRoot, "doc", "source", "api.rst"), "utf-8")).toBe(
      API_RST,
    );
    spy.mockRestore();
  });

  it("uses CRLF-preserving patches when the fixture is CRLF", () => {
    const crlfInit = INIT_PY.replace(/\n/g, "\r\n");
    tmpRoot = mkFixture({ ...FIXTURE, "foliplus/__init__.py": crlfInit });
    scaffoldControl({ name: "FooControl", description: "Foo." }, tmpRoot);
    const out = readFileSync(join(tmpRoot, "foliplus", "__init__.py"), "utf-8");
    expect(out).toContain("from .control.FooControl import FooControl");
    expect(out.includes("\r\n")).toBe(true);
  });

  it("rethrows and logs when a registry mutator fails", () => {
    // README without any **…Control** row → patchReadme throws.
    tmpRoot = mkFixture({ ...FIXTURE, "README.md": "no table here\n" });
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() =>
      scaffoldControl({ name: "FooControl", description: "x" }, tmpRoot),
    ).toThrow(/README control table/);
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe("report", () => {
  it("prints created / patched / skipped sections", () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    report({
      created: ["foliplus/control/FooControl.py"],
      patched: ["README.md"],
      skipped: ["foliplus/__init__.py"],
      name: "FooControl",
      description: "x",
      position: "topleft",
      icon: "x",
    });
    const out = spy.mock.calls.map(c => c.join(" ")).join("\n");
    expect(out).toContain("scaffolded FooControl");
    expect(out).toContain("+ foliplus/control/FooControl.py");
    expect(out).toContain("~ README.md");
    expect(out).toContain("· foliplus/__init__.py");
    expect(out).toContain("Manual next steps");
    spy.mockRestore();
  });
});

describe("SPEC", () => {
  it("documents root / description / position / icon / force", () => {
    for (const key of ["root", "description", "position", "icon", "force", "help"]) {
      expect(SPEC).toHaveProperty(key);
    }
    expect(SPEC.root.default).toBeTruthy();
  });
});

describe("CLI entry", () => {
  const SCRIPT = resolve(process.cwd(), "script", "tool", "new-control.mjs");

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("--help prints the usage and exits 0", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const exit = trapExit();
    expect(() => main(["--help"])).toThrow("exit:0");
    expect(exit).toHaveBeenCalledWith(0);
    expect(log.mock.calls.join("\n")).toContain("Usage:");
  });

  it("prints the usage and exits 1 without a name", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const exit = trapExit();
    expect(() => main([])).toThrow("exit:1");
    expect(exit).toHaveBeenCalledWith(1);
    expect(error.mock.calls.join("\n")).toContain("Usage:");
  });

  it("prints parse errors and exits 1 on a malformed flag", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const exit = trapExit();
    expect(() => main(["FooControl", "--bogus"])).toThrow("exit:1");
    expect(exit).toHaveBeenCalledWith(1);
    expect(error.mock.calls.join("\n")).toContain("Unknown flag: --bogus");
  });

  it("rejects an invalid control name", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const exit = trapExit();
    expect(() => main(["not-a-control"])).toThrow("exit:1");
    expect(exit).toHaveBeenCalledWith(1);
    expect(error.mock.calls.join("\n")).toContain("PascalCase");
  });

  it("rejects an invalid --position", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const exit = trapExit();
    expect(() => main(["FooControl", "--position=nowhere"])).toThrow("exit:1");
    expect(exit).toHaveBeenCalledWith(1);
    expect(error.mock.calls.join("\n")).toContain("--position must be one of");
  });

  it("scaffolds into --root and reports", () => {
    tmpRoot = mkFixture(FIXTURE);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    main(["FooControl", `--root=${tmpRoot}`, "--description=Foo."]);
    const out = log.mock.calls.join("\n");
    expect(out).toContain("scaffolded FooControl");
    expect(
      readFileSync(join(tmpRoot, "foliplus", "control", "FooControl.py"), "utf-8"),
    ).toContain("class FooControl");
  });

  it("defaults the description and skips already-present patches on a second run", () => {
    tmpRoot = mkFixture(FIXTURE);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    main(["FooControl", `--root=${tmpRoot}`]);
    main(["FooControl", `--root=${tmpRoot}`]);
    const out = log.mock.calls.join("\n");
    // First run: created + patched. Second run: everything already present,
    // so the summary still prints but nothing is created or patched.
    expect(out).toContain("scaffolded FooControl");
    expect(out).toContain("Skipped (already present):");
  });

  it("exits 1 with a clear error when a registry patch cannot be applied", () => {
    tmpRoot = mkFixture({
      ...FIXTURE,
      "foliplus/__init__.py": "# package init without registries\n",
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const exit = trapExit();
    expect(() => main(["FooControl", `--root=${tmpRoot}`])).toThrow("exit:1");
    expect(exit).toHaveBeenCalledWith(1);
    expect(error.mock.calls.join("\n")).toMatch(/__init__/);
  });

  it("the spawned CLI exits 1 and leaves no half-write on a missing anchor", () => {
    // The in-process test above drives main(); this pins the real process
    // boundary too: exit code, stderr and the rollback on disk.
    tmpRoot = mkFixture({
      ...FIXTURE,
      "foliplus/__init__.py": "# package init without registries\n",
    });
    const r = spawnSync(process.execPath, [SCRIPT, "FooControl", `--root=${tmpRoot}`], {
      cwd: process.cwd(),
      encoding: "utf8",
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/__init__/);
    expect(
      existsSync(join(tmpRoot as string, "foliplus", "control", "FooControl.py")),
    ).toBe(false);
  });

  it("runs main() only when launched directly as a script", async () => {
    const exit = trapExit();
    await expect(
      runCli("#script/tool/new-control.mjs", ["node", SCRIPT, "--help"]),
    ).rejects.toThrow("exit:0");
    expect(exit).toHaveBeenCalledWith(0);
  });
});
