.PHONY : help
.PHONY: lint lint-py lint-js html info env
.PHONY: dist build-js build-js-dev build-python
.PHONY: test test-browser test-browser-probe test-python test-python-fast test-js config-schema-verify declaration-keys-verify
.PHONY: bundle-size-check bundle-gates
.PHONY: clean clean-build clean-pyc clean-cov clean-html clean-bundle-treemap

help:
	@echo "'clean'        - remove all build/cache artifacts"
	@echo "'lint'         - local aggregate of the CI quality gates: pre-commit (py) + prettier/eslint/tsc (js)"
	@echo "'html'         - build HTML docs in doc/_build/html"
	@echo "'info'         - show environment info"
	@echo "'env'          - bootstrap per-worktree .venv with uv"
	@echo "'dist'         - build-js + build-python (full release)"
	@echo "'build-js'     - minify JS/CSS with esbuild to foliplus/dist/"
	@echo "'build-js-dev' - build JS/CSS without minification (for tests)"
	@echo "'build-python' - build sdist + wheel only"
	@echo "               NOTE: use 'make dist' for releases — never a bare"
	@echo "               'python -m build', which skips the JS build gate"
	@echo "'test'         - run all tests with coverage"
	@echo "'test-browser' - run browser tests"
	@echo "'test-python'  - run all Python tests (unit + browser)"
	@echo "'test-python-fast' - run Python tests without the browser (local quick pass)"
	@echo "'test-js'      - run JS tests (skip Python)"
	@echo "'config-schema-verify' - regenerate the CONFIG schema and verify the generated TS copy"
	@echo "'declaration-keys-verify' - regenerate the declaration-key index and assert the committed block matches"
	@echo "'bundle-size-check'   - report-only bundle sizes (brotli); stale or missing baseline warns, never fails"
	@echo "'bundle-size:strict' - opt-in npm script: same table with --enforce (fails on stale/missing baseline or breach)"
	@echo "'bundle-gates'   - build + run fuse and delta gates (CI)"
	@echo "'clean-build'  - remove build artifacts"
	@echo "'clean-pyc'    - remove Python cache files"
	@echo "'clean-cov'    - remove coverage files"
	@echo "'clean-html'   - remove built documentation"

clean-build:
	rm -rf *.egg-info
	rm -rf build/
	rm -rf dist/
	rm -rf foliplus/.build
	rm -rf foliplus/dist

clean-pyc:
	find . -name '*.pyc' -exec rm -f {} +
	find . -name '*.pyo' -exec rm -f {} +
	find . -name '*~' -exec rm -f {} +

clean-cov:
	rm -rf coverage.xml .coverage coverage/

clean-html:
	rm -rf doc/_build
	rm -rf doc/source/_build

clean-bundle-treemap:
	rm -f bundle-treemap.html

clean: clean-build clean-pyc clean-cov clean-html clean-bundle-treemap

# Local aggregate of the required CI quality gates (format / lint /
# typecheck in .github/workflows/test.yaml, plus the pre-commit hooks CI only
# reaches through pre-commit.ci). One command, same verdicts as CI:
#   lint-py — pre-commit run -a: ruff, ruff-format, mypy, codespell and the
#             repo-local guards (.pre-commit-config.yaml is the list). They are
#             already hooks, so one run covers them.
#   lint-js — prettier, eslint (with the script/check .mjs gates) and tsc,
#             in CI's job order; the cheapest signal fails first. The guard
#             list is package.json's `lint` chain; do not restate it here.
lint: lint-py lint-js

lint-py:
	pre-commit run -a -v

lint-js:
	npm run format:check
	npm run lint
	npm run typecheck

dist: build-js build-python

build-js:
	npm run build

build-js-dev:
	npm run build:dev

# Local default is report-only: print the table (or the bare size listing),
# warn on a stale or missing baseline, and never fail. A hard gate is opt-in
# via npm run bundle-size:strict, which passes --baseline=base-sizes.json and
# --enforce. CI's bundle job runs its own enforce step, but that job is not a
# required check, so the local default stays advisory. Capture a baseline with
# node script/build/bundle-size-check.mjs --emit=base-sizes.json first.
bundle-size-check: build-js
	npm run bundle-size:check

bundle-gates: build-js
	node script/build/bundle-fuse.mjs
	@if [ -f base-sizes.json ]; then \
		node script/build/bundle-size-check.mjs --baseline=base-sizes.json --enforce; \
	else \
		echo "No baseline — skipping delta check."; \
	fi

build-python:
	# `foliplus/dist` is not under version control, so without this gate
	# `uv build` happily ships a wheel with zero bundled JS/CSS — it installs,
	# imports, and renders maps with no controls. Fail here instead.
	npm run build:verify
	uv build
	uvx twine check --strict dist/*
	ls -l dist

# Parallel test workers. Use CPU count by default, override with JOBS=N.
JOBS ?= auto

# One pytest invocation for every Python target. The browser marker split and
# the browser junit name are the only per-target differences; the coverage
# flags live here once so a new target cannot silently drop one.
PYTEST = pytest -v -r a --color=yes -n $(JOBS)
PYTEST_COV = --cov=foliplus --cov=script --cov-append --cov-report=term-missing --cov-report=xml
PYTEST_JUNIT = -o junit_family=legacy --junitxml=junit.xml
PYTEST_PY = $(PYTEST) $(PYTEST_COV) $(PYTEST_JUNIT) test/python

test: build-js-dev test-js
	npm run build:verify
	$(PYTEST_PY)

# Full Python suite (unit + browser). This is the honest name for the Python
# half of `test`; the browser marker is not filtered here.
test-python: build-js-dev
	npm run build:verify
	$(PYTEST_PY)

# Local quick pass: everything except browser tests (no Playwright needed).
test-python-fast: build-js-dev
	npm run build:verify
	$(PYTEST) -m "not browser" $(PYTEST_COV) $(PYTEST_JUNIT) test/python

test-browser: build-js-dev
	npm run build:verify
	$(PYTEST) -m "browser" $(PYTEST_COV) -o junit_family=legacy --junitxml=test-browser.junit.xml test/python

# The browser probe corpus (test/js/browser) has its own inventory + headless
# smoke so a broken probe is visible without the full browser suite.
test-browser-probe:
	node script/check/browser-probe.mjs --strict
	pytest -v -r a --color=yes --tb=short -m "browser" test/python/guard/test_browser_probe.py

# CONFIG contract gate: the generated artifacts are committed, so a
# Python-side field change must be regenerated (never hand-edited), every
# contract key must be snake_case on both sides, and the test fixture must
# match the schema defaults. Runs in the CI python job before the suite so a
# stale generated file fails the fast gate instead of surfacing later in
# pytest/vitest.
config-schema-verify:
	@mkdir -p foliplus/.build/js
	python -m foliplus._config_schema --out foliplus/.build/js/config-schema.json
	node script/build/emit-config-schema.mjs --json foliplus/.build/js/config-schema.json --verify
	node script/build/emit-component-registry.mjs --json foliplus/.build/js/config-schema.json --verify
	node test/js/script/emit-config-fixture.mjs --json foliplus/.build/js/config-schema.json --verify
	python script/check/config_key_style.py --dump foliplus/.build/js/config-schema.json

# Declaration guide key index: generated from the Python key vocabulary, so a
# new *_KEY cannot ship without the guide noticing. Runs in the CI python job.
declaration-keys-verify:
	python script/check/declaration_key_index.py --check

test-js: build-js-dev
	npm test

html:
	make -C doc/source html

info:
	@python -c "import platform,sys,os; print(f'Python: {sys.version.split()[0]}'); print(f'Platform: {platform.platform(terse=True)}')"
	@python -c "from foliplus import __version__; print(f'foliplus: {__version__}')"
	@python -c "import folium; print(f'folium: {folium.__version__}')"
	@python -c "import folium, os, re; folium_dir = os.path.dirname(folium.__file__); fp = os.path.join(folium_dir, 'folium.py'); c = open(fp).read(); m = re.search(r'leaflet@([\d.]+)', c); print(f'Leaflet: {m.group(1)}' if m else 'Leaflet: unknown')"
	@python -c "import json, re; d = json.load(open('foliplus/cdn.json')); [print(('{:<20s} {:<20s} {}'.format(c, n, re.search(r'@([\d.]+)', u).group(1) if re.search(r'@([\d.]+)', u) else '?'))) for c, s in sorted(d.items()) for n, u in s.items()]"

env:
	@command -v uv >/dev/null 2>&1 || { echo "uv not found: https://docs.astral.sh/uv/getting-started/installation"; exit 1; }
	@command -v git >/dev/null 2>&1 || { echo "git not found"; exit 1; }
	uv venv
	uv sync --group dev
	@echo ""
	@echo "Done. Then: source .venv/bin/activate"
	@echo "For browser tests also run: playwright install chromium"
	@echo ""
	@echo "== line endings =="
	@eol=$$(git config --get core.eolInput 2>/dev/null); \
		if [ "$$eol" != "false" ]; then \
			git config core.eolIndex true; \
			git config core.eolInput false; \
			echo "  set core.eolIndex=true + core.eolInput=false"; \
			echo "  new/changed files are LF from now on"; \
		fi; \
		bad=$$(git ls-files --eol | awk '$$2 != "w/lf" && $$2 != "w/none" && $$2 != "w/-text" {n++} END{print n+0}'); \
		if [ "$$bad" -gt 0 ]; then \
			echo "  $$bad tracked file(s) still CRLF in the working tree. To settle:"; \
			echo "    git add --renormalize . && git commit"; \
		else \
			echo "  clean: index and working tree are both LF"; \
		fi
