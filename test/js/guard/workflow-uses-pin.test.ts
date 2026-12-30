// test/js/guard/workflow-uses-pin - every external GitHub Actions ref is a full commit SHA (T22).
//
// A `uses: owner/repo@v7` ref is a moving major tag: the action's behavior can
// change under the same ref, so supply-chain hardening pins each third-party
// action to the exact commit it resolved to at the time of the pin. The ref is
// the SHA; the `# vN` note after it is documentation only and is stripped before
// the check (the same rule the toolchain-guard's one-ref-per-action scan uses),
// so a stale note cannot satisfy the invariant by itself. Local (`./…`) actions
// carry no version and `docker://` refs are images, not actions — neither is
// collected, matching the toolchain-guard. This is a distinct invariant from
// the one-ref-per-action consistency check (toolchain-guard): that one keeps
// the same action on one ref everywhere, this one forbids tag refs outright.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(process.cwd());
const FULL_SHA = /^[0-9a-f]{40}$/;

/** Recursively collect every file under `dir` whose name ends with `suffix`. */
const collect = (dir: string, suffix: string, out: string[] = []): string[] => {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const st = statSync(path);
    if (st.isDirectory()) collect(path, suffix, out);
    else if (name.endsWith(suffix)) out.push(path);
  }
  return out;
};

/** Every `.github/workflows/*.{yml,yaml}` and every nested `.github/actions` action manifest on disk. */
const githubYamls = (): string[] =>
  [
    ...collect(join(ROOT, ".github", "workflows"), ".yaml"),
    ...collect(join(ROOT, ".github", "actions"), ".yaml"),
  ]
    .map(p => p.slice(ROOT.length + 1).replaceAll("\\", "/"))
    .sort();

/** YAML starts a comment at `#` only at line start or after whitespace, so a
 *  `#` inside a value (`a#b`) survives and a trailing note does not. */
const withoutComment = (line: string): string => {
  const hit = /(^|\s)#/.exec(line);
  return hit ? line.slice(0, hit.index) : line;
};

type ActionUse = { name: string; ref: string; where: string };

/** Every non-local, non-docker `uses:` ref in one YAML text, in document order. */
const collectThirdPartyUses = (path: string, text: string): ActionUse[] => {
  const found: ActionUse[] = [];
  text.split(/\r?\n/).forEach((line, index) => {
    const hit = /^\s*(?:-\s*)?uses:\s*([^\s#]+)\s*$/.exec(withoutComment(line));
    if (!hit) return;
    const spec = hit[1];
    if (spec.startsWith("./") || spec.startsWith("docker://")) return;
    const at = spec.lastIndexOf("@");
    if (at < 1) return;
    found.push({
      name: spec.slice(0, at),
      ref: spec.slice(at + 1),
      where: `${path}:${index + 1}`,
    });
  });
  return found;
};

/** One problem per third-party `uses:` whose ref is not a full commit SHA. */
const shaPinProblems = (files: { path: string; text: string }[]): string[] => {
  const problems: string[] = [];
  for (const { path, text } of files) {
    for (const use of collectThirdPartyUses(path, text)) {
      if (!FULL_SHA.test(use.ref)) {
        problems.push(`${use.where}: ${use.name}@${use.ref} is not a full commit SHA`);
      }
    }
  }
  return problems;
};

describe("third-party action SHA pinning", () => {
  it("scans every workflow and every nested composite action (T22)", () => {
    // Floors, not equalities: 3 workflows + 2 composite actions, and far more
    // than 30 non-local `uses:` entries. A glob that silently stopped matching
    // would leave the pin assertion below vacuously green.
    const files = githubYamls();
    expect(files.length).toBeGreaterThanOrEqual(4);
    const uses = files.flatMap(f => collectThirdPartyUses(f, readFileSync(f, "utf8")));
    expect(uses.length).toBeGreaterThanOrEqual(30);
    // Both halves must contribute, or the scan covers only one of them.
    expect(uses.some(use => use.where.startsWith(".github/workflows/"))).toBe(true);
    expect(uses.some(use => use.where.startsWith(".github/actions/"))).toBe(true);
  });

  it("pins every third-party action to a full 40-char commit SHA (T22)", () => {
    const files = githubYamls().map(f => ({ path: f, text: readFileSync(f, "utf8") }));
    const problems = shaPinProblems(files);
    expect(
      problems,
      `every external uses: must name a full commit SHA (T22):\n${problems.join("\n")}`,
    ).toEqual([]);
  });

  it("is RED on a tag ref and GREEN on a full SHA (T22)", () => {
    const tag = [{ path: "a.yaml", text: "steps:\n  - uses: actions/cache@v6\n" }];
    const pinned = [
      {
        path: "a.yaml",
        text: "steps:\n  - uses: actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9 # v6\n",
      },
    ];
    expect(shaPinProblems(tag)).toEqual([
      "a.yaml:2: actions/cache@v6 is not a full commit SHA",
    ]);
    expect(shaPinProblems(pinned)).toEqual([]);
    // The `# v6` note is documentation, not the pin: stripping it must leave the
    // SHA (the consistency scan above treats the note the same way).
    expect(collectThirdPartyUses("a.yaml", pinned[0].text)[0].ref).toBe(
      "55cc8345863c7cc4c66a329aec7e433d2d1c52a9",
    );
    // Local actions and docker images carry no ref to compare.
    const local = [
      {
        path: "a.yaml",
        text: "steps:\n  - uses: ./.github/actions/setup-deps\n  - uses: docker://alpine:3\n",
      },
    ];
    expect(shaPinProblems(local)).toEqual([]);
  });
});
