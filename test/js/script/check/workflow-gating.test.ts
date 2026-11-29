// test/js/script/check/workflow-gating.test.ts - the docs-only fast-path shape is frozen by a pure scanner
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { CODE, parseJobs, scanWorkflow } from "#script/check/workflow-gating.mjs";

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

describe("workflow gating parser and violation branches", () => {
  const yaml = (body: string) => `on:\n  push:\n    paths: ["docs/**"]\njobs:\n${body}`;

  it("ignores pre-jobs keys, comments and blank lines; reads header/step/folded if", () => {
    const raw = [
      "name: CI",
      "on:",
      "  push:",
      "    paths: docs/**",
      "permissions:",
      "  contents: read",
      "jobs:",
      "",
      "  classify:",
      "    # comment line",
      "    outputs:",
      "      code: x",
      "    if: >-",
      "      ${{",
      "        github.event_name == 'push'",
      "      }}",
      "    steps:",
      "      - uses: actions/checkout@v7",
      "      - id: diff",
      "        uses: ./.github/actions/classify-diff",
      `        if: ${CODE}`,
    ].join("\n");
    const jobs = parseJobs(raw);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].headerIf).toContain("github.event_name == 'push'");
    expect(jobs[0].header).toContain("outputs:");
    expect(jobs[0].steps.map(s => s.head)).toEqual([
      "- uses: actions/checkout@v7",
      "- id: diff",
    ]);
    expect(jobs[0].steps[1].ifLine).toBe(CODE);
  });

  it("accepts double-quoted code comparisons in folded and step ifs", () => {
    const raw = yaml(
      `  js:\n    needs: [classify]\n    if: needs.classify.outputs.code == "true"\n    steps:\n      - run: echo hi\n`,
    );
    expect(scanWorkflow(raw, { file: "test.yaml", gated: ["js"] })).toEqual([]);
  });

  it("reports every classify contract violation", () => {
    const spec: Spec = { file: "test.yaml", classify: true, gated: [] };
    expect(
      scanWorkflow(yaml("  other:\n    steps:\n      - run: x\n"), spec),
    ).toContain("test.yaml: missing classify job");
    expect(
      scanWorkflow(yaml("  classify:\n    steps:\n      - run: x\n"), spec),
    ).toContain("test.yaml: classify must publish a code output");
    expect(
      scanWorkflow(
        yaml("  classify:\n    outputs:\n      code: x\n    steps:\n      - run: x\n"),
        spec,
      ),
    ).toContain("test.yaml: classify must run the classify-diff action");
    expect(
      scanWorkflow(
        yaml(
          "  classify:\n    outputs:\n      code: x\n    steps:\n      - uses: ./.github/actions/classify-diff\n      - run: x\n        if: true\n",
        ),
        spec,
      ),
    ).toContain("test.yaml: classify bootstrap must be exactly 2 ungated steps, got 1");
  });

  it("reports drift in ungated workflows (classify present, job/step gates)", () => {
    const spec: Spec = { file: "bundle.yaml", ungatedWorkflows: true };
    expect(
      scanWorkflow(yaml("  classify:\n    steps:\n      - run: x\n"), spec),
    ).toContain("bundle.yaml: must not add a classify job");
    expect(
      scanWorkflow(
        yaml(
          `  bundle:\n    if: ${CODE}\n    steps:\n      - run: x\n        if: ${CODE}\n`,
        ),
        spec,
      ),
    ).toEqual([
      "bundle.yaml:bundle: must not carry the code gate",
      "bundle.yaml:bundle: step-level code gate forbidden",
    ]);
  });

  it("reports missing gated jobs, missing needs, and step-level drift", () => {
    const spec: Spec = { file: "test.yaml", gated: ["js"] };
    expect(scanWorkflow(yaml("  other:\n    steps: []\n"), spec)).toContain(
      "test.yaml: missing gated job js",
    );
    expect(
      scanWorkflow(
        yaml(
          `  js:\n    if: ${CODE}\n    steps:\n      - run: x\n        if: ${CODE}\n`,
        ),
        spec,
      ),
    ).toEqual([
      "test.yaml:js: gated job must need classify",
      "test.yaml:js: step-level code gate is not allowed",
    ]);
  });

  it("reports matrix and unconditional job violations", () => {
    const spec: Spec = {
      file: "test.yaml",
      matrixGated: ["python"],
      ungated: ["lint"],
      eventOnly: ["TestPyPI"],
    };
    expect(scanWorkflow(yaml("  other:\n    steps: []\n"), spec)).toEqual([
      "test.yaml: missing matrix job python",
      "test.yaml: missing unconditional job lint",
      "test.yaml: missing publish job TestPyPI",
    ]);
    const drifted = yaml(
      `  python:\n    if: ${CODE}\n    steps:\n      - run: echo noop\n  lint:\n    if: ${CODE}\n  TestPyPI:\n    steps:\n      - run: publish\n`,
    );
    expect(scanWorkflow(drifted, spec)).toEqual([
      "test.yaml:python: required matrix job must run unconditionally",
      "test.yaml:python: matrix job must declare strategy:",
      "test.yaml:python: first step must be the docs-only no-op",
      "test.yaml:lint: must stay unconditional (no code gate)",
      "test.yaml:TestPyPI: publish job needs a push-only job-level if",
    ]);
    const badPublish = yaml(
      "  TestPyPI:\n    if: github.event_name == 'pull_request'\n    steps:\n      - run: x\n",
    );
    expect(
      scanWorkflow(badPublish, { file: "release.yaml", eventOnly: ["TestPyPI"] }),
    ).toContain("release.yaml:TestPyPI: publish job must never run on a pull request");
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
