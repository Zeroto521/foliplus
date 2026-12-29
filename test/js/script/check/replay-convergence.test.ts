import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  DIMENSION_REPLAY_CALL_NAMES,
  SANCTIONED_BODY_NAMES,
  findConvergenceViolations,
  isDefinition,
  isSanctionedBodyStart,
  main,
  maskSanctionedBodies,
} from "#script/check/replay-convergence.mjs";
import { SKIP_DIRS, walkTs } from "#script/check/source-scan.mjs";

// LayerControl replay-path convergence guard (replay convergence): the two registration
// paths (construction-seeded A path and layeradd/registerLayer B path) must
// call ONLY the single replay entries — replayStoredState / replayStoredStateAll
// — never the per-dimension replay functions directly. A new dimension added to
// one path but not the other recreates the #1181 class of bug (a seed layer
// dropping its stored filter). The dimension functions are sanctioned only
// inside the entries and the applyIntentState style-dims helper.

const REPO_ROOT = process.cwd();
// Prefer the OS temp dir (TEMP on Windows / TMPDIR on CI Linux; os.tmpdir()
// resolves the platform default and always exists on a fresh checkout).
const TMP_BASE = (() => {
  for (const key of ["TEMP", "TMPDIR", "TMP"]) {
    const p = process.env[key];
    if (p && existsSync(p)) return p;
  }
  return tmpdir();
})();

/** Build a synthetic LayerControl tree under a fresh temp dir. The four
 *  guard-target files are written so the test controls exactly what the
 *  scanner sees; the dir is removed in the caller's finally. */
const makeTree = (files: Record<string, string>) => {
  const dir = mkdtempSync(join(TMP_BASE, "replay-convergence-"));
  for (const [rel, text] of Object.entries(files)) {
    const p = join(dir, rel);
    mkdirSync(resolve(p, ".."), { recursive: true });
    writeFileSync(p, text);
  }
  return dir;
};

describe("convergence vocabularies", () => {
  it("lists every per-dimension replay function the guard watches", () => {
    expect(DIMENSION_REPLAY_CALL_NAMES).toContain("replayFilter");
    expect(DIMENSION_REPLAY_CALL_NAMES).toContain("applyIntentState");
    // The unified order replay (reapplyCurrentDoc) is deliberately absent:
    // it is a first-class replay entry with callers across the boot tail, the
    // order-command save boundary and the UI state shell, not a per-dimension
    // leaf that must converge on replayStoredState / replayStoredStateAll.
  });

  it("sanctions exactly the replay entries and the style-dims helper", () => {
    expect(SANCTIONED_BODY_NAMES).toEqual([
      "replayStoredState",
      "replayStoredStateAll",
      "applyIntentState",
    ]);
  });

  it("skips node_modules / dist / .venv / .git / coverage / .agents", () => {
    for (const d of SKIP_DIRS) expect(d).toBeTruthy();
    expect(SKIP_DIRS.has("node_modules")).toBe(true);
    expect(SKIP_DIRS.has("dist")).toBe(true);
  });
});

describe("walk", () => {
  it("fails loudly for a missing dir", () => {
    const dir = mkdtempSync(join(TMP_BASE, "replay-convergence-"));
    try {
      expect(() => walkTs(join(dir, "nope"))).toThrow(/cannot read/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("collects .ts files recursively and skips SKIP_DIRS entries", () => {
    const dir = makeTree({
      "a.ts": "",
      "sub/b.ts": "",
      "c.js": "", // non-.ts: exercises the else-if false side (line 73)
      "node_modules/dep/c.ts": "",
      "dist/d.ts": "",
    });
    try {
      const files = walkTs(dir);
      const rels = files.map(f => resolve(f));
      expect(files.length).toBe(2);
      expect(rels).toContain(resolve(dir, "a.ts"));
      expect(rels).toContain(resolve(dir, "sub", "b.ts"));
      expect(rels).not.toContain(resolve(dir, "c.js"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("isSanctionedBodyStart", () => {
  it("recognizes a class-method definition with a same-line brace", () => {
    expect(
      isSanctionedBodyStart("  replayStoredState(id: string): VisibilityCommitBatch {"),
    ).toBe(true);
  });

  it("recognizes a function declaration and a bare const name", () => {
    expect(isSanctionedBodyStart("function applyIntentState(id) {")).toBe(true);
    expect(isSanctionedBodyStart("const applyIntentState = id => {")).toBe(false);
  });

  it("does not treat a receiver call as a definition", () => {
    expect(isSanctionedBodyStart("const moved = ui.c.replayStoredStateAll();")).toBe(
      false,
    );
    expect(isSanctionedBodyStart("this.replayFilter(id);")).toBe(false);
  });

  it("covers the fnRe path: a const/function declaration line that headRe misses", () => {
    // fnRe path (line 94): headRe needs the name followed by "(" AND a brace on
    // the same line; "function applyIntentState(id)" has no brace, so headRe's
    // method branch (m && /\{/) fails and fnRe is the only matcher that fires.
    expect(isSanctionedBodyStart("function applyIntentState(id)")).toBe(true);
  });

  it("rejects a receiver call with a same-line brace (headRe excludes the dot)", () => {
    // A receiver call (this./ui./c.) never matches headRe because its prefix
    // class [^A-Za-z0-9_.] rejects a preceding dot — so it falls through and
    // must not be treated as a sanctioned body.
    expect(isSanctionedBodyStart("const x = this.replayStoredState(id) {")).toBe(false);
    expect(isSanctionedBodyStart("ui.replayStoredState(id) {")).toBe(false);
  });
});

describe("isDefinition", () => {
  it("recognizes a definition and rejects a call site", () => {
    expect(isDefinition("  replayFilter(id: string): void {", "replayFilter")).toBe(
      true,
    );
    expect(isDefinition("    this.replayFilter(id);", "replayFilter")).toBe(false);
    expect(isDefinition("const x = replayFilter(id);", "replayFilter")).toBe(false);
  });
});

describe("maskSanctionedBodies", () => {
  it("masks the sanctioned entry bodies and keeps outside code", () => {
    const src = [
      "class C {",
      "  replayStoredState(id) { this.ui.applyIntentState(id); this.replayFilter(id); }",
      "  outside() { this.replayFilter(id); }",
      "}",
    ].join("\n");
    const out = maskSanctionedBodies(src);
    expect(out).toContain("outside() { this.replayFilter(id); }");
    expect(out).not.toContain("replayStoredState(id) {");
    // The mask keeps every source line so reported line numbers stay aligned.
    expect(out.split("\n")).toHaveLength(src.split("\n").length);
  });

  it("keeps a lone outside line when no sanctioned body starts", () => {
    expect(maskSanctionedBodies("const x = 1;")).toBe("const x = 1;");
  });
});

describe("LayerControl replay paths converge on one entry", () => {
  it("finds no direct dimension-replay call outside the sanctioned bodies", () => {
    const hits = findConvergenceViolations(REPO_ROOT);
    expect(hits).toEqual([]);
  });

  it("flags a synthetic direct replayFilter call in the attach path", () => {
    const dir = mkdtempSync(join(TMP_BASE, "replay-convergence-"));
    mkdirSync(
      join(dir, "foliplus", "js", "control", "LayerControl", "ui", "listPanel"),
      { recursive: true },
    );
    mkdirSync(join(dir, "foliplus", "js", "control", "LayerControl", "ui"), {
      recursive: true,
    });
    mkdirSync(join(dir, "foliplus", "js", "control", "LayerControl"), {
      recursive: true,
    });
    // controller.ts with a legit entry (no violations)
    writeFileSync(
      join(dir, "foliplus", "js", "control", "LayerControl", "controller.ts"),
      "class C { replayStoredState(id) { this.ui.applyIntentState(id); this.replayFilter(id); } }\n",
    );
    // lifecycle.ts with a VIOLATION: direct replayFilter in the attach path
    writeFileSync(
      join(dir, "foliplus", "js", "control", "LayerControl", "ui", "lifecycle.ts"),
      "const moved = ui.c.replayStoredStateAll();\nthis.replayFilter(id);\n",
    );
    // list.ts clean
    writeFileSync(
      join(
        dir,
        "foliplus",
        "js",
        "control",
        "LayerControl",
        "ui",
        "listPanel",
        "list.ts",
      ),
      "const moved = ui.c.replayStoredStateAll();\n",
    );
    // index.ts clean (entry + helper)
    writeFileSync(
      join(dir, "foliplus", "js", "control", "LayerControl", "ui", "index.ts"),
      "applyIntentState(id) { applyBorderToLayer(this, id); }\n",
    );
    const hits = findConvergenceViolations(dir);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]).toMatchObject({
      file: "foliplus/js/control/LayerControl/ui/lifecycle.ts",
    });
    rmSync(dir, { recursive: true, force: true });
  });

  it("skips a target file that does not exist (partial synthetic tree)", () => {
    const dir = makeTree({
      "foliplus/js/control/LayerControl/controller.ts": "class C {}\n",
    });
    try {
      const hits = findConvergenceViolations(dir);
      expect(hits).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("flags a bare module-level dimension call (no receiver)", () => {
    const dir = makeTree({
      "foliplus/js/control/LayerControl/controller.ts":
        "class C { replayStoredState(id) { this.replayFilter(id); } }\n",
      "foliplus/js/control/LayerControl/ui/lifecycle.ts": "replayFilter(id);\n", // bare call, not a definition
      "foliplus/js/control/LayerControl/ui/listPanel/list.ts": "",
      "foliplus/js/control/LayerControl/ui/index.ts": "",
    });
    try {
      const hits = findConvergenceViolations(dir);
      expect(hits.length).toBe(1);
      expect(hits[0]).toMatchObject({
        file: "foliplus/js/control/LayerControl/ui/lifecycle.ts",
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("main", () => {
  it("main returns 0 on a clean tree and prints nothing", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      expect(main(REPO_ROOT)).toBe(0);
      expect(log).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });

  it("defaults the root to the module's repo root when none is passed", () => {
    // The CLI resolves argv[0] before calling main, so the default parameter is
    // the only path a bare `main()` takes; a dropped default would scan cwd.
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      expect(main()).toBe(0);
      expect(log).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });

  it("main returns 1 and prints the violation on a dirty tree", () => {
    const dir = makeTree({
      "foliplus/js/control/LayerControl/controller.ts": "class C {}\n",
      "foliplus/js/control/LayerControl/ui/lifecycle.ts": "this.replayFilter(id);\n",
      "foliplus/js/control/LayerControl/ui/listPanel/list.ts": "",
      "foliplus/js/control/LayerControl/ui/index.ts": "",
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      expect(main(dir)).toBe(1);
      const out = log.mock.calls.map(a => a.join(" ")).join("\n");
      expect(out).toContain("this.replayFilter(id);");
    } finally {
      log.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
