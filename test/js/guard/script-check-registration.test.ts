// test/js/guard/script-check-registration.test.ts — every script/check module is
// registered on a real gate surface, imported as a shared helper, or allowlisted
// with a reason and a live reference, so no guard can land wired nowhere.
//
// The registration surfaces are the lint chain (package.json),
// .pre-commit-config.yaml, the workflows, the Makefile and script/README.md. A
// shared helper with no CLI of its own is covered by the check module that
// imports it; a tool launched only by a test names that test in the allowlist
// below. Each allowlist row carries its reason and a reference file that must
// still name the script, and a row whose script is wired again (or gone) is
// stale — so the escape hatch cannot silently keep a dead guard alive.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { dirname, join, resolve } from "path";
import { globSync } from "tinyglobby";
import { describe, expect, it } from "vitest";

const ROOT = resolve(".");

type CheckRegistration = {
  /** Why the script is not on a registration surface. */
  reason: string;
  /** A repo-relative file that really launches or imports it. */
  reference: string;
};

const CHECK_REGISTRATION_ALLOWLIST: Record<string, CheckRegistration> = {
  "script/check/persistence-bench.mjs": {
    reason: "test-launched benchmark runner; no lint, pre-commit or workflow entry",
    reference: "test/js/script/check/persistence-bench.test.ts",
  },
  "script/check/scan-locale-key.mjs": {
    reason: "launched by the Python locale guard; not a lint step",
    reference: "test/python/guard/test_locale.py",
  },
};

/** The files a check script is registered in: the lint chain, pre-commit, the
 *  workflows, the Makefile and script/README.md. */
const checkRegistrationSources = (root: string): { rel: string; text: string }[] =>
  [
    "package.json",
    ".pre-commit-config.yaml",
    "Makefile",
    "script/README.md",
    ...globSync({ cwd: root, patterns: [".github/workflows/*.{yml,yaml}"] }).sort(),
  ].map(rel => ({ rel, text: readFileSync(resolve(root, rel), "utf8") }));

/** Whether `source` names the check script at `rel`. package.json, pre-commit,
 *  workflows and the Makefile spell the full `script/check/<file>` path;
 *  script/README.md lives inside script/, so it may also use `check/<file>`. */
const namesCheckScript = (
  rel: string,
  source: { rel: string; text: string },
): boolean =>
  source.text.includes(rel) ||
  (source.rel === "script/README.md" &&
    source.text.includes(`check/${rel.split("/").pop()}`));

/** Whether another script module imports the check module at `rel`. A helper
 *  with no CLI of its own is reached through the guard that imports it. */
const isImportedCheckHelper = (rel: string, root: string): boolean => {
  const stem = rel
    .replace(/^script\/check\//, "")
    .replace(/\.mjs$/, "")
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const importRe = new RegExp(`from\\s+["'](?:\\.[./]*)+(?:check/)?${stem}\\.mjs["']`);
  return globSync({ cwd: root, patterns: ["script/**/*.mjs"] })
    .filter(file => file !== rel)
    .some(file => importRe.test(readFileSync(resolve(root, file), "utf8")));
};

/** Check every script/check module against the registration surfaces. A module
 *  is covered when it is named on a surface, imported by another script, or
 *  allowlisted with a reference file that still names it. */
export const scanCheckRegistration = (
  root: string,
  allowlist: Record<string, CheckRegistration> = CHECK_REGISTRATION_ALLOWLIST,
): {
  scanned: string[];
  violations: { rel: string; message: string }[];
  stale: string[];
} => {
  const scanned = readdirSync(resolve(root, "script/check"))
    .filter(name => /\.(?:mjs|py)$/.test(name))
    .sort()
    .map(name => `script/check/${name}`);
  const sources = checkRegistrationSources(root);
  const violations: { rel: string; message: string }[] = [];
  const wired = new Set<string>();
  for (const rel of scanned) {
    if (sources.some(source => namesCheckScript(rel, source))) {
      wired.add(rel);
      continue;
    }
    if (rel.endsWith(".mjs") && isImportedCheckHelper(rel, root)) {
      wired.add(rel);
      continue;
    }
    const row = allowlist[rel];
    if (row) {
      const referencePath = resolve(root, row.reference);
      const referenceText = existsSync(referencePath)
        ? readFileSync(referencePath, "utf8")
        : "";
      if (!referenceText.includes(rel)) {
        violations.push({
          rel,
          message: `allowlist reference ${row.reference} does not name ${rel}`,
        });
      }
      continue;
    }
    violations.push({
      rel,
      message:
        "not registered in package.json, .pre-commit-config.yaml, a workflow, the Makefile or script/README.md; import it, register it, or add an allowlist row with the reason and a real reference",
    });
  }
  const stale = Object.keys(allowlist).filter(
    rel => !scanned.includes(rel) || wired.has(rel),
  );
  return { scanned, violations, stale };
};

/** A throwaway repo tree carrying the four fixed registration surfaces. */
const probeCheckTree = (files: Record<string, string>): string => {
  const dir = mkdtempSync(join(tmpdir(), "check-registration-"));
  const base: Record<string, string> = {
    "package.json": "{}\n",
    ".pre-commit-config.yaml": "",
    Makefile: "",
    "script/README.md": "",
  };
  for (const [rel, content] of Object.entries({ ...base, ...files })) {
    const target = join(dir, rel);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  return dir;
};

describe("script/check guard registration", () => {
  it("every check script is registered, imported, or allowlisted with a real reference", () => {
    const { scanned, violations } = scanCheckRegistration(ROOT);
    expect(
      scanned.length,
      "the check scan must not be empty — a broken walk would pass vacuously",
    ).toBeGreaterThanOrEqual(20);
    expect(violations.map(v => `${v.rel}: ${v.message}`)).toEqual([]);
  });

  it("the allowlist is neither stale nor decorative", () => {
    const { scanned, stale } = scanCheckRegistration(ROOT);
    expect(
      stale,
      `allowlist rows no longer needed (wired or gone): ${stale.join(", ")}`,
    ).toEqual([]);
    for (const [rel, row] of Object.entries(CHECK_REGISTRATION_ALLOWLIST)) {
      expect(scanned, `${rel} is not a check script on disk`).toContain(rel);
      expect(row.reason.trim().length, `${rel} needs a reason`).toBeGreaterThan(0);
      expect(row.reference.trim().length, `${rel} needs a reference`).toBeGreaterThan(
        0,
      );
    }
  });

  it("RED: a check script wired nowhere is reported", () => {
    const dir = probeCheckTree({ "script/check/lonely.mjs": "export {};\n" });
    try {
      const { violations } = scanCheckRegistration(dir, {});
      expect(violations.map(v => v.rel)).toEqual(["script/check/lonely.mjs"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("RED: an allowlist reference that no longer names the script is reported", () => {
    const dir = probeCheckTree({
      "script/check/lonely.mjs": "export {};\n",
      "test/x.test.ts": "// the launch moved\n",
    });
    try {
      const { violations } = scanCheckRegistration(dir, {
        "script/check/lonely.mjs": {
          reason: "test only",
          reference: "test/x.test.ts",
        },
      });
      expect(violations).toHaveLength(1);
      expect(violations[0]?.message).toContain("does not name");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("RED: an allowlist row is stale once its script is registered again", () => {
    const dir = probeCheckTree({
      "script/check/lonely.mjs": "export {};\n",
      "package.json": "node script/check/lonely.mjs\n",
    });
    try {
      const { stale } = scanCheckRegistration(dir, {
        "script/check/lonely.mjs": {
          reason: "test only",
          reference: "package.json",
        },
      });
      expect(stale).toEqual(["script/check/lonely.mjs"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("covers a shared helper imported by another check module", () => {
    const dir = probeCheckTree({
      "script/check/a.mjs": 'import { b } from "./b.mjs";\nexport {};\n',
      "script/check/b.mjs": "const b = 1;\nexport { b };\n",
      "package.json": "node script/check/a.mjs\n",
    });
    try {
      const { violations } = scanCheckRegistration(dir, {});
      expect(violations).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
