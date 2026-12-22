"""Static guard: browser JS lives in ``test/js/browser`` as ``.js`` files.

Python may place script tags, data attributes and ``_js(...)`` reads, but it
must not embed or concatenate JS source strings. The JS tree is the single
source (``test/python/conftest.py:_js`` reads from it), so a probe can be
reviewed, linted and reused like any other file instead of being maintained as
a Python string.

Three shapes are scanned, matching the legacy inventory:

1. ``re.sub``/``re.subn`` whose pattern or replacement contains ``window.`` /
   ``document.`` (the ``window.__x = \\1`` splice).
2. A JS-bearing string that lands in the page as ``<script>`` content or a JS
   host (``html``/``prelude``/``stub``/``*_JS``/``*_PRELUDE``), including
   f-strings that write ``window.__*`` / ``window.map`` / ``document.``.
3. A literal JS string passed to Playwright ``evaluate`` /
   ``wait_for_function`` / ``add_init_script`` / ``eval_on_selector*``.

The legacy allowlist is a burn-down ``{file: (expected_hits, reason)}`` table:
a file may only keep its exact reviewed count, and an entry whose count drops
to zero is stale and fails. New files start at zero.
"""

from __future__ import annotations

import ast
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
SCAN_DIRS = (ROOT / "test" / "python", ROOT / "foliplus")
SKIP_DIRS = {"__pycache__", ".venv", "build", "dist", ".mypy_cache", ".ruff_cache"}

JS_TOKENS = re.compile(
    r"window\.|document\.|\baddEventListener\b|\bquerySelector\b|"
    r"\bdispatchEvent\b|=>|\bfunction\s*\(|\.addTo\(|\bclassList\b"
)
PROTOTYPE_GLOBAL = re.compile(r"window\.__|window\.map\b|document\.")
EVAL_METHODS = {
    "evaluate",
    "wait_for_function",
    "add_init_script",
    "eval_on_selector",
    "eval_on_selector_all",
}
REGEX_METHODS = {"sub", "subn"}
JS_HOST_NAME = re.compile(r"(?i)(?:^|_)(?:html|prelude|stub|script|js)$")
SNIPPET_HELPERS = {"_js", "snippet", "snippet_fn"}

# Burn-down policy: every remaining entry belongs to a later batch (LayerControl
# family) or the product template (foliplus/_asset.py). Batch 1 leaves exactly
# these; each batch that migrates a file deletes its entry.
_LAYER_BATCH = (
    "Batch 2 pending: LayerControl browser probes still splice JS into the "
    "rendered page; migrated by its own batch"
)

LEGACY_ALLOWLIST: dict[str, tuple[int, str]] = {
    "foliplus/_asset.py": (
        2,
        "Batch 3 pending: product template JS (shared-header bootstrap and the "
        "component IIFE wrapper); needs the template-asset decision",
    ),
    "test/python/control/LayerControl/focus/test_focus.py": (1, _LAYER_BATCH),
    "test/python/control/LayerControl/helper.py": (2, _LAYER_BATCH),
    "test/python/control/LayerControl/helper_browser.py": (1, _LAYER_BATCH),
    "test/python/control/LayerControl/listPanel/test_row_style.py": (2, _LAYER_BATCH),
    "test/python/control/LayerControl/overlayPanel/test_dropdown.py": (1, _LAYER_BATCH),
    "test/python/control/LayerControl/overlayPanel/test_filter.py": (1, _LAYER_BATCH),
    "test/python/control/LayerControl/shell/test_no_basemap_honesty.py": (
        1,
        _LAYER_BATCH,
    ),
    "test/python/control/LayerControl/shell/test_pane_register.py": (1, _LAYER_BATCH),
    "test/python/control/LayerControl/shell/test_panel.py": (1, _LAYER_BATCH),
    "test/python/control/LayerControl/shell/test_panel_browser.py": (3, _LAYER_BATCH),
    "test/python/control/LayerControl/shell/test_quickstart_browser.py": (
        4,
        _LAYER_BATCH,
    ),
    "test/python/control/LayerControl/shell/test_zoom.py": (1, _LAYER_BATCH),
    "test/python/control/LayerControl/style/test_border_value.py": (1, _LAYER_BATCH),
    "test/python/control/LayerControl/style/test_marker.py": (1, _LAYER_BATCH),
    "test/python/control/LayerControl/style/test_scheme_close.py": (2, _LAYER_BATCH),
    "test/python/control/LayerControl/style/test_scheme_picker.py": (4, _LAYER_BATCH),
    "test/python/control/LayerControl/style/test_value.py": (1, _LAYER_BATCH),
}


def _text(node: ast.AST) -> str | None:
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    if isinstance(node, ast.JoinedStr):
        out: list[str] = []
        for value in node.values:
            if isinstance(value, ast.Constant) and isinstance(value.value, str):
                out.append(value.value)
            else:
                out.append("{}")
        return "".join(out)
    return None


def _is_docstring(node: ast.AST, stack: list[ast.AST]) -> bool:
    if len(stack) < 2:
        return False
    parent, owner = stack[-1], stack[-2]
    if not isinstance(parent, ast.Expr):
        return False
    body = getattr(owner, "body", None)
    return bool(body) and body[0] is parent


def _call_name(call: ast.Call) -> str:
    try:
        return ast.unparse(call.func).split(".")[-1]
    except Exception:  # pragma: no cover - ast.unparse is total for parsed code
        return ""


def _host_name(ancestors: list[ast.AST]) -> str | None:
    for node in ancestors:
        if isinstance(node, ast.Assign):
            for target in node.targets:
                if isinstance(target, ast.Name) and JS_HOST_NAME.search(target.id):
                    return target.id
        if isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
            if JS_HOST_NAME.search(node.target.id):
                return node.target.id
    return None


def _concatenated_into_html(ancestors: list[ast.AST]) -> bool:
    for node in ancestors:
        if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Add):
            try:
                left = ast.unparse(node.left)
            except Exception:  # pragma: no cover
                continue
            if re.search(r"\bhtml\b", left):
                return True
    return False


def _in_script_concat(ancestors: list[ast.AST]) -> bool:
    """The string is one operand of a `+` chain that also writes `<script>`."""
    for node in ancestors:
        if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Add):
            try:
                text = ast.unparse(node)
            except Exception:  # pragma: no cover
                continue
            if "<script" in text:
                return True
    return False


def _scan_source(source: str, filename: str = "<scan>") -> list[tuple[int, str]]:
    """(line, rule) for every JS-source string in *source*."""
    tree = ast.parse(source, filename=filename)
    hits: list[tuple[int, str]] = []
    stack: list[ast.AST] = []

    class Visitor(ast.NodeVisitor):
        def generic_visit(self, node: ast.AST) -> None:
            stack.append(node)
            super().generic_visit(node)
            stack.pop()

        def visit_Constant(self, node: ast.Constant) -> None:
            self._check(node)

        def visit_JoinedStr(self, node: ast.JoinedStr) -> None:
            self._check(node)
            # Check the interpolated expressions only; the constant parts were
            # judged once as a whole string above.
            for value in node.values:
                if isinstance(value, ast.FormattedValue):
                    self.visit(value.value)

        def _check(self, node: ast.AST) -> None:
            if _is_docstring(node, stack):
                return
            text = _text(node)
            if text is None or not JS_TOKENS.search(text):
                return
            ancestors = list(reversed(stack))
            calls = [a for a in ancestors if isinstance(a, ast.Call)]
            nearest = calls[0] if calls else None
            name = _call_name(nearest) if nearest else ""
            if name in REGEX_METHODS and re.search(r"window\.|document\.", text):
                hits.append((node.lineno, "regex-injection"))
                return
            if name in EVAL_METHODS:
                # A path read by _js()/snippet() is not a JS literal argument.
                inner = [c for c in calls if c is not nearest]
                if not any(_call_name(c) in SNIPPET_HELPERS for c in inner):
                    hits.append((node.lineno, "evaluate-literal"))
                    return
            host = _host_name(ancestors)
            js_context = (
                isinstance(node, ast.JoinedStr)
                or host is not None
                or _concatenated_into_html(ancestors)
                or _in_script_concat(ancestors)
            )
            if js_context and (
                PROTOTYPE_GLOBAL.search(text)
                or "<script" in text
                or (isinstance(node, ast.JoinedStr) and re.search(r"\(\(\)\s*=>", text))
            ):
                hits.append((node.lineno, "script-js"))

    Visitor().visit(tree)
    return hits


def _scan_tree() -> dict[str, list[tuple[int, str]]]:
    found: dict[str, list[tuple[int, str]]] = {}
    for root in SCAN_DIRS:
        for path in sorted(root.rglob("*.py")):
            if any(part in SKIP_DIRS for part in path.parts):
                continue
            rel = path.relative_to(ROOT).as_posix()
            hits = _scan_source(path.read_text(encoding="utf-8"), str(path))
            if hits:
                found[rel] = hits
    return found


def _allowlist_problems(
    found: dict[str, list[tuple[int, str]]],
    allowlist: dict[str, tuple[int, str]],
) -> list[str]:
    problems: list[str] = []
    for file, hits in sorted(found.items()):
        if file in allowlist:
            continue
        rules = ", ".join(f"{line}:{rule}" for line, rule in hits)
        problems.append(
            f"{file}: {len(hits)} inline JS hit(s) not in the allowlist ({rules})"
        )
    for file, (count, _reason) in sorted(allowlist.items()):
        if file not in found:
            problems.append(f"{file}: allowlist entry is stale, no inline JS left")
        elif count != len(found[file]):
            problems.append(
                f"{file}: allowlist expects {count} inline JS hit(s), found {len(found[file])}"
            )
    return problems


def test_no_new_inline_js_in_python():
    """The real tree: every remaining inline-JS file is an exact allowlist entry."""
    assert _allowlist_problems(_scan_tree(), LEGACY_ALLOWLIST) == []


def test_allowlist_is_scoped_and_reasoned():
    """Only the pending LayerControl family and the product template may remain."""
    for file, (count, reason) in LEGACY_ALLOWLIST.items():
        assert count > 0, file
        assert len(reason) >= 10, file
        assert file == "foliplus/_asset.py" or "LayerControl" in file, file


def test_red_regex_injection():
    source = 'html = re.sub(r"(new X\\(\\)\\.addTo\\(map\\);\\))", r"window.__x = \\1", html)'
    assert _scan_source(source) == [(1, "regex-injection")]


def test_red_script_fstring():
    source = 'html += f"<script>window.__x = {value}</script>"'
    assert _scan_source(source) == [(1, "script-js")]


def test_red_evaluate_literal():
    # Split after the method name so browser-probe's line scanner (which looks
    # for `.evaluate(` immediately followed by a quote) does not read this
    # fixture as a real inline evaluate call; the guard under test parses the
    # concatenated source.
    source = "page.evaluate" + "('() => window.__x.click()')"
    assert _scan_source(source) == [(1, "evaluate-literal")]


def test_no_false_positive_on_readback_paths_and_fixtures():
    clean = [
        # assertion readback, not injection
        'assert "window.foliplus.localeTables = {" in html',
        # _js path string: not JS source
        'page.evaluate(_js("MeasureControl/read_localStorage_measurements"))',
        # HTML fixture with a script tag but no JS source of ours
        'html = "<html><body><script>var x = 1;</script></body></html>"',
        # escaping payload fixture, not executable test JS
        'PAYLOAD = "</script><script>window.__pwn=1</script>"',
        # a JS file read by path
        'stub = _js("_probe/_export_stubs")',
    ]
    for source in clean:
        assert _scan_source(source) == [], source


def test_allowlist_reports_drift_and_staleness():
    found = {"a.py": [(1, "regex-injection")]}
    assert _allowlist_problems(found, {}) == [
        "a.py: 1 inline JS hit(s) not in the allowlist (1:regex-injection)"
    ]
    assert _allowlist_problems(found, {"a.py": (2, "reviewed reason")}) == [
        "a.py: allowlist expects 2 inline JS hit(s), found 1"
    ]
    assert _allowlist_problems({}, {"a.py": (1, "reviewed reason")}) == [
        "a.py: allowlist entry is stale, no inline JS left"
    ]
