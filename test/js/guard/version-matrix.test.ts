// test/js/guard/version-matrix — Python and Node version declarations and CI matrix keep consistent boundary relations
//
// The version facts live in five single files plus every workflow file, and
// each one can drift on its own: pyproject.toml owns the Python floor,
// .github/workflows/*.yaml own the versions CI actually provisions (the matrix
// boundary pair and the explicit browser-job pins),
// .github/actions/setup-deps/action.yaml owns where the Node pin is read from,
// package.json owns the Node runtime range and the @types/node major, and
// .nvmrc owns the developer-facing Node major. Nothing compared them, so
// raising the Python floor could leave CI testing an unsupported version, and a
// Node bump could leave stale types or a stale nvm default behind.
//
// Relations pinned here. Each fails closed: a field that cannot be parsed is a
// reported problem, never an empty pass.
//   1. pyproject floor <=> CI python matrix: the matrix tests the floor, holds
//      at least two versions, and every entry is X.Y shaped and >= the floor
//      (an entry below it would run CI on an unsupported interpreter).
//   2. setup-deps setup-node reads the Node pin from package.json
//      (node-version-file) and adds no literal node-version beside it. The
//      composite is the single entry for Node provisioning, so a workflow that
//      calls actions/setup-node@ directly must read the same file and must
//      never add a literal node-version: — toolchain-guard only compares
//      third-party action refs across .github, so this single-entry assumption
//      is pinned here.
//   3. package.json @types/node major >= engines.node major (types may lead the
//      runtime target, never lag it), and .nvmrc names the same major.
//   4. every explicit `python-version: "X.Y"` pin in .github/workflows/*.yaml is
//      >= the pyproject floor. Floating spellings such as release.yaml's
//      `python-version: "3.x"` resolve to the latest stable CPython, which is
//      never below the floor by construction, so only explicit X.Y pins are
//      compared — the floating pin is skipped by design, not by oversight.
//
// Scope: version declarations only. Third-party action refs are a different
// fact with its own guard (toolchain-guard), so nothing here re-checks them.
// The folium dependency floor (pyproject.toml `folium>=0.15.0` vs the CI pin
// `folium: "0.15.0"` in test.yaml) is a sibling relation deliberately left for
// a later version-matrix batch; this file does not compare it.
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/** Repo root: vitest runs with the checkout as cwd, the convention every guard
 *  here uses. */
const ROOT = resolve(".");

/** The five single-file sources, keyed by the fact each one carries. */
const SOURCES = {
  pyproject: "pyproject.toml",
  workflow: ".github/workflows/test.yaml",
  setupDeps: ".github/actions/setup-deps/action.yaml",
  packageJson: "package.json",
  nvmrc: ".nvmrc",
} as const;

type SourceKey = keyof typeof SOURCES;

/** Every workflow file's text, keyed by file name. */
type Workflows = Readonly<Record<string, string>>;

/** One repo file's text, keyed by the fact it carries. */
type VersionFacts = Readonly<{
  pyproject: string;
  workflow: string;
  workflows: Workflows;
  setupDeps: string;
  packageJson: string;
  nvmrc: string;
}>;

/** Every `.github/workflows/*.{yaml,yml}` file on disk, keyed by name. A new
 *  job that pins a version lives here too, so the relations below read it
 *  without a hand list. */
const diskWorkflows = (): Workflows => {
  const dir = resolve(ROOT, ".github/workflows");
  const workflows: Record<string, string> = {};
  for (const name of readdirSync(dir).sort()) {
    if (/\.ya?ml$/.test(name)) {
      workflows[name] = readFileSync(resolve(dir, name), "utf8");
    }
  }
  return workflows;
};

const diskFacts = (): VersionFacts => ({
  pyproject: readFileSync(resolve(ROOT, SOURCES.pyproject), "utf8"),
  workflow: readFileSync(resolve(ROOT, SOURCES.workflow), "utf8"),
  workflows: diskWorkflows(),
  setupDeps: readFileSync(resolve(ROOT, SOURCES.setupDeps), "utf8"),
  packageJson: readFileSync(resolve(ROOT, SOURCES.packageJson), "utf8"),
  nvmrc: readFileSync(resolve(ROOT, SOURCES.nvmrc), "utf8"),
});

/** `requires-python = ">=3.11"` -> "3.11". A missing or non-floor spelling is
 *  null, and the caller reports it rather than skipping the relation. */
const parseRequiresPython = (text: string): string | null =>
  /^requires-python\s*=\s*">=\s*(\d+\.\d+)"/m.exec(text)?.[1] ?? null;

/** The raw `requires-python` spelling, kept for the problem text: a compound
 *  range such as `">=3.11,<4"` must be quoted as written, or the reader cannot
 *  tell which file to fix. */
const rawRequiresPython = (text: string): string | null =>
  /^requires-python\s*=\s*"([^"]*)"/m.exec(text)?.[1] ?? null;

/** Every `- python: "X.Y"` matrix entry, in file order. The CI matrix is a list
 *  of boundary probes, so an include entry is the shape to read. */
const parseMatrixPython = (text: string): string[] =>
  [...text.matchAll(/^\s*-\s+python:\s*"(\d+\.\d+)"\s*$/gm)].flatMap(match =>
    match[1] === undefined ? [] : [match[1]],
  );

/** One explicit numeric `python-version: "X.Y"` pin in a workflow file. */
type WorkflowPythonPin = Readonly<{ file: string; line: number; version: string }>;

/** Every explicit numeric `python-version: "X.Y"` pin across the workflows, in
 *  file order. Floating spellings (`"3.x"`, `${{ matrix.python }}`) are not
 *  pins and are skipped (relation 4). */
const parseWorkflowPythonPins = (workflows: Workflows): WorkflowPythonPin[] => {
  const pins: WorkflowPythonPin[] = [];
  for (const [file, text] of Object.entries(workflows)) {
    text.split(/\r?\n/).forEach((line, index) => {
      const hit = /^\s*python-version:\s*["'](\d+\.\d+)["']\s*(?:#.*)?$/.exec(line);
      if (hit?.[1] === undefined) return;
      pins.push({ file, line: index + 1, version: hit[1] });
    });
  }
  return pins;
};

/** Every `actions/setup-node@…` step body: from its `uses:` line up to the next
 *  step marker, so a sibling step's inputs are never read as this one's. */
const setupNodeSteps = (text: string): string[] => {
  const steps: string[] = [];
  for (const match of text.matchAll(/actions\/setup-node@/g)) {
    const rest = text.slice(match.index ?? 0);
    const nextStep = rest.search(/\n\s*-\s/);
    steps.push(nextStep < 0 ? rest : rest.slice(0, nextStep));
  }
  return steps;
};

/** The one spelling that reads the Node pin from its owner file. */
const READS_PACKAGE_PIN = /node-version-file:\s*"package\.json"/;

/** A second, literal Node pin beside the indirection (or without it). */
const LITERAL_NODE_VERSION = /\bnode-version:/;

/** `major.minor` -> a comparable pair. A non-X.Y spelling is null so the caller
 *  reports it instead of comparing a partial number. */
const parseXY = (version: string): readonly [number, number] | null => {
  const match = /^(\d+)\.(\d+)$/.exec(version.trim());
  if (match?.[1] === undefined || match[2] === undefined) return null;
  return [Number(match[1]), Number(match[2])];
};

/** -1 when a < b, 0 when equal, 1 when a > b; null when either is not X.Y. */
const compareXY = (a: string, b: string): number | null => {
  const left = parseXY(a);
  const right = parseXY(b);
  if (left === null || right === null) return null;
  if (left[0] !== right[0]) return left[0] < right[0] ? -1 : 1;
  if (left[1] !== right[1]) return left[1] < right[1] ? -1 : 1;
  return 0;
};

/** Leading major of a version range: "24.x" -> 24, "^26.6.5" -> 26, ">=24" -> 24. */
const parseMajor = (range: string): number | null => {
  const match = /^[\^~=v]*(?:>=\s*)?(\d+)/.exec(range.trim());
  if (match?.[1] === undefined) return null;
  return Number(match[1]);
};

type PackageFacts = {
  readonly enginesNode: string | null;
  readonly typesNode: string | null;
  readonly problem: string | null;
};

/** package.json is the one machine-readable source in this set, so it is parsed
 *  as JSON; a malformed file is a reported problem, not a thrown stack trace. */
const packageFacts = (text: string): PackageFacts => {
  try {
    const parsed = JSON.parse(text) as {
      engines?: { node?: unknown };
      devDependencies?: Record<string, unknown>;
    };
    const enginesNode = parsed.engines?.node;
    const typesNode = parsed.devDependencies?.["@types/node"];
    return {
      enginesNode: typeof enginesNode === "string" ? enginesNode : null,
      typesNode: typeof typesNode === "string" ? typesNode : null,
      problem: null,
    };
  } catch (error) {
    return {
      enginesNode: null,
      typesNode: null,
      problem: `package.json is not valid JSON: ${String(error)}`,
    };
  }
};

/** Two boundary versions: a single entry is not a boundary pair, and an empty
 *  matrix would let relation 1 pass by comparing against nothing. */
const MIN_MATRIX_VERSIONS = 2;

/** Every relation above, judged from text alone so a sample can drive it. */
const versionProblems = (facts: VersionFacts): string[] => {
  const problems: string[] = [];

  // 1. Python floor <=> CI python matrix.
  const floor = parseRequiresPython(facts.pyproject);
  if (floor === null) {
    const raw = rawRequiresPython(facts.pyproject);
    problems.push(
      raw === null
        ? "pyproject.toml: `requires-python` is missing, so the matrix relation cannot be judged"
        : `pyproject.toml: requires-python = "${raw}" has no simple \`>=X.Y\` floor (compound range or non-floor spelling), so the matrix relation cannot be judged`,
    );
  }
  const matrix = parseMatrixPython(facts.workflow);
  if (matrix.length < MIN_MATRIX_VERSIONS) {
    problems.push(
      `test.yaml: python matrix holds ${matrix.length} version(s); the boundary pair needs at least ${MIN_MATRIX_VERSIONS}`,
    );
  }
  for (const version of matrix) {
    if (!/^\d+\.\d+$/.test(version)) {
      problems.push(
        `test.yaml: matrix python ${JSON.stringify(version)} is not X.Y shaped`,
      );
      continue;
    }
    if (floor === null) continue;
    const order = compareXY(version, floor);
    if (order === null) {
      problems.push(
        `test.yaml: matrix python ${version} or the pyproject floor ${floor} is not X.Y shaped, so the floor relation cannot be judged`,
      );
    } else if (order < 0) {
      problems.push(
        `test.yaml: matrix python ${version} is below the pyproject floor ${floor}; CI would run an unsupported interpreter`,
      );
    }
  }
  if (floor !== null && !matrix.includes(floor)) {
    problems.push(
      `test.yaml: python matrix [${matrix.join(", ")}] does not test the pyproject floor ${floor}`,
    );
  }

  // 2. setup-node reads the Node pin from package.json.
  const setupDepsSteps = setupNodeSteps(facts.setupDeps);
  if (setupDepsSteps.length === 0) {
    problems.push(
      "setup-deps: no `actions/setup-node@` step, so nothing provisions the declared Node range",
    );
  }
  for (const step of setupDepsSteps) {
    if (!READS_PACKAGE_PIN.test(step)) {
      problems.push(
        'setup-deps: setup-node must read the Node pin from package.json via `node-version-file: "package.json"`',
      );
    }
    if (LITERAL_NODE_VERSION.test(step)) {
      problems.push(
        "setup-deps: setup-node must not add a literal `node-version:`; package.json engines.node is the one source",
      );
    }
  }

  // 2b. Single-entry assumption: the setup-deps composite injects the Node
  // version, so a workflow that calls setup-node directly must still read the
  // one pin and must never add a literal beside it. toolchain-guard compares
  // third-party action refs only, so this relation lives here.
  for (const [file, text] of Object.entries(facts.workflows)) {
    for (const step of setupNodeSteps(text)) {
      if (!READS_PACKAGE_PIN.test(step)) {
        problems.push(
          `${file}: workflow calls actions/setup-node@ directly; it must read node-version-file: "package.json" (the setup-deps composite is the single entry)`,
        );
      }
      if (LITERAL_NODE_VERSION.test(step)) {
        problems.push(
          `${file}: workflow setup-node must not add a literal \`node-version:\`; package.json engines.node is the one source`,
        );
      }
    }
  }

  // 3. Types never lag the runtime target; .nvmrc names the same major.
  const pkg = packageFacts(facts.packageJson);
  if (pkg.problem !== null) problems.push(pkg.problem);
  const enginesMajor = pkg.enginesNode === null ? null : parseMajor(pkg.enginesNode);
  if (enginesMajor === null || enginesMajor <= 0) {
    problems.push("package.json: engines.node is missing or has no leading major");
  }
  const typesMajor = pkg.typesNode === null ? null : parseMajor(pkg.typesNode);
  if (typesMajor === null) {
    problems.push(
      'package.json: devDependencies["@types/node"] is missing or has no leading major',
    );
  } else if (enginesMajor !== null && typesMajor < enginesMajor) {
    problems.push(
      `package.json: @types/node major ${typesMajor} lags engines.node major ${enginesMajor}; a runtime bump must raise the types too`,
    );
  }
  const nvmrcMajor = parseMajor(facts.nvmrc);
  if (nvmrcMajor === null) {
    problems.push(".nvmrc: no leading major, so nvm would resolve no version");
  } else if (enginesMajor !== null && nvmrcMajor !== enginesMajor) {
    problems.push(
      `.nvmrc major ${nvmrcMajor} disagrees with package.json engines.node major ${enginesMajor}`,
    );
  }

  // 4. Explicit python-version pins never fall below the floor.
  const pins = parseWorkflowPythonPins(facts.workflows);
  if (pins.length === 0) {
    problems.push(
      'workflows: no explicit `python-version: "X.Y"` pin found, so the floor relation would be vacuous',
    );
  }
  if (floor !== null) {
    for (const pin of pins) {
      const order = compareXY(pin.version, floor);
      if (order === null) {
        problems.push(
          `${pin.file}:${pin.line}: python-version ${pin.version} is not X.Y shaped, so the floor relation cannot be judged`,
        );
      } else if (order < 0) {
        problems.push(
          `${pin.file}:${pin.line}: python-version ${pin.version} is below the pyproject floor ${floor}`,
        );
      }
    }
  }

  return problems;
};

/** A self-consistent fact set: the disk shape, small enough to read, so each
 *  injected RED sample changes exactly one fact. */
const consistentFacts = (overrides: Partial<VersionFacts> = {}): VersionFacts => ({
  pyproject: 'requires-python = ">=3.11"\n',
  workflow:
    '    matrix:\n      include:\n        - python: "3.11"\n        - python: "3.15"\n',
  workflows: {
    "test.yaml":
      '      - uses: ./.github/actions/setup-deps\n        with:\n          python-version: "3.15"\n',
    "release.yaml":
      '      - uses: ./.github/actions/setup-deps\n        with:\n          python-version: "3.x"\n',
    "bundle.yaml":
      '      - uses: actions/setup-node@v6\n        with:\n          node-version-file: "package.json"\n',
  },
  setupDeps:
    'steps:\n  - uses: actions/setup-node@v6\n    with:\n      node-version-file: "package.json"\n',
  packageJson: JSON.stringify({
    engines: { node: "24.x" },
    devDependencies: { "@types/node": "^26.6.5" },
  }),
  nvmrc: "24\n",
  ...overrides,
});

describe("python and node version declarations keep their cross-file relations", () => {
  it("the repo files state one consistent set of version facts", () => {
    const facts = diskFacts();
    for (const [key, rel] of Object.entries(SOURCES)) {
      expect(facts[key as SourceKey].length, `${rel} read empty`).toBeGreaterThan(0);
    }
    // Problems first: a compound `requires-python` range must fail here with the
    // file name and the raw spelling, not on a later bare-shape assertion that
    // only says `expected '' to match /^\d+\.\d+$/`.
    const problems = versionProblems(facts);
    expect(
      problems,
      `the version declarations disagree:\n${problems.join("\n")}`,
    ).toEqual([]);
    // Anti-vacuous floors: the parsers must have found the real fields, not
    // fallen through to "no problems" on an unparsed file.
    expect(parseRequiresPython(facts.pyproject) ?? "").toMatch(/^\d+\.\d+$/);
    expect(parseMatrixPython(facts.workflow).length).toBeGreaterThanOrEqual(
      MIN_MATRIX_VERSIONS,
    );
    expect(parseWorkflowPythonPins(facts.workflows).length).toBeGreaterThan(0);
    expect(parseMajor(facts.nvmrc) ?? 0).toBeGreaterThan(0);
  });

  it("RED: a Python floor the CI matrix does not test", () => {
    const problems = versionProblems(
      consistentFacts({ pyproject: 'requires-python = ">=3.12"\n' }),
    );
    expect(problems).toContainEqual(
      expect.stringContaining("does not test the pyproject floor 3.12"),
    );
  });

  it("RED: a matrix entry below the Python floor", () => {
    const problems = versionProblems(
      consistentFacts({
        workflow:
          '    matrix:\n      include:\n        - python: "3.10"\n        - python: "3.11"\n        - python: "3.15"\n',
      }),
    );
    expect(problems).toContainEqual(
      expect.stringContaining("matrix python 3.10 is below the pyproject floor 3.11"),
    );
  });

  it("RED: a workflow python-version pin below the Python floor", () => {
    const problems = versionProblems(
      consistentFacts({
        workflows: {
          "test.yaml":
            '      - uses: ./.github/actions/setup-deps\n        with:\n          python-version: "3.10"\n',
        },
      }),
    );
    expect(problems).toContainEqual(
      expect.stringContaining("test.yaml:3: python-version 3.10 is below"),
    );
  });

  it("RED: a compound requires-python range names the file and the raw spelling", () => {
    const problems = versionProblems(
      consistentFacts({ pyproject: 'requires-python = ">=3.11,<4"\n' }),
    );
    expect(problems).toContainEqual(
      expect.stringContaining('pyproject.toml: requires-python = ">=3.11,<4"'),
    );
  });

  it("RED: a matrix without the boundary pair", () => {
    const problems = versionProblems(
      consistentFacts({ workflow: "    matrix:\n      python: []\n" }),
    );
    expect(problems).toContainEqual(
      expect.stringContaining("the boundary pair needs at least 2"),
    );
  });

  it("RED: a workflow calling setup-node with a literal node-version", () => {
    const problems = versionProblems(
      consistentFacts({
        workflows: {
          "test.yaml": [
            "      - uses: ./.github/actions/setup-deps",
            "        with:",
            '          python-version: "3.15"',
            "      - uses: actions/setup-node@v6",
            "        with:",
            '          node-version: "20"',
            "",
          ].join("\n"),
        },
      }),
    );
    expect(problems).toContainEqual(
      expect.stringContaining(
        "test.yaml: workflow setup-node must not add a literal `node-version:`",
      ),
    );
    expect(problems).toContainEqual(
      expect.stringContaining("must read node-version-file"),
    );
  });

  it("RED: a workflows set with no explicit python-version pin", () => {
    const problems = versionProblems(
      consistentFacts({ workflows: { "test.yaml": "steps:\n  - run: echo hi\n" } }),
    );
    expect(problems).toContainEqual(
      expect.stringContaining('no explicit `python-version: "X.Y"` pin found'),
    );
  });

  it("RED: @types/node major behind engines.node", () => {
    const problems = versionProblems(
      consistentFacts({
        packageJson: JSON.stringify({
          engines: { node: "26.x" },
          devDependencies: { "@types/node": "^24.0.0" },
        }),
      }),
    );
    expect(problems).toContainEqual(
      expect.stringContaining("@types/node major 24 lags engines.node major 26"),
    );
  });

  it("RED: a second literal Node pin inside setup-node", () => {
    const problems = versionProblems(
      consistentFacts({
        setupDeps:
          "steps:\n  - uses: actions/setup-node@v6\n    with:\n      node-version: 24\n",
      }),
    );
    expect(problems).toContainEqual(
      expect.stringContaining("must not add a literal `node-version:`"),
    );
  });

  it("RED: .nvmrc drifting from engines.node", () => {
    const problems = versionProblems(consistentFacts({ nvmrc: "22\n" }));
    expect(problems).toContainEqual(
      expect.stringContaining(".nvmrc major 22 disagrees"),
    );
  });

  it("GREEN: the consistent sample reports nothing", () => {
    expect(versionProblems(consistentFacts())).toEqual([]);
  });
});
