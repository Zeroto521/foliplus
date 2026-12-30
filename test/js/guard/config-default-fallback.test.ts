import { childDirectoryNames, walkFiles } from "./kit/sourceScan.js";
// test/js/guard/config-default-fallback — no JS-side Python default on a required CONFIG field.
//
// BaseControl._build_config() writes every _config_fields attribute, so a JS
// read of `CONFIG.x ?? <literal>` on a REQUIRED field never fires on a normal
// page — it is dead code that hides Python/JS default drift (the #1440 class of
// bug: borderColor #333333 vs #999 shipped hidden behind a fallback). The
// CONTRACT form is a direct read; only genuinely optional fields (localeCode,
// data) keep a fallback.
//
// This guard bans the fallback shape on required fields for every control.
// The shape scanner is shared with script/check/source-scan.mjs (dot,
// bracket, optional-chain, destructuring and template-hidden forms); this file
// owns only the required-key projection and the boolean-allowlist reasons.
//
// Tree guard, not a script module: registered under GUARD_TREE_SUBJECTS.
import { readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { findDefaultIdioms as scanDefaultIdioms } from "#script/check/source-scan.mjs";

const REPO_ROOT = resolve(".");
const CONTROL_ROOT = resolve(REPO_ROOT, "foliplus/js/control");
const SCHEMA_FILE = resolve(REPO_ROOT, "foliplus/js/config-schema.ts");

/** Every control is migrated: batch A (Heatmap + Measure), batch B (Export,
 *  Fullscreen, LayerControl, LocateControl, ScaleControl), plus the main-side
 *  bare-`config` matcher with SearchControl's boolean allowlist. An empty
 *  burn-down makes any new required-key fallback fail immediately. */
const NOT_YET_MIGRATED: Record<string, string> = {};

const controlDirs = (): string[] => childDirectoryNames(CONTROL_ROOT);

const sources = (dir: string): string[] =>
  [...walkFiles(join(CONTROL_ROOT, dir), { extensions: [".ts"] })].map(file =>
    relative(CONTROL_ROOT, file),
  );

/** Required schema keys for a control interface, derived from the generated
 *  config-schema.ts (a field without `?` after its name is required). */
const requiredKeys = (control: string): Set<string> => {
  const iface = `Config${control.replace(/Control$/, "")}`;
  const text = readFileSync(SCHEMA_FILE, "utf8");
  const m = text.match(
    new RegExp(`interface \\${iface} extends ConfigCommon \\{[\\s\\S]*?\\n\\}`),
  );
  if (!m) return new Set();
  const keys = new Set<string>();
  for (const line of m[0].split("\n")) {
    const field = line.match(/^\s{2}([a-z][a-zA-Z0-9_]*)(\?)?:/);
    if (field && !field[2]) keys.add(field[1]);
  }
  // ConfigCommon is inherited by every Config<Name>: its required fields are
  // required on every control too, not just on the control-local interface.
  const common = text.match(/interface ConfigCommon \{[\s\S]*?\n\}/);
  if (common) {
    for (const line of common[0].split("\n")) {
      const field = line.match(/^\s{2}([a-z][a-zA-Z0-9_]*)(\?)?:/);
      if (field && !field[2]) keys.add(field[1]);
    }
  }
  return keys;
};

/* Boolean idioms that deliberately mirror Python's default True. Each entry
 * is keyed by file + exact source line so a line move cannot silently widen the
 * exemption, and the reason names the Python default it mirrors. */
const ALLOWED_BOOLEAN_DEFAULTS: Record<string, string> = {
  "HeatmapControl/manager/core.ts|this.isLabelShown = this.config.isLabelShown !== false;":
    "isLabelShown — Python default True; explicit false turns labels off",
  "HeatmapControl/index.ts|canClose: () => this.config.isCollapsedOnOutside !== false,":
    "isCollapsedOnOutside — Python default True",
  "MeasureControl/index.ts|this.mgr.currentMode === null && this.config.isCollapsedOnOutside !== false,":
    "isCollapsedOnOutside — Python default True",
  "MeasureControl/manager/index.ts|this.isLabelCollisionAvoided = env.config.isLabelCollisionAvoided !== false;":
    "isLabelCollisionAvoided — Python default True",
  "MeasureControl/manager/index.ts|this.isLabelShown = env.config.isLabelShown !== false;":
    "isLabelShown — Python default True",
  "SearchControl/index.ts|canClose: () => this.config.isCollapsedOnOutside !== false,":
    "isCollapsedOnOutside — Python default True",
  "MeasureControl/manager/index.ts|this.config.isLiveCoordsShown !== false ? this.buildCoordReadout() : null;":
    "isLiveCoordsShown — Python default True",
};

/** The shared scanner plus this file's file+line boolean allowlist. */
const findDefaultIdioms = (
  rel: string,
  text: string,
  required: Set<string>,
): string[] => {
  const relKey = rel.replace(/\\/g, "/");
  const lines = text.split("\n");
  return scanDefaultIdioms(text, required)
    .filter(hit => {
      const line = lines[hit.line - 1]?.trim() ?? "";
      return ALLOWED_BOOLEAN_DEFAULTS[`${relKey}|${line}`] === undefined;
    })
    .map(hit => `${relKey}:${hit.line}: ${hit.key} ${hit.operator} <default>`);
};

const findFallbacks = (rel: string, required: Set<string>): string[] =>
  findDefaultIdioms(rel, readFileSync(join(CONTROL_ROOT, rel), "utf8"), required);

describe("no JS-side default on a required CONFIG field", () => {
  it("names only controls that exist", () => {
    const dirs = controlDirs();
    const unknown = Object.keys(NOT_YET_MIGRATED).filter(dir => !dirs.includes(dir));
    expect(
      unknown,
      `NOT_YET_MIGRATED names a control directory that does not exist: \${unknown.join(", ")}`,
    ).toEqual([]);
  });

  it("has no migrated control falling back on a required field", () => {
    const violations: string[] = [];
    for (const dir of controlDirs()) {
      if (dir in NOT_YET_MIGRATED) continue;
      const required = requiredKeys(dir);
      for (const rel of sources(dir)) {
        violations.push(...findFallbacks(rel, required));
      }
    }
    expect(
      violations,
      `direct-read the required field instead of \`??\` (contract): ${violations.join("\n")}`,
    ).toEqual([]);
  });

  it("every boolean allowance still names a real source line", () => {
    const stale = Object.entries(ALLOWED_BOOLEAN_DEFAULTS)
      .filter(([key]) => {
        const cut = key.indexOf("|");
        const rel = key.slice(0, cut);
        const line = key.slice(cut + 1);
        const text = readFileSync(join(CONTROL_ROOT, rel), "utf8");
        return !text.split("\n").some(actual => actual.trim() === line);
      })
      .map(([key]) => key);
    expect(stale).toEqual([]);
  });

  it("includes the inherited required ConfigCommon.name", () => {
    const required = requiredKeys("LocateControl");
    expect(required.has("name")).toBe(true);
    expect(
      findDefaultIdioms(
        "LocateControl/index.ts",
        'const n = config.name ?? "x";',
        required,
      ),
    ).toHaveLength(1);
  });

  it("rejects default idioms other than ?? on required fields", () => {
    const required = requiredKeys("HeatmapControl");
    expect(required.has("isLabelShown")).toBe(true);
    for (const source of [
      "const show = CONFIG.isLabelShown || true;",
      "const show = CONFIG.isLabelShown === undefined;",
      "CONFIG.isLabelShown ??= true;",
    ]) {
      expect(
        findDefaultIdioms("HeatmapControl/manager/core.ts", source, required),
        source,
      ).toHaveLength(1);
    }
  });

  it("does not exempt an unregistered boolean default", () => {
    const required = requiredKeys("HeatmapControl");
    expect(
      findDefaultIdioms(
        "HeatmapControl/ui/panel.ts",
        "const show = CONFIG.isLabelShown !== false;",
        required,
      ),
    ).toHaveLength(1);
    expect(
      findDefaultIdioms(
        "HeatmapControl/manager/core.ts",
        "this.isLabelShown = this.config.isLabelShown !== false;",
        required,
      ),
    ).toEqual([]);
  });

  it("catches a bare config.x fallback on a required field", () => {
    // Negative fixture: the real fallback was `config.zoom ?? 15`, which the
    // old CONFIG./.config-only regex could not see.
    const required = requiredKeys("LocateControl");
    expect(required.has("zoom")).toBe(true);
    expect(
      findDefaultIdioms(
        "LocateControl/logic.ts",
        "const zoom = config.zoom ?? 15;",
        required,
      ),
    ).toHaveLength(1);
  });

  it("catches bracket, optional-chain, destructuring and template-hidden defaults", () => {
    const required = requiredKeys("LocateControl");
    for (const source of [
      'const probeBracket = CONFIG["zoom"] ?? 15;',
      "const probeChain = CONFIG.zoom?.valueOf() ?? 15;",
      "const { zoom = 15 } = CONFIG as ConfigLocate;",
      "const probeTpl = `http://x`; const probeHidden = config.zoom ?? 15;",
    ]) {
      expect(
        findDefaultIdioms("LocateControl/index.ts", source, required),
        source,
      ).toHaveLength(1);
    }
  });
  it("keeps the burn-down list honest", () => {
    // A control that no longer carries any required-key fallback must be
    // removed from NOT_YET_MIGRATED (stale entry = red).
    const stale = Object.keys(NOT_YET_MIGRATED)
      .filter(dir => {
        const required = requiredKeys(dir);
        return sources(dir).every(rel => findFallbacks(rel, required).length === 0);
      })
      .map(
        dir =>
          `${dir} no longer uses a required-key fallback; delete it from NOT_YET_MIGRATED`,
      );
    expect(stale).toEqual([]);
  });
});
