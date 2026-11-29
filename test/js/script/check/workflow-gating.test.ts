// test/js/script/check/workflow-gating.test.ts - the docs-only fast-path shape is frozen by a pure scanner
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { CODE, scanWorkflow } from "#script/check/workflow-gating.mjs";

type Spec = {
  file: string;
  classify?: boolean;
  gated?: string[];
  matrixGated?: string[];
  ungated?: string[];
  ungatedWorkflows?: boolean;
  eventOnly?: string[];
};

const TEST_SPEC: Spec = {
  file: "test.yaml",
  classify: true,
  gated: ["js", "browser", "browser-probe"],
  matrixGated: ["python"],
  ungated: ["lint", "typecheck", "format", "changelog"],
};
const RELEASE_SPEC: Spec = {
  file: "release.yaml",
  ungatedWorkflows: true,
  eventOnly: ["TestPyPI", "PyPI", "GitHub"],
};
const BUNDLE_SPEC: Spec = {
  file: "bundle.yaml",
  ungatedWorkflows: true,
};
const SPECS = [TEST_SPEC, RELEASE_SPEC, BUNDLE_SPEC];
const FIXTURE_SPEC: Spec = {
  file: "test.yaml",
  classify: true,
  gated: ["js"],
  matrixGated: ["python"],
  ungated: ["lint", "format"],
};

const fixture = [
  "jobs:",
  "  classify:",
  "    outputs:",
  "      code: ${{ steps.diff.outputs.code }}",
  "    steps:",
  "      - uses: actions/checkout@v7",
  "      - uses: ./.github/actions/classify-diff",
  "        id: diff",
  "  js:",
  "    needs: classify",
  `    if: ${CODE}`,
  "    runs-on: ubuntu-latest",
  "    steps:",
  "      - uses: actions/checkout@v7",
  "      - run: npm run lint",
  "  python:",
  "    needs: classify",
  "    runs-on: ubuntu-latest",
  "    strategy:",
  "      matrix:",
  "        include:",
  '          - python: "3.15"',
  "    steps:",
  "      - name: Skip code steps (docs-only)",
  "        if: needs.classify.outputs.code != 'true'",
  "        run: echo docs-only",
  "      - run: uv sync --group test",
  `        if: ${CODE}`,
  "  lint:",
  "    runs-on: ubuntu-latest",
  "    steps:",
  "      - uses: actions/checkout@v7",
  "      - run: npm run lint:fast",
  "  format:",
  "    runs-on: ubuntu-latest",
  "    steps:",
  "      - uses: actions/checkout@v7",
  "      - run: npm run format:check",
  "",
].join("\n");

describe("workflow gating scanner (self-contained fixtures)", () => {
  it("accepts the job-level gate and unconditional neighbours", () => {
    expect(scanWorkflow(fixture, FIXTURE_SPEC)).toEqual([]);
  });

  it("RED: dropping the js job-level gate is reported", () => {
    const mutated = fixture.replace(`    if: ${CODE}\n`, "");
    const violations = scanWorkflow(mutated, FIXTURE_SPEC);
    expect(violations.some(v => v.includes("missing job-level code gate"))).toBe(true);
  });

  it("RED: moving the gate to workflow paths is not a job gate", () => {
    const mutated = `on:\n  push:\n    paths: ${CODE}\n${fixture.replace(`    if: ${CODE}\n`, "")}`;
    const violations = scanWorkflow(mutated, FIXTURE_SPEC);
    expect(violations.some(v => v.includes("missing job-level code gate"))).toBe(true);
  });

  it("RED: gating the intentionally unconditional lint job is reported", () => {
    const mutated = fixture.replace(
      "  lint:\n    runs-on",
      `  lint:\n    if: ${CODE}\n    runs-on`,
    );
    const violations = scanWorkflow(mutated, FIXTURE_SPEC);
    expect(
      violations.some(v => v.includes("lint") && v.includes("unconditional")),
    ).toBe(true);
  });

  it("RED: hoisting a matrix gate to the job level is reported", () => {
    const mutated = fixture.replace(
      "  python:\n    needs: classify",
      `  python:\n    needs: classify\n    if: ${CODE}`,
    );
    const violations = scanWorkflow(mutated, FIXTURE_SPEC);
    expect(
      violations.some(v => v.includes("required matrix job must run unconditionally")),
    ).toBe(true);
  });

  it("RED: a real matrix step without the code gate is reported", () => {
    const mutated = fixture.replace(`        if: ${CODE}\n  lint:`, "  lint:");
    const violations = scanWorkflow(mutated, FIXTURE_SPEC);
    expect(
      violations.some(v => v.includes("a real matrix step lacks the code gate")),
    ).toBe(true);
  });

  it("RED: dropping the classifier is reported", () => {
    const mutated = fixture.slice(fixture.indexOf("  js:"));
    expect(scanWorkflow(mutated, FIXTURE_SPEC)).toContain(
      "test.yaml: missing classify job",
    );
  });
});

describe("live workflow gating", () => {
  for (const spec of SPECS) {
    it(`${spec.file}: fast path matches the reviewed shape`, () => {
      const raw = readFileSync(resolve(`.github/workflows/${spec.file}`), "utf8");
      expect(scanWorkflow(raw, spec)).toEqual([]);
    });
  }
});
