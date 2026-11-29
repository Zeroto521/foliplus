// test/js/guard/config-default-fallback — no JS-side Python default on a required CONFIG field.
//
// BaseControl._build_config() writes every _config_fields attribute, so a JS
// read of `CONFIG.x ?? <literal>` on a REQUIRED field never fires on a normal
// page — it is dead code that hides Python/JS default drift (the #1440 class of
// bug: border_color #333333 vs #999 shipped hidden behind a fallback). The
// CONTRACT form is a direct read; only genuinely optional fields (locale_code,
// data) keep a fallback.
//
// This guard bans the fallback shape on required fields for every MIGRATED
// control. Controls still carrying fallbacks are listed in NOT_YET_MIGRATED
// with the task that removes them (burn-down): once a control is migrated its
// entry is deleted and any new `??` on a required key fails the guard.
//
// Tree guard, not a script module: registered under GUARD_TREE_SUBJECTS.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = resolve(".");
const CONTROL_ROOT = resolve(REPO_ROOT, "foliplus/js/control");
const SCHEMA_FILE = resolve(REPO_ROOT, "foliplus/js/config-schema.ts");

/** Controls whose sources still carry required-key `??` fallbacks, and the task
 *  that removes them. Batch A (Heatmap + Measure) is migrated and therefore
 *  NOT here — a new fallback on a required key in either control is a guard
 *  failure immediately. */
const NOT_YET_MIGRATED: Record<string, string> = {
  ExportControl: "batch 2 follow-up",
  LayerControl: "#1402 rewrites its placement code first",
  SearchControl: "batch 2 follow-up",
};

const controlDirs = (): string[] =>
  readdirSync(CONTROL_ROOT)
    .filter(name => statSync(join(CONTROL_ROOT, name)).isDirectory())
    .sort();

const sources = (dir: string): string[] => {
  const out: string[] = [];
  for (const entry of readdirSync(join(CONTROL_ROOT, dir), {
    withFileTypes: true,
  })) {
    const rel = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sources(rel));
    else if (entry.name.endsWith(".ts")) out.push(rel);
  }
  return out;
};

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
    const field = line.match(/^\s{2}([a-z_]+)(\?)?:/);
    if (field && !field[2]) keys.add(field[1]);
  }
  return keys;
};

/** Match a config-field nullish fallback: CONFIG.x ?? , .config.x ?? , this.config.x ?? etc. */
const FALLBACK_RE = /(?:\bCONFIG\b|\.config)\s*\.\s*([a-z_]+)\s*\?\?/g;

const findFallbacks = (rel: string, required: Set<string>): string[] => {
  const text = readFileSync(join(CONTROL_ROOT, rel), "utf8");
  const hits: string[] = [];
  for (const match of text.matchAll(FALLBACK_RE)) {
    const key = match[1];
    if (required.has(key)) hits.push(`\${rel}: \${key} ?? <literal>`);
  }
  return hits;
};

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
