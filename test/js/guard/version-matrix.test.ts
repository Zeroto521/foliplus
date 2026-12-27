// test/js/guard/version-matrix — Python and Node version declarations and CI matrix keep consistent boundary relations
//
// Five files state the same two version facts, and each can drift on its own:
// pyproject.toml owns the Python floor, .github/workflows/test.yaml owns the
// boundary versions CI actually provisions, .github/actions/setup-deps/action.yaml
// owns where the Node pin is read from, package.json owns the Node runtime range
// and the @types/node major, and .nvmrc owns the developer-facing Node major.
// Nothing compared them, so raising the Python floor could leave CI testing an
// unsupported version, and a Node bump could leave stale types or a stale nvm
// default behind.
//
// Relations pinned here. Each fails closed: a field that cannot be parsed is a
// reported problem, never an empty pass.
//   1. pyproject floor <=> CI python matrix: the matrix tests the floor, holds
//      at least two versions, and every entry is X.Y shaped.
//   2. setup-deps setup-node reads the Node pin from package.json
//      (node-version-file) and adds no literal node-version beside it.
//   3. package.json @types/node major >= engines.node major (types may lead the
//      runtime target, never lag it), and .nvmrc names the same major.
//
// Scope: version declarations only. Third-party action refs are a different
// fact with its own guard (toolchain-guard), so nothing here re-checks them.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/** Repo root: vitest runs with the checkout as cwd, the convention every guard
 *  here uses. */
const ROOT = resolve(".");

/** The five files, keyed by the fact each one carries. */
const SOURCES = {
  pyproject: "pyproject.toml",
  workflow: ".github/workflows/test.yaml",
  setupDeps: ".github/actions/setup-deps/action.yaml",
  packageJson: "package.json",
  nvmrc: ".nvmrc",
} as const;

type SourceKey = keyof typeof SOURCES;

/** One repo file's text, keyed by the fact it carries. */
type VersionFacts = Readonly<Record<SourceKey, string>>;

const diskFacts = (): VersionFacts => ({
  pyproject: readFileSync(resolve(ROOT, SOURCES.pyproject), "utf8"),
  workflow: readFileSync(resolve(ROOT, SOURCES.workflow), "utf8"),
  setupDeps: readFileSync(resolve(ROOT, SOURCES.setupDeps), "utf8"),
  packageJson: readFileSync(resolve(ROOT, SOURCES.packageJson), "utf8"),
  nvmrc: readFileSync(resolve(ROOT, SOURCES.nvmrc), "utf8"),
});

/** `requires-python = ">=3.11"` -> "3.11". A missing or non-floor spelling is
 *  null, and the caller reports it rather than skipping the relation. */
const parseRequiresPython = (text: string): string | null =>
  /^requires-python\s*=\s*">=\s*(\d+\.\d+)"/m.exec(text)?.[1] ?? null;

/** Every `- python: "X.Y"` matrix entry, in file order. The CI matrix is a list
 *  of boundary probes, so an include entry is the shape to read. */
const parseMatrixPython = (text: string): string[] =>
  [...text.matchAll(/^\s*-\s+python:\s*"(\d+\.\d+)"\s*$/gm)].flatMap(match =>
    match[1] === undefined ? [] : [match[1]],
  );

/** The `actions/setup-node@…` step body: from its `uses:` line up to the next
 *  step marker, so a sibling step's inputs are never read as this one's. */
const setupNodeStep = (text: string): string | null => {
  const start = text.indexOf("actions/setup-node@");
  if (start < 0) return null;
  const rest = text.slice(start);
  const nextStep = rest.search(/\n\s*-\s/);
  return nextStep < 0 ? rest : rest.slice(0, nextStep);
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
    problems.push(
      'pyproject.toml: no `requires-python = ">=X.Y"` floor, so the matrix relation cannot be judged',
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
    }
  }
  if (floor !== null && !matrix.includes(floor)) {
    problems.push(
      `test.yaml: python matrix [${matrix.join(", ")}] does not test the pyproject floor ${floor}`,
    );
  }

  // 2. setup-node reads the Node pin from package.json.
  const nodeStep = setupNodeStep(facts.setupDeps);
  if (nodeStep === null) {
    problems.push(
      "setup-deps: no `actions/setup-node@` step, so nothing provisions the declared Node range",
    );
  } else {
    if (!/node-version-file:\s*"package\.json"/.test(nodeStep)) {
      problems.push(
        'setup-deps: setup-node must read the Node pin from package.json via `node-version-file: "package.json"`',
      );
    }
    if (/\bnode-version:/.test(nodeStep)) {
      problems.push(
        "setup-deps: setup-node must not add a literal `node-version:`; package.json engines.node is the one source",
      );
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

  return problems;
};

/** A self-consistent fact set: the disk shape, small enough to read, so each
 *  injected RED sample changes exactly one fact. */
const consistentFacts = (overrides: Partial<VersionFacts> = {}): VersionFacts => ({
  pyproject: 'requires-python = ">=3.11"\n',
  workflow:
    '    matrix:\n      include:\n        - python: "3.11"\n        - python: "3.15"\n',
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
  it("the five repo files state one consistent set of version facts", () => {
    const facts = diskFacts();
    for (const [key, rel] of Object.entries(SOURCES)) {
      expect(facts[key as SourceKey].length, `${rel} read empty`).toBeGreaterThan(0);
    }
    // Anti-vacuous floor: the parsers must have found the real fields, not
    // fallen through to "no problems" on an unparsed file.
    expect(parseRequiresPython(facts.pyproject) ?? "").toMatch(/^\d+\.\d+$/);
    expect(parseMatrixPython(facts.workflow).length).toBeGreaterThanOrEqual(
      MIN_MATRIX_VERSIONS,
    );
    expect(parseMajor(facts.nvmrc) ?? 0).toBeGreaterThan(0);
    expect(versionProblems(facts)).toEqual([]);
  });

  it("RED: a Python floor the CI matrix does not test", () => {
    const problems = versionProblems(
      consistentFacts({ pyproject: 'requires-python = ">=3.12"\n' }),
    );
    expect(problems).toContainEqual(
      expect.stringContaining("does not test the pyproject floor 3.12"),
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
