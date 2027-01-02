# `script/` — Developer tooling

Build the bundle, run the static guards, scaffold a new control. One directory,
organised by _function_, not by language.

## Layout

| Path             | Purpose                                                                                                                                                                                                                                                                |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `arg-parser.mjs` | Zero-dependency CLI primitive shared by `build/`, `check/` and `tool/`: `parseArgs` / `usageText` for flags, `isEntry` for the entry decision and `runCli` for the exit wire. Stays at the root by convention — a single shared util does not need a `lib/` directory. |
| `budget.json`    | Single source for every structural and performance budget number (bundle, test-size, module-size, perf). Gates read their thresholds from it.                                                                                                                          |
| `budget.mjs`     | Loader that exports the frozen `budget.json` table to the Node gates.                                                                                                                                                                                                  |
| `build/`         | JS bundle pipeline (esbuild config, PostCSS, registry scanner, dist-mode marker, glyph table, version resolver).                                                                                                                                                       |
| `check/`         | Static guards. Each file is one rule; the suffix tells you the language.                                                                                                                                                                                               |
| `tool/`          | Developer scaffolding (`new-control.mjs`).                                                                                                                                                                                                                             |

## CLI convention

Every `script/**` executable decides "am I the entry module?" through
`isEntry(import.meta.url, process.argv[1])`, or through the shared `runCli(main,
import.meta.url)` wire that wraps it and lands the returned code on
`process.exitCode`; `check/cli-entry.mjs` fails on a hand-rolled comparison or a
local exit wire. Flag-bearing scripts parse through `parseArgs(argv, SPEC)` and
print `usageText(SPEC)`; a scan-root guard keeps its positional CLI and reads
`argv[0]` in `main`. Zero-argument guards stay zero-argument.

## Language ownership

Each guard is written in the toolchain of the tree it inspects:

- `.mjs` guards check `foliplus/js/**` and `script/` itself (import boundaries,
  duplicate class definitions, listener leaks, popup placement, …).
- `.py` guards check `foliplus/**/*.py` (module size, docstring reST validity,
  CHANGELOG ordering, mojibake in staged files, …).

**We deliberately do not unify the language.** Using each inspected tree's own
toolchain keeps parsing and AST access cheap; a single-language rule would mean
cross-language parsing (tree-sitter or shelling out) with zero benefit.

## Cross-language exceptions

Two `.py` files inspect the JS tree. They are intentional, not oversights:

| File                          | What it checks                                                   | Why Python                                                                                                                                                           |
| ----------------------------- | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `check/dead_barrel_export.py` | Dead exports in `foliplus/js` with zero consumers repo-wide.     | Lives alongside the other barrel/registry guards that share the Python pre-commit group; the JS equivalent would duplicate the tree-walk logic already in this file. |
| `check/style_check.py`        | Code-style rules on `foliplus/js/*.ts` and `foliplus/css/*.css`. | Predates the eslint config consolidation; the rules were written against Python's `re` engine and have no direct eslint equivalent.                                  |

A third file joins that group for the CONFIG contract specifically:
`check/config_key_style.py` reads the generated `foliplus/js/config-schema.ts`
declaration (and, with `--dump`, the Python schema dump) to prove every
Python-to-JS payload key is snake_case. It is stdlib-only on purpose, so the
pre-commit hook runs in the isolated hook env; the generation-drift half needs
Python plus Node and lives in `make config-schema-verify` (wired into the CI
python job).

If you are about to add a new guard that inspects `foliplus/js/**`, prefer `.mjs`
unless you have a concrete reason not to.

## Adding a new guard

1. **File naming**: `check/` uses kebab-case for `.mjs` (`my-guard.mjs`) and
   snake_case for `.py` (`my_check.py`).
2. **Mirror test**: every module must have a corresponding test file under
   `test/js/script/check/` (`.mjs`) or `test/python/script/check/` (`.py`). The
   `toolchain-guard` vitest suite enforces this 1:1 mapping.
3. **Gate registration**: a `.py` guard goes to `.pre-commit-config.yaml` so it
   runs in `pre-commit.ci` on every PR; a `.mjs` guard goes into the `lint`
   chain in `package.json` so the CI lint job runs it. The `smoke_wheel.py`
   guard is the only exception — it runs in the release workflow instead (see
   below). The `script-check-registration` guard enforces that every
   `script/check/` module is named on one of these surfaces or in this README,
   imported as a shared helper, or allowlisted with a reason and a live
   reference; a guard wired nowhere fails.
4. **Private helpers**: module-private functions take a `_` prefix.

## Guard runtime matrix

Every `.py` guard under `script/check/` has a row here, and the Makefile
contract test asserts it, so a new guard cannot land without saying where it
runs.

| Guard                      | Runs where                                                                                |
| -------------------------- | ----------------------------------------------------------------------------------------- |
| `bare_reload.py`           | pre-commit.ci                                                                             |
| `changelog_check.py`       | pre-commit.ci (sort order) + `changelog` job in `.github/workflows/test.yaml` (existence) |
| `config_key_style.py`      | pre-commit.ci + `make config-schema-verify` (CI python job)                               |
| `dead_barrel_export.py`    | pre-commit.ci                                                                             |
| `declaration_key_index.py` | `make declaration-keys-verify` (CI python job)                                            |
| `docstring_check.py`       | pre-commit.ci                                                                             |
| `module_size_check.py`     | pre-commit.ci                                                                             |
| `mojibake_check.py`        | pre-commit.ci                                                                             |
| `pr_presence.py`           | `lint` job in `.github/workflows/test.yaml` (PR-only)                                     |
| `python_test_layout.py`    | pre-commit.ci                                                                             |
| `smoke_wheel.py`           | `release` workflow `sdist` job (wheel + sdist smoke steps)                                |
| `style_check.py`           | pre-commit.ci                                                                             |

## Lint-wired JS guards

The `.mjs` guards run in the `lint` chain of `package.json` (and therefore in
the CI lint job). **The chain is the list** — this page deliberately does not
repeat it, because a copied list drifts. Each guard has a CLI that exits 1 on a
violation and a 1:1 mirror test under `test/js/script/check/` (enforced by the
`toolchain-guard` suite).

## Size and coverage gates

The budget numbers live in `script/budget.json` (the single table read by the
gates through `budget.mjs`; the Python gate reads the JSON directly). The
codecov thresholds live in `codecov.yaml`. This table is the index, not a
second definition.

| Gate            | Rule                                                                                                                                                                                                         | Owner                                                         | Runs where                                        |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------- | ------------------------------------------------- |
| Bundle delta    | a bundle fails only when its growth crosses **both** `bundle.growthPct` and `bundle.minGrowthBytes` (brotli); either bar alone does not gate                                                                 | `build/bundle-size-check.mjs`                                 | `bundle.yaml` on PR/merge group, `--enforce` step |
| Bundle fuse     | an absolute brotli cap per artifact read from `bundle.fuse.caps`; the headroom warnings read `bundle.fuse.capRoundingBytes` / `bundle.fuse.minHeadroomBytes`; an artifact with no cap entry fails as unknown | `build/bundle-fuse.mjs`                                       | `bundle.yaml`                                     |
| Test size       | every `.test.ts` is at most `testSize.testLines` lines and every support file at most `testSize.supportLines`; an oversized file needs a burn-down entry and a stale entry fails                             | `check/test-size.mjs`                                         | pre-commit hook + the `lint` chain                |
| Perf budgets    | the wall-clock caps read from `perf.*` in `script/budget.json`, including the `fillValue` ceilings and the `listRebuildDivisor`; the structure-read ceiling and ratio are `perf.reads.*`                     | `test/js/perf/*` + `aggregate.test.ts` + `tree.reads.test.ts` | vitest `js` job                                   |
| Codecov patch   | added executable lines must meet the patch target in `codecov.yaml`; the local mirror reads that target so the two cannot disagree                                                                           | `check/patch-coverage.mjs`                                    | Codecov App in CI; the mirror is local-only       |
| Codecov project | the project target and threshold in `codecov.yaml`                                                                                                                                                           | `check/project-coverage.mjs`                                  | Codecov App in CI; the mirror is local-only       |

## Manual-only tools

- `check/project-coverage.mjs` mirrors codecov's project status locally. Run it
  after `make test` (it reads the same reports) to see a coverage regression
  before upload: `node script/check/project-coverage.mjs`. It is deliberately
  not in CI: the patch gate is `check/patch-coverage.mjs` and codecov judges the
  project total from the uploaded report.
- `check/underscore-prefix-scan.mjs` is the scanner behind
  `test/js/guard/underscore-prefix.test.ts`; the guard is the gate, so the CLI
  needs no separate wiring.

## Local/CI coverage boundaries

Some guards are deliberately asymmetric. Local green does **not** certify the
CI-only half, and CI red in that half is not a local regression:

| Guard                | Local                                                                                                            | CI                                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `changelog_check.py` | pre-commit hook `changelog-order` runs `--fix --skip-exists`: sort order only; no token, so existence is skipped | `changelog` job in `.github/workflows/test.yaml` runs `python script/check/changelog_check.py --path CHANGELOG.md` (default check mode; there is no `--check` flag) with `GITHUB_TOKEN` and validates that every `#NNN` exists. Only a real 404 fails; transient network failures (connection reset, timeout, exhausted 5xx) are retried with backoff and then degraded to a warning |
| `smoke_wheel.py`     | no `make` target; `test/python/script/check/test_smoke_wheel.py` covers pure helpers only                        | `release` workflow installs the built wheel and sdist into isolated targets and renders every control                                                                                                                                                                                                                                                                                |

The script surfaces name each other: `changelog_check.py --help` points at the
`changelog` job, and the `smoke_wheel.py` docstring points at the release
workflow and its unit-test substitute. Keep those pointers in sync with this
table and with the workflow comments.

The existence check is the only **network-dependent** guard. It retries a
transient failure (bounded, exponential backoff, explicit timeout) and then
reports a warning instead of failing, so CI jitter cannot turn a PR red; a
definitive 404 remains a hard violation. Tests in
`test/python/script/check/test_changelog_check.py` pin that split.
