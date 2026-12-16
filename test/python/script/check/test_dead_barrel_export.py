"""Tests for ``script/check/dead_barrel_export.py`` — dead barrel/type.ts export detection.

The script scans all ``.ts`` files, builds a ``(file, symbol)`` dependency
graph, and reports barrel/type.ts exports that cannot reach a terminal
consumer (real code file, test file, IIFE entry, config-schema.ts, or
Python string reference). Barrel chains are resolved via BFS reachability.

Exemptions: 8 IIFE component entry ``index.ts`` files and ``config-schema.ts``.
"""

from __future__ import annotations

import ast
import json
import runpy
import sys
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
REPO_ROOT = HERE.parents[3]
SCRIPT = REPO_ROOT / "script" / "check" / "dead_barrel_export.py"


class _ModuleView:
    def __init__(self, namespace: dict):
        self._ns = namespace

    def __getattr__(self, name: str):
        try:
            return self._ns[name]
        except KeyError as exc:
            raise AttributeError(name) from exc

    def __getitem__(self, name: str):
        return self._ns[name]

    def __setitem__(self, name: str, value):
        self._ns[name] = value

    def get(self, name: str, default=None):
        return self._ns.get(name, default)


mod = _ModuleView(runpy.run_path(str(SCRIPT)))


def _run(capsys, monkeypatch) -> int:
    monkeypatch.setattr(sys, "argv", ["dead_barrel_export.py"])
    return mod.main()


def _make(tmp_path: Path, rel: str, content: str = "") -> Path:
    f = tmp_path / rel
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_text(content, encoding="utf-8")
    return f


class TestStripForParsing:
    def test_line_comment_is_removed(self):
        assert "comment" not in mod.strip_for_parsing("a // comment")

    def test_block_comment_is_removed(self):
        out = mod.strip_for_parsing("a /* comment */ b")
        assert "comment" not in out
        assert "a" in out and "b" in out

    def test_multiline_block_comment(self):
        out = mod.strip_for_parsing("a /*\ncomment\n*/ b")
        assert "comment" not in out

    def test_string_content_is_preserved(self):
        assert 'import { x } from "./util.js";' in mod.strip_for_parsing(
            'import { x } from "./util.js";'
        )

    def test_slash_inside_string_is_kept(self):
        out = mod.strip_for_parsing('import { x } from "//server/path";')
        assert "//server/path" in out

    def test_code_outside_comment_is_kept(self):
        assert mod.strip_for_parsing("const x = 1;") == "const x = 1;"

    def test_empty_string(self):
        assert mod.strip_for_parsing("") == ""

    def test_slash_alone_is_kept(self):
        assert mod.strip_for_parsing("a / b") == "a / b"


class TestParseSymbolList:
    def test_single_symbol(self):
        assert mod._parse_symbol_list("X") == [("X", "X")]

    def test_multiple_symbols(self):
        assert mod._parse_symbol_list("X, Y") == [("X", "X"), ("Y", "Y")]

    def test_aliased_symbol(self):
        assert mod._parse_symbol_list("X as Y") == [("Y", "X")]

    def test_type_qualifier(self):
        assert mod._parse_symbol_list("type X") == [("X", "X")]

    def test_empty_string(self):
        assert mod._parse_symbol_list("") == []

    def test_trailing_comma(self):
        assert mod._parse_symbol_list("X, Y,") == [("X", "X"), ("Y", "Y")]


class TestResolveImport:
    def test_relative_path(self, tmp_path):
        _make(tmp_path, "a/util.ts")
        fp = str(tmp_path / "a" / "index.ts")
        out = mod._resolve_import(fp, "./util.js", str(tmp_path))
        assert out is not None
        assert Path(out).as_posix().endswith("a/util.ts")

    def test_alias_common(self, tmp_path):
        _make(tmp_path, "foliplus/js/platform/log.ts")
        fp = str(tmp_path / "foliplus" / "js" / "a" / "index.ts")
        out = mod._resolve_import(fp, "#platform/log.js", str(tmp_path))
        assert out is not None

    def test_alias_core(self, tmp_path):
        _make(tmp_path, "foliplus/js/core/lifecycle/component.ts")
        fp = str(tmp_path / "foliplus" / "js" / "a" / "index.ts")
        out = mod._resolve_import(fp, "#core/lifecycle/component.js", str(tmp_path))
        assert out is not None

    def test_alias_control(self, tmp_path):
        _make(tmp_path, "foliplus/js/control/LayerControl/const.ts")
        fp = str(tmp_path / "foliplus" / "js" / "a" / "index.ts")
        out = mod._resolve_import(fp, "#control/LayerControl/const.js", str(tmp_path))
        assert out is not None
        assert out.endswith(
            str(Path("foliplus") / "js" / "control" / "LayerControl" / "const.ts")
        )

    def test_alias_ui(self, tmp_path):
        # The #ui/ mapping (same shape as #platform/#core): the barrel
        # (#ui/index.js) re-exports the ui modules, so the graph must
        # resolve it or the barrel's re-exports are judged dead.
        _make(tmp_path, "foliplus/js/ui/panelChrome.ts")
        fp = str(tmp_path / "foliplus" / "js" / "a" / "index.ts")
        out = mod._resolve_import(fp, "#ui/panelChrome.js", str(tmp_path))
        assert out is not None
        assert out.endswith(str(Path("foliplus") / "js" / "ui" / "panelChrome.ts"))

    def test_external_module_returns_none(self, tmp_path):
        fp = str(tmp_path / "index.ts")
        assert mod._resolve_import(fp, "leaflet", str(tmp_path)) is None

    def test_nonexistent_returns_none(self, tmp_path):
        fp = str(tmp_path / "index.ts")
        assert mod._resolve_import(fp, "./nonexistent.js", str(tmp_path)) is None


class TestFileAnalysis:
    def test_iife_entry_detection(self, tmp_path):
        f = _make(tmp_path, "index.ts", "new FooControl({}).addTo(map);\n")
        fa = mod.parse_file(str(f), f.read_text(), str(tmp_path))
        assert fa.is_iife_entry

    def test_non_iife_entry(self, tmp_path):
        f = _make(tmp_path, "index.ts", "export { x } from './a.js';\n")
        fa = mod.parse_file(str(f), f.read_text(), str(tmp_path))
        assert not fa.is_iife_entry

    def test_barrel_scope_index(self, tmp_path):
        f = _make(tmp_path, "js/index.ts", "export { x } from './a.js';\n")
        fa = mod.parse_file(str(f), f.read_text(), str(tmp_path))
        assert fa.is_barrel_scope

    def test_barrel_scope_type(self, tmp_path):
        f = _make(tmp_path, "js/type.ts", "export type { X } from './a.js';\n")
        fa = mod.parse_file(str(f), f.read_text(), str(tmp_path))
        assert fa.is_barrel_scope

    def test_not_barrel_scope(self, tmp_path):
        f = _make(tmp_path, "util.ts", "const x = 1;\n")
        fa = mod.parse_file(str(f), f.read_text(), str(tmp_path))
        assert not fa.is_barrel_scope

    def test_config_schema_exempt(self, tmp_path):
        f = _make(
            tmp_path,
            "foliplus/js/config-schema.ts",
            "export type { X } from './a.js';\n",
        )
        fa = mod.parse_file(str(f), f.read_text(), str(tmp_path))
        assert fa.is_exempt

    def test_pure_barrel_detection(self, tmp_path):
        f = _make(
            tmp_path,
            "index.ts",
            "export { x } from './a.js';\nexport { y } from './b.js';\n",
        )
        fa = mod.parse_file(str(f), f.read_text(), str(tmp_path))
        assert fa.is_pure_barrel

    def test_non_pure_barrel_with_code(self, tmp_path):
        f = _make(
            tmp_path,
            "index.ts",
            "class Foo {\n  bar: string = 'x';\n}\nexport { Foo };\n",
        )
        fa = mod.parse_file(str(f), f.read_text(), str(tmp_path))
        assert not fa.is_pure_barrel


class TestParseFile:
    def test_named_imports(self, tmp_path):
        _make(tmp_path, "a.ts", "export const a = 1;\n")
        _make(tmp_path, "b.ts", "export const b = 2;\n")
        f = _make(
            tmp_path,
            "index.ts",
            "import { a } from './a.js';\nimport { b } from './b.js';\n",
        )
        fa = mod.parse_file(str(f), f.read_text(), str(tmp_path))
        assert "a" in fa.named_imports
        assert "b" in fa.named_imports

    def test_named_imports_with_alias(self, tmp_path):
        _make(tmp_path, "a.ts", "export const a = 1;\n")
        f = _make(tmp_path, "index.ts", "import { a as b } from './a.js';\n")
        fa = mod.parse_file(str(f), f.read_text(), str(tmp_path))
        assert "b" in fa.named_imports
        assert fa.named_imports["b"][1] == "a"

    def test_type_imports(self, tmp_path):
        _make(tmp_path, "a.ts", "export type X = number;\n")
        f = _make(tmp_path, "index.ts", "import type { X } from './a.js';\n")
        fa = mod.parse_file(str(f), f.read_text(), str(tmp_path))
        assert "X" in fa.named_imports

    def test_star_imports(self, tmp_path):
        _make(tmp_path, "const.ts", "export const C = 1;\n")
        f = _make(tmp_path, "index.ts", "import * as CONST from './const.js';\n")
        fa = mod.parse_file(str(f), f.read_text(), str(tmp_path))
        assert len(fa.star_imports) == 1

    def test_named_re_exports(self, tmp_path):
        _make(tmp_path, "a.ts", "export const a = 1;\nexport const b = 2;\n")
        f = _make(tmp_path, "index.ts", "export { a, b } from './a.js';\n")
        fa = mod.parse_file(str(f), f.read_text(), str(tmp_path))
        assert "a" in fa.named_re_exports
        assert "b" in fa.named_re_exports
        assert "a" in fa.exports
        assert "b" in fa.exports

    def test_named_exports_no_from(self, tmp_path):
        f = _make(tmp_path, "util.ts", "const x = 1;\nexport { x };\n")
        fa = mod.parse_file(str(f), f.read_text(), str(tmp_path))
        assert "x" in fa.exports
        assert fa.exports_by_line["x"][1] == "define"

    def test_inline_exports(self, tmp_path):
        f = _make(
            tmp_path,
            "util.ts",
            "export const x = 1;\n"
            "export function foo() {}\n"
            "export class Bar {}\n"
            "export interface Baz {}\n"
            "export type Qux = number;\n"
            "export enum Foo { A, B }\n",
        )
        fa = mod.parse_file(str(f), f.read_text(), str(tmp_path))
        for sym in ["x", "foo", "Bar", "Baz", "Qux", "Foo"]:
            assert sym in fa.exports

    def test_exports_by_line(self, tmp_path):
        _make(tmp_path, "a.ts", "export const a = 1;\n")
        _make(tmp_path, "b.ts", "export const b = 2;\n")
        f = _make(
            tmp_path,
            "index.ts",
            "// comment\nexport { a } from './a.js';\nexport { b } from './b.js';\n",
        )
        fa = mod.parse_file(str(f), f.read_text(), str(tmp_path))
        assert fa.exports_by_line["a"][0] == 2
        assert fa.exports_by_line["b"][0] == 3


class TestImportExportRegexBoundaries:
    """The import/export spellings a regex scanner can miss or over-read.

    Each case pins the dependency edge, not a symbol list: a type-only or
    namespace form must still register the source module (otherwise a live
    barrel export is judged dead), and an import-looking string is data, not
    a dependency (otherwise a dead export is judged live).
    """

    def test_import_type_default(self, tmp_path):
        _make(tmp_path, "a.ts", "export default interface A { x: number }\n")
        f = _make(tmp_path, "index.ts", "import type A from './a.js';\n")
        fa = mod.parse_file(str(f), f.read_text(), str(tmp_path))
        assert "A" in fa.named_imports

    def test_import_type_star(self, tmp_path):
        _make(tmp_path, "a.ts", "export type A = number;\n")
        f = _make(tmp_path, "index.ts", "import type * as A from './a.js';\n")
        fa = mod.parse_file(str(f), f.read_text(), str(tmp_path))
        assert len(fa.star_imports) == 1

    def test_export_star_as_namespace(self, tmp_path):
        _make(tmp_path, "a.ts", "export const a = 1;\n")
        f = _make(tmp_path, "index.ts", "export * as ns from './a.js';\n")
        fa = mod.parse_file(str(f), f.read_text(), str(tmp_path))
        assert len(fa.star_re_exports) == 1

    def test_export_type_star(self, tmp_path):
        _make(tmp_path, "a.ts", "export type A = number;\n")
        f = _make(tmp_path, "index.ts", "export type * from './a.js';\n")
        fa = mod.parse_file(str(f), f.read_text(), str(tmp_path))
        assert len(fa.star_re_exports) == 1

    def test_import_looking_string_is_not_a_dependency(self, tmp_path):
        _make(tmp_path, "a.ts", "export const a = 1;\n")
        f = _make(
            tmp_path,
            "index.ts",
            "const snippet = \"import { a } from './a.js'\";\n",
        )
        fa = mod.parse_file(str(f), f.read_text(), str(tmp_path))
        assert "a" not in fa.named_imports


class TestBuildGraph:
    def test_import_edge(self, tmp_path):
        a = _make(tmp_path, "a.ts", "export const x = 1;\n")
        b = _make(tmp_path, "b.ts", "import { x } from './a.js';\n")
        analyses = {
            str(a): mod.parse_file(str(a), a.read_text(), str(tmp_path)),
            str(b): mod.parse_file(str(b), b.read_text(), str(tmp_path)),
        }
        graph = mod.build_graph(analyses, str(tmp_path))
        assert (str(a), "x") in graph
        assert (str(b), "x") in graph[(str(a), "x")]

    def test_reexport_edge(self, tmp_path):
        a = _make(tmp_path, "a.ts", "export const x = 1;\n")
        b = _make(tmp_path, "index.ts", "export { x } from './a.js';\n")
        analyses = {
            str(a): mod.parse_file(str(a), a.read_text(), str(tmp_path)),
            str(b): mod.parse_file(str(b), b.read_text(), str(tmp_path)),
        }
        graph = mod.build_graph(analyses, str(tmp_path))
        assert (str(a), "x") in graph
        assert (str(b), "x") in graph[(str(a), "x")]

    def test_star_reexport_expansion(self, tmp_path):
        a = _make(tmp_path, "a.ts", "export const x = 1;\nexport const y = 2;\n")
        b = _make(tmp_path, "index.ts", "export * from './a.js';\n")
        analyses = {
            str(a): mod.parse_file(str(a), a.read_text(), str(tmp_path)),
            str(b): mod.parse_file(str(b), b.read_text(), str(tmp_path)),
        }
        graph = mod.build_graph(analyses, str(tmp_path))
        assert (str(a), "x") in graph
        assert (str(b), "x") in graph[(str(a), "x")]
        assert (str(a), "y") in graph
        assert (str(b), "y") in graph[(str(a), "y")]


class TestComputeSinks:
    def test_iife_entry_is_sink(self, tmp_path):
        f = _make(tmp_path, "index.ts", "new FooControl({}).addTo(map);\n")
        analyses = {str(f): mod.parse_file(str(f), f.read_text(), str(tmp_path))}
        graph = mod.build_graph(analyses, str(tmp_path))
        sinks = mod.compute_sinks(analyses, graph, set())
        for sym in analyses[str(f)].exports:
            assert (str(f), sym) in sinks

    def test_real_code_import_is_sink(self, tmp_path):
        a = _make(tmp_path, "a.ts", "export const x = 1;\n")
        b = _make(tmp_path, "b.ts", "import { x } from './a.js';\nconst y = x;\n")
        analyses = {
            str(a): mod.parse_file(str(a), a.read_text(), str(tmp_path)),
            str(b): mod.parse_file(str(b), b.read_text(), str(tmp_path)),
        }
        graph = mod.build_graph(analyses, str(tmp_path))
        sinks = mod.compute_sinks(analyses, graph, set())
        assert (str(b), "x") in sinks

    def test_pure_barrel_import_is_not_sink(self, tmp_path):
        a = _make(tmp_path, "a.ts", "export const x = 1;\n")
        b = _make(tmp_path, "index.ts", "import { x } from './a.js';\nexport { x };\n")
        analyses = {
            str(a): mod.parse_file(str(a), a.read_text(), str(tmp_path)),
            str(b): mod.parse_file(str(b), b.read_text(), str(tmp_path)),
        }
        graph = mod.build_graph(analyses, str(tmp_path))
        sinks = mod.compute_sinks(analyses, graph, set())
        assert (str(b), "x") not in sinks

    def test_python_reference_is_sink(self, tmp_path):
        f = _make(tmp_path, "index.ts", "export const mySymbol = 1;\n")
        analyses = {str(f): mod.parse_file(str(f), f.read_text(), str(tmp_path))}
        graph = mod.build_graph(analyses, str(tmp_path))
        sinks = mod.compute_sinks(analyses, graph, {"mySymbol"})
        assert (str(f), "mySymbol") in sinks


class TestFindDeadExports:
    def test_dead_export_is_found(self, tmp_path):
        a = _make(tmp_path, "a.ts", "export const x = 1;\n")
        b = _make(tmp_path, "index.ts", "export { x } from './a.js';\n")
        analyses = {
            str(a): mod.parse_file(str(a), a.read_text(), str(tmp_path)),
            str(b): mod.parse_file(str(b), b.read_text(), str(tmp_path)),
        }
        graph = mod.build_graph(analyses, str(tmp_path))
        sinks = mod.compute_sinks(analyses, graph, set())
        barrel_files = {fp: fa for fp, fa in analyses.items() if fa.is_barrel_scope}
        dead = mod.find_dead_exports(barrel_files, graph, sinks)
        assert len(dead) == 1
        assert dead[0][0] == str(b)
        assert dead[0][2] == "x"

    def test_live_export_is_not_found(self, tmp_path):
        a = _make(tmp_path, "a.ts", "export const x = 1;\n")
        b = _make(tmp_path, "index.ts", "export { x } from './a.js';\n")
        c = _make(tmp_path, "c.ts", "import { x } from './index.js';\nconst y = x;\n")
        analyses = {
            str(a): mod.parse_file(str(a), a.read_text(), str(tmp_path)),
            str(b): mod.parse_file(str(b), b.read_text(), str(tmp_path)),
            str(c): mod.parse_file(str(c), c.read_text(), str(tmp_path)),
        }
        graph = mod.build_graph(analyses, str(tmp_path))
        sinks = mod.compute_sinks(analyses, graph, set())
        barrel_files = {fp: fa for fp, fa in analyses.items() if fa.is_barrel_scope}
        dead = mod.find_dead_exports(barrel_files, graph, sinks)
        assert len(dead) == 0

    def test_barrel_chain_reachability(self, tmp_path):
        a = _make(tmp_path, "a.ts", "export const x = 1;\n")
        b = _make(tmp_path, "index.ts", "export { x } from './a.js';\n")
        c = _make(tmp_path, "sub/index.ts", "export * from '../index.js';\n")
        d = _make(
            tmp_path, "sub/d.ts", "import { x } from './index.js';\nconst y = x;\n"
        )
        analyses = {
            str(a): mod.parse_file(str(a), a.read_text(), str(tmp_path)),
            str(b): mod.parse_file(str(b), b.read_text(), str(tmp_path)),
            str(c): mod.parse_file(str(c), c.read_text(), str(tmp_path)),
            str(d): mod.parse_file(str(d), d.read_text(), str(tmp_path)),
        }
        graph = mod.build_graph(analyses, str(tmp_path))
        sinks = mod.compute_sinks(analyses, graph, set())
        barrel_files = {fp: fa for fp, fa in analyses.items() if fa.is_barrel_scope}
        dead = mod.find_dead_exports(barrel_files, graph, sinks)
        assert len(dead) == 0

    def test_forwarding_edge_exists(self, tmp_path):
        """Re-export must create a forwarding edge (barrel -> source) for BFS."""
        a = _make(tmp_path, "a.ts", "export const x = 1;\n")
        b = _make(tmp_path, "index.ts", "export { x } from './a.js';\n")
        analyses = {
            str(a): mod.parse_file(str(a), a.read_text(), str(tmp_path)),
            str(b): mod.parse_file(str(b), b.read_text(), str(tmp_path)),
        }
        graph = mod.build_graph(analyses, str(tmp_path))
        # Forwarding edge: barrel -> source (for BFS to reach consumers)
        assert (str(b), "x") in graph
        assert (str(a), "x") in graph[(str(b), "x")]
        # Backward edge: source -> barrel (for barrel chains)
        assert (str(a), "x") in graph
        assert (str(b), "x") in graph[(str(a), "x")]

    def test_star_forwarding_edge_exists(self, tmp_path):
        """Star re-export must also create forwarding edges."""
        a = _make(tmp_path, "a.ts", "export const x = 1;\nexport const y = 2;\n")
        b = _make(tmp_path, "index.ts", "export * from './a.js';\n")
        analyses = {
            str(a): mod.parse_file(str(a), a.read_text(), str(tmp_path)),
            str(b): mod.parse_file(str(b), b.read_text(), str(tmp_path)),
        }
        graph = mod.build_graph(analyses, str(tmp_path))
        assert (str(b), "x") in graph
        assert (str(a), "x") in graph[(str(b), "x")]
        assert (str(b), "y") in graph
        assert (str(a), "y") in graph[(str(b), "y")]


class TestReverseValidation:
    """Reverse validation: real dead exports must be reported."""

    def test_defined_but_never_imported_is_reported(self, tmp_path):
        """Symbol defined in source, re-exported from barrel, but nobody
        imports it from the barrel — must be reported as dead."""
        a = _make(tmp_path, "a.ts", "export const deadSym = 1;\n")
        b = _make(tmp_path, "index.ts", "export { deadSym } from './a.js';\n")
        analyses = {
            str(a): mod.parse_file(str(a), a.read_text(), str(tmp_path)),
            str(b): mod.parse_file(str(b), b.read_text(), str(tmp_path)),
        }
        graph = mod.build_graph(analyses, str(tmp_path))
        sinks = mod.compute_sinks(analyses, graph, set())
        barrel_files = {fp: fa for fp, fa in analyses.items() if fa.is_barrel_scope}
        dead = mod.find_dead_exports(barrel_files, graph, sinks)
        assert len(dead) == 1
        assert dead[0][0] == str(b)
        assert dead[0][2] == "deadSym"

    def test_aliased_re_export_does_not_inherit_source_liveness(self, tmp_path):
        """export { live as alias }: the alias needs its own consumer.

        The source symbol's consumer must not keep the alias alive - otherwise
        a barrel alias is a permanent exemption the graph can never report
        (the real case: childrenOfTree)."""
        a = _make(tmp_path, "a.ts", "export const live = 1;\n")
        b = _make(tmp_path, "index.ts", "export { live as alias } from './a.js';\n")
        c = _make(
            tmp_path,
            "consumer.ts",
            "import { live } from './a.js';\nconsole.log(live);\n",
        )
        analyses = {
            str(f): mod.parse_file(str(f), f.read_text(), str(tmp_path))
            for f in (a, b, c)
        }
        graph = mod.build_graph(analyses, str(tmp_path))
        # No forwarding edge from the alias back to the source symbol.
        assert (str(a), "live") not in graph.get((str(b), "alias"), [])
        sinks = mod.compute_sinks(analyses, graph, set())
        barrel_files = {fp: fa for fp, fa in analyses.items() if fa.is_barrel_scope}
        dead = mod.find_dead_exports(barrel_files, graph, sinks)
        assert [d[2] for d in dead] == ["alias"]

    def test_two_hop_alias_does_not_inherit_source_liveness(self, tmp_path):
        """Two alias hops: a source consumer must not keep any alias alive.

        ``export { live as mid }`` in one barrel, ``export { mid as alias }`` in
        the next: the chain back to the source is cut at every hop, so a
        consumer of the SOURCE leaves both aliases dead. Pins that the rule is
        not transitive.
        """
        a = _make(tmp_path, "a.ts", "export const live = 1;\n")
        b1 = _make(tmp_path, "b1/index.ts", "export { live as mid } from '../a.js';\n")
        b2 = _make(
            tmp_path, "b2/index.ts", "export { mid as alias } from '../b1/index.js';\n"
        )
        c = _make(
            tmp_path,
            "consumer.ts",
            "import { live } from './a.js';\nconsole.log(live);\n",
        )
        analyses = {
            str(f): mod.parse_file(str(f), f.read_text(), str(tmp_path))
            for f in (a, b1, b2, c)
        }
        graph = mod.build_graph(analyses, str(tmp_path))
        # Neither hop forwards back to its source symbol.
        assert (str(a), "live") not in graph.get((str(b1), "mid"), [])
        assert (str(b1), "mid") not in graph.get((str(b2), "alias"), [])
        sinks = mod.compute_sinks(analyses, graph, set())
        barrel_files = {fp: fa for fp, fa in analyses.items() if fa.is_barrel_scope}
        dead = mod.find_dead_exports(barrel_files, graph, sinks)
        assert {d[2] for d in dead} == {"mid", "alias"}

    def test_regular_module_dead_export_is_reported(self, tmp_path):
        """(4a) A REGULAR (non-barrel, non-type) module export with no
        consumer anywhere must be reported — this is the new full-scan scope.
        Previously only barrel/type exports were checked, so a dead export in
        e.g. classify.ts would slip through."""
        a = _make(
            tmp_path,
            "foliplus/js/core/classify.ts",
            "export const deadSym = 1;\n",
        )
        analyses = {
            str(a): mod.parse_file(str(a), a.read_text(), str(tmp_path)),
        }
        graph = mod.build_graph(analyses, str(tmp_path))
        sinks = mod.compute_sinks(analyses, graph, set())
        prod = {
            fp: fa
            for fp, fa in analyses.items()
            if mod._relpath(fp, str(tmp_path)).startswith("foliplus/js/")
        }
        dead = mod.find_dead_exports(prod, graph, sinks)
        assert len(dead) == 1
        assert dead[0][0] == str(a)
        assert dead[0][2] == "deadSym"

    def test_regular_module_live_export_is_not_reported(self, tmp_path):
        """(4a companion) A regular-module export imported by a real code
        file must NOT be reported."""
        a = _make(
            tmp_path,
            "foliplus/js/core/classify.ts",
            "export const liveSym = 1;\n",
        )
        c = _make(
            tmp_path,
            "foliplus/js/core/valuePaint.ts",
            "import { liveSym } from './classify.js';\nconst z = liveSym;\n",
        )
        analyses = {
            str(a): mod.parse_file(str(a), a.read_text(), str(tmp_path)),
            str(c): mod.parse_file(str(c), c.read_text(), str(tmp_path)),
        }
        graph = mod.build_graph(analyses, str(tmp_path))
        sinks = mod.compute_sinks(analyses, graph, set())
        prod = {
            fp: fa
            for fp, fa in analyses.items()
            if mod._relpath(fp, str(tmp_path)).startswith("foliplus/js/")
        }
        dead = mod.find_dead_exports(prod, graph, sinks)
        assert len(dead) == 0

    def test_iife_entry_import_is_a_consumer(self, tmp_path):
        """(fix) An IIFE entry imports a regular-module export and uses it in
        its body — the export must NOT be reported. This guards the rule-4
        change that makes IIFE-entry imports sinks (an entry is a real
        consumer of what it imports, just like any real code file)."""
        a = _make(
            tmp_path,
            "foliplus/js/control/LocateControl/logic.ts",
            "export const removeMarker = 1;\n",
        )
        entry = _make(
            tmp_path,
            "foliplus/js/control/LocateControl/index.ts",
            "import { removeMarker } from './logic.js';\n"
            "new L.Control.extend({ removeMarker });\n",
        )
        analyses = {
            str(a): mod.parse_file(str(a), a.read_text(), str(tmp_path)),
            str(entry): mod.parse_file(str(entry), entry.read_text(), str(tmp_path)),
        }
        graph = mod.build_graph(analyses, str(tmp_path))
        sinks = mod.compute_sinks(analyses, graph, set())
        prod = {
            fp: fa
            for fp, fa in analyses.items()
            if mod._relpath(fp, str(tmp_path)).startswith("foliplus/js/")
        }
        dead = mod.find_dead_exports(prod, graph, sinks)
        assert len(dead) == 0

    def test_live_symbol_is_not_reported(self, tmp_path):
        """Symbol defined, re-exported from barrel, AND imported by a
        real code file — must NOT be reported."""
        a = _make(tmp_path, "a.ts", "export const liveSym = 1;\n")
        b = _make(tmp_path, "index.ts", "export { liveSym } from './a.js';\n")
        c = _make(
            tmp_path,
            "c.ts",
            "import { liveSym } from './index.js';\nconst z = liveSym;\n",
        )
        analyses = {
            str(a): mod.parse_file(str(a), a.read_text(), str(tmp_path)),
            str(b): mod.parse_file(str(b), b.read_text(), str(tmp_path)),
            str(c): mod.parse_file(str(c), c.read_text(), str(tmp_path)),
        }
        graph = mod.build_graph(analyses, str(tmp_path))
        sinks = mod.compute_sinks(analyses, graph, set())
        barrel_files = {fp: fa for fp, fa in analyses.items() if fa.is_barrel_scope}
        dead = mod.find_dead_exports(barrel_files, graph, sinks)
        assert len(dead) == 0

    def test_deep_barrel_chain_live_is_not_reported(self, tmp_path):
        """Symbol defined, re-exported through two barrels, AND imported
        by a real code file — must NOT be reported."""
        a = _make(tmp_path, "a.ts", "export const deepSym = 1;\n")
        b = _make(tmp_path, "index.ts", "export { deepSym } from './a.js';\n")
        c = _make(tmp_path, "sub/index.ts", "export * from '../index.js';\n")
        d = _make(
            tmp_path,
            "sub/d.ts",
            "import { deepSym } from './index.js';\nconst z = deepSym;\n",
        )
        analyses = {
            str(a): mod.parse_file(str(a), a.read_text(), str(tmp_path)),
            str(b): mod.parse_file(str(b), b.read_text(), str(tmp_path)),
            str(c): mod.parse_file(str(c), c.read_text(), str(tmp_path)),
            str(d): mod.parse_file(str(d), d.read_text(), str(tmp_path)),
        }
        graph = mod.build_graph(analyses, str(tmp_path))
        sinks = mod.compute_sinks(analyses, graph, set())
        barrel_files = {fp: fa for fp, fa in analyses.items() if fa.is_barrel_scope}
        dead = mod.find_dead_exports(barrel_files, graph, sinks)
        assert len(dead) == 0


class TestMain:
    def test_main_on_repo_root(self, capsys, monkeypatch):
        exit_code = _run(capsys, monkeypatch)
        captured = capsys.readouterr()
        assert exit_code in (0, 1)
        if exit_code == 1:
            # Either gate may be the one firing on the live tree: the export
            # graph or the marker contracts (which cover class members).
            assert "dead export '" in captured.out or "declaration '" in captured.out
            assert (
                "dead export(s)" in captured.err
                or "marker contract violation(s)" in captured.err
            )

    def test_main_reports_dead_on_tmp_repo(self, tmp_path, capsys, monkeypatch):
        """main() over a tiny repo with a dead export exits 1 and reports it."""
        _make(tmp_path, "foliplus/js/a.ts", "export const deadSym = 1;\n")
        _make(
            tmp_path,
            "foliplus/js/index.ts",
            "export { deadSym } from './a.js';\n",
        )
        # A corrupt .ts file must be skipped, not fatal (UnicodeDecodeError
        # path in the read loop).
        (tmp_path / "foliplus" / "js" / "bad.ts").write_bytes(b"\xff\xfe\x00bad")
        monkeypatch.setitem(mod["main"].__globals__, "REPO_ROOT", tmp_path)
        monkeypatch.setattr(sys, "argv", ["dead_barrel_export.py"])
        rc = mod.main()
        captured = capsys.readouterr()
        assert rc == 1
        assert "dead export 'deadSym'" in captured.out
        assert "dead export(s)" in captured.err
        assert "index.ts:" in captured.out

    def test_main_reports_regular_module_dead(self, tmp_path, capsys, monkeypatch):
        """main() over a tiny repo with a dead export in a REGULAR module
        (not a barrel/type file) exits 1 and reports it — the new full-scan
        scope through the whole pipeline."""
        _make(
            tmp_path,
            "foliplus/js/core/classify.ts",
            "export const deadRegular = 1;\n",
        )
        monkeypatch.setitem(mod["main"].__globals__, "REPO_ROOT", tmp_path)
        monkeypatch.setattr(sys, "argv", ["dead_barrel_export.py"])
        rc = mod.main()
        captured = capsys.readouterr()
        assert rc == 1
        assert "dead export 'deadRegular'" in captured.out
        assert "classify.ts:" in captured.out
        assert "dead export(s)" in captured.err

    def test_main_returns_zero_on_tmp_repo(self, tmp_path, monkeypatch):
        """main() over a small repo with a live export chain exits 0."""
        _make(tmp_path, "foliplus/js/a.ts", "export const liveSym = 1;\n")
        _make(
            tmp_path,
            "foliplus/js/index.ts",
            "export { liveSym } from './a.js';\n",
        )
        _make(
            tmp_path,
            "foliplus/js/c.ts",
            "import { liveSym } from './index.js';\nconst z = liveSym;\n",
        )
        monkeypatch.setitem(mod["main"].__globals__, "REPO_ROOT", tmp_path)
        monkeypatch.setattr(sys, "argv", ["dead_barrel_export.py"])
        rc = mod.main()
        assert rc == 0


class TestCoverageGaps:
    """Targeted tests for defensive/resilience branches."""

    def test_default_import_handled(self, tmp_path):
        _make(tmp_path, "a.ts", "export default 1;\n")
        f = _make(tmp_path, "index.ts", "import X from './a.js';\n")
        fa = mod.parse_file(str(f), f.read_text(), str(tmp_path))
        assert "X" in fa.named_imports
        assert fa.named_imports["X"][1] == "default"

    def test_find_ts_files_missing_dir(self, tmp_path):
        assert mod.find_ts_files(str(tmp_path)) == set()

    def test_find_python_files_missing_dir(self, tmp_path):
        assert mod.find_python_files(str(tmp_path)) == set()

    def test_collect_python_references_missing_file(self, tmp_path):
        """A path that cannot be opened is skipped, not fatal."""
        assert mod.collect_python_references({str(tmp_path / "nope.py")}) == set()

    def test_duplicate_reexport_symbol(self, tmp_path):
        """Re-exporting the same symbol twice keeps the first line number."""
        _make(tmp_path, "a.ts", "export const x = 1;\n")
        f = _make(
            tmp_path,
            "index.ts",
            "export { x } from './a.js';\nexport { x } from './a.js';\n",
        )
        fa = mod.parse_file(str(f), f.read_text(), str(tmp_path))
        assert len(fa.exports_by_line) == 1

    def test_star_to_unanalysed_source(self, tmp_path):
        """Star re-exports/imports whose source is not in the analyses dict
        are skipped in graph/sink construction."""
        provider = _make(tmp_path, "sub/provider.ts", "export const p = 1;\n")
        idx = _make(
            tmp_path,
            "index.ts",
            "export * from './sub/provider.js';\n",
        )
        consumer = _make(
            tmp_path,
            "consumer.ts",
            "import * as NS from './sub/provider.js';\nconst z = NS.p;\n",
        )
        # provider.ts exists on disk but is deliberately excluded from the
        # analyses dict — its star edges must be skipped, not crash.
        analyses = {
            str(idx): mod.parse_file(str(idx), idx.read_text(), str(tmp_path)),
            str(consumer): mod.parse_file(
                str(consumer), consumer.read_text(), str(tmp_path)
            ),
        }
        graph = mod.build_graph(analyses, str(tmp_path))
        sinks = mod.compute_sinks(analyses, graph, set())
        # The barrel has no exports of its own (star target is unanalysed).
        barrel_files = {fp: fa for fp, fa in analyses.items() if fa.is_barrel_scope}
        dead = mod.find_dead_exports(barrel_files, graph, sinks)
        assert len(dead) == 0
        assert str(provider) not in str(graph)

    def test_bfs_cycle_hits_visited(self, tmp_path):
        """A diamond star-re-export (two paths into one target) enqueues the
        target twice — BFS must skip the already-visited node instead of
        re-walking, then report the dead export."""
        n = _make(tmp_path, "n.ts", "export const z = 1;\n")
        x = _make(tmp_path, "x.ts", "export * from './n.js';\n")
        y = _make(tmp_path, "y.ts", "export * from './n.js';\n")
        b = _make(
            tmp_path,
            "index.ts",
            "export * from './x.js';\nexport * from './y.js';\n",
        )
        analyses = {
            str(f): mod.parse_file(str(f), f.read_text(), str(tmp_path))
            for f in (n, x, y, b)
        }
        graph = mod.build_graph(analyses, str(tmp_path))
        sinks = mod.compute_sinks(analyses, graph, set())
        barrel_files = {fp: fa for fp, fa in analyses.items() if fa.is_barrel_scope}
        dead = mod.find_dead_exports(barrel_files, graph, sinks)
        assert len(dead) == 1
        assert dead[0][0] == str(b)
        assert dead[0][2] == "z"


class TestPathlibHelpers:
    """Direct unit tests for the pathlib helper functions."""

    @pytest.mark.parametrize(
        "spec,expected",
        [
            ("./x.js", "x.js"),
            ("../y.js", "../y.js"),
            ("./a/../b/c.js", "b/c.js"),
            ("x/../../d.ts", "../d.ts"),
            ("a/./b", "a/b"),
            (".", "."),
            ("", "."),
        ],
    )
    def test_normpath_lexical(self, spec, expected):
        """_normpath collapses . and resolves inner ..; leading .. preserved."""
        result = mod._normpath(spec)
        assert result.as_posix() == expected

    def test_normpath_absolute_climbs_clamp_to_anchor(self):
        """_normpath clamps absolute-path '..' at the root/drive anchor.

        A leading '..' must not pop the anchor (os.path.normpath keeps it):
        ``/a/../..`` -> ``/`` and ``C:/a/../../b`` -> ``C:/b``. Drive forms
        only exist under Windows drive semantics; skip them elsewhere.
        """
        import os

        specs = ["/..", "/a/../..", "/a/../../b", "/a/../../.."]
        if Path("C:/").anchor:  # Windows drive semantics
            specs += ["C:/a/../..", "C:/a/../../b", "C:/a/../b", "C:/a/../../.."]
        for spec in specs:
            mine = mod._normpath(spec).as_posix()
            expected = os.path.normpath(spec).replace(os.sep, "/")
            assert mine == expected, f"{spec!r}: {mine!r} != {expected!r}"

    def test_normpath_unc_pins_observed_behavior(self):
        """'//a/../b' collapses to '//b' on both platforms.

        On Windows '//a/..' is a UNC server root: Path.parts keeps the whole
        '\\\\a\\..\\' as one anchor part, so no '..' segment is seen and the
        path is returned unchanged ('//a/../b'), matching os.path.normpath.
        On POSIX the leading '//' is a prefix but '..' is a real segment; the
        anchor clamp then pops 'a' (leaving '//'), so the '..' is clamped and
        the path collapses to '//b'. Verified equal to posixpath.normpath,
        which also gives '//b'. The unified assertion holds on both platforms.
        """
        import os

        mine = mod._normpath("//a/../b").as_posix()
        expected = os.path.normpath("//a/../b").replace(os.sep, "/")
        assert mine == expected

    def test_normpath_matches_os_path(self, tmp_path):
        """_normpath agrees with os.path.normpath on realistic repo paths."""
        import os

        base = tmp_path / "foliplus" / "js" / "common"
        for spec in ["./log.js", "../core/x.js", "x/../y/z.js", "./a/../../b.ts"]:
            mine = mod._normpath(str(base / spec)).as_posix()
            expected = os.path.normpath(os.path.join(str(base), spec)).replace(
                os.sep, "/"
            )
            assert mine == expected

    def test_relpath_subpath(self, tmp_path):
        """_relpath yields forward-slash relative path for a descendant."""
        base = tmp_path / "repo"
        target = base / "a" / "b" / "c.ts"
        result = mod._relpath(str(target), str(base))
        assert result == "a/b/c.ts"

    def test_relpath_matches_os_relpath(self, tmp_path):
        """_relpath agrees with os.path.relpath(...).replace(os.sep, '/')."""
        import os

        base = tmp_path / "repo"
        target = base / "foliplus" / "js" / "control" / "x.ts"
        mine = mod._relpath(str(target), str(base))
        expected = os.path.relpath(str(target), str(base)).replace(os.sep, "/")
        assert mine == expected

    def test_relpath_raises_on_unrelated(self, tmp_path):
        """_relpath raises ValueError when path is not under base (no fallback)."""
        base = tmp_path / "repo"
        other = tmp_path / "elsewhere" / "x.ts"
        with pytest.raises(ValueError):
            mod._relpath(str(other), str(base))

    def test_alias_foliplus(self, tmp_path):
        _make(tmp_path, "foliplus/js/foo.ts")
        fp = str(tmp_path / "a" / "index.ts")
        out = mod._resolve_import(fp, "#foliplus/foo.js", str(tmp_path))
        assert out is not None

    def test_alias_script(self, tmp_path):
        _make(tmp_path, "script/check/x.ts")
        fp = str(tmp_path / "a" / "index.ts")
        out = mod._resolve_import(fp, "#script/check/x.js", str(tmp_path))
        assert out is not None

    def test_find_ts_files_collects_only_ts(self, tmp_path):
        """find_ts_files collects .ts recursively, ignores .js and hidden dirs."""
        _make(tmp_path, "foliplus/js/a/one.ts")
        _make(tmp_path, "foliplus/js/a/two.js")
        _make(tmp_path, "foliplus/js/.hidden/three.ts")
        _make(tmp_path, "test/js/b/four.ts")
        found = mod.find_ts_files(str(tmp_path))
        names = {Path(p).as_posix() for p in found}
        assert any(p.endswith("foliplus/js/a/one.ts") for p in names)
        assert any(p.endswith("test/js/b/four.ts") for p in names)
        assert not any(p.endswith("two.js") for p in names)
        # os.walk (old) descended into .hidden too; rglob keeps that behavior.
        assert any(p.endswith(".hidden/three.ts") for p in names)

    def test_find_python_files_collects_only_py(self, tmp_path):
        """find_python_files collects .py directly under foliplus/, ignores others."""
        _make(tmp_path, "foliplus/one.py")
        _make(tmp_path, "foliplus/two.txt")
        _make(tmp_path, "foliplus/three.py")
        found = mod.find_python_files(str(tmp_path))
        names = {Path(p).name for p in found}
        assert names == {"one.py", "three.py"}


class TestControlEntryDiscovery:
    r"""C3: IIFE entry detection must be path-based, not content-regex only.

    The old content-only regex (``new\s+\w+Control\s*\(``) silently stopped
    matching when a control was renamed or when a 9th control used a
    different naming shape. The fix enumerates ``foliplus/js/control/`` from
    disk so the exemption set is discovered, not maintained by hand.
    """

    def test_control_entry_paths_discovers_all_8(self):
        """The set contains all 8 shipped control entry paths."""
        entries = mod._control_entry_paths()
        expected_controls = {
            "ExportControl",
            "FullscreenControl",
            "HeatmapControl",
            "LayerControl",
            "LocateControl",
            "MeasureControl",
            "ScaleControl",
            "SearchControl",
        }
        for name in expected_controls:
            expected = f"foliplus/js/control/{name}/index.ts"
            assert expected in entries, (
                f"{expected} missing from _control_entry_paths(); got {sorted(entries)}"
            )

    def test_control_entry_paths_missing_dir(self, tmp_path, monkeypatch):
        """A missing control/ directory returns an empty set, not a crash."""
        empty_root = tmp_path / "emptyrepo"
        empty_root.mkdir()
        monkeypatch.setitem(
            mod._control_entry_paths.__globals__, "REPO_ROOT", empty_root
        )
        assert mod._control_entry_paths() == set()

    def test_renamed_control_is_detected(self, tmp_path, monkeypatch):
        """A renamed control's new index.ts is still discovered as an entry."""
        control_dir = tmp_path / "foliplus" / "js" / "control"
        (control_dir / "RenamedControl").mkdir(parents=True)
        (control_dir / "RenamedControl" / "index.ts").write_text("")
        monkeypatch.setitem(mod._control_entry_paths.__globals__, "REPO_ROOT", tmp_path)
        entries = mod._control_entry_paths()
        assert "foliplus/js/control/RenamedControl/index.ts" in entries

    def test_path_based_detection_beats_content_regex_for_renamed(
        self, tmp_path, monkeypatch
    ):
        """A file at a discovered entry path is iife_entry even if its content
        does not match the old regex (e.g. the rename also changed the class name)."""
        fake = tmp_path / "foliplus/js/control/RenamedControl/index.ts"
        fake.parent.mkdir(parents=True)
        fake.write_text("export { init } from './a.js';\n")
        # Both globals must point at tmp_path: the entry set for path match,
        # and repo_root for _relpath inside parse_file.
        monkeypatch.setitem(mod._control_entry_paths.__globals__, "REPO_ROOT", tmp_path)
        monkeypatch.setitem(mod.parse_file.__globals__, "REPO_ROOT", tmp_path)
        fa = mod.parse_file(str(fake), fake.read_text(), str(tmp_path))
        # Path is in the discovered set, so is_iife_entry is True even
        # though the content regex would not match.
        assert fa.is_iife_entry, "path-based detection failed for renamed control"


class TestMarkerContracts:
    """Marker-driven checks: @internal needs a consumer, @public needs registration.

    A reference from a test file counts: the guard checks repo-wide zero
    references, so test-only seams stay legal. The declaration file itself is
    excluded — a method calling itself is not a consumer.
    """

    @staticmethod
    def _surface(tmp_path: Path, names: tuple[str, ...] = ("getStyle",)) -> None:
        members = "\n".join(f"  {name}?: (id: string) => unknown;" for name in names)
        _make(
            tmp_path,
            "foliplus/js/core/layer/type.ts",
            f"interface LayerAPI {{\n{members}\n}}\n",
        )

    @staticmethod
    def _run_repo(tmp_path, monkeypatch, capsys):
        monkeypatch.setitem(mod["main"].__globals__, "REPO_ROOT", tmp_path)
        monkeypatch.setattr(sys, "argv", ["dead_barrel_export.py"])
        rc = mod.main()
        return rc, capsys.readouterr()

    def test_internal_without_reference_outside_declaration_is_red(
        self, tmp_path, monkeypatch, capsys
    ):
        self._surface(tmp_path)
        _make(
            tmp_path,
            "foliplus/js/host.ts",
            "class Host {\n  /** @internal no consumer anywhere */\n"
            "  orphan(): void {}\n}\n",
        )
        rc, out = self._run_repo(tmp_path, monkeypatch, capsys)
        assert rc == 1
        assert "internal declaration 'orphan'" in out.out
        assert "no consumer" in out.out

    def test_internal_referenced_from_test_is_green(
        self, tmp_path, monkeypatch, capsys
    ):
        self._surface(tmp_path)
        _make(
            tmp_path,
            "foliplus/js/host.ts",
            "class Host {\n  /** @internal test-only seam */\n  seed(): void {}\n}\n",
        )
        _make(
            tmp_path,
            "test/js/host.test.ts",
            "const h = new Host();\nh.seed();\n",
        )
        rc, out = self._run_repo(tmp_path, monkeypatch, capsys)
        assert rc == 0, out.out + out.err

    def test_internal_reference_in_declaration_file_does_not_count(
        self, tmp_path, monkeypatch, capsys
    ):
        self._surface(tmp_path)
        _make(
            tmp_path,
            "foliplus/js/host.ts",
            "class Host {\n  /** @internal self-call only */\n"
            "  selfCall(): void { this.selfCall(); }\n}\n",
        )
        rc, out = self._run_repo(tmp_path, monkeypatch, capsys)
        assert rc == 1
        assert "internal declaration 'selfCall'" in out.out

    def test_internal_reference_in_comment_does_not_count(
        self, tmp_path, monkeypatch, capsys
    ):
        self._surface(tmp_path)
        _make(
            tmp_path,
            "foliplus/js/host.ts",
            "class Host {\n  /** @internal documented only */\n  noted(): void {}\n}\n",
        )
        _make(tmp_path, "foliplus/js/other.ts", "// Host.noted() is mentioned here\n")
        rc, out = self._run_repo(tmp_path, monkeypatch, capsys)
        assert rc == 1
        assert "internal declaration 'noted'" in out.out

    def test_public_unregistered_is_red(self, tmp_path, monkeypatch, capsys):
        self._surface(tmp_path)
        _make(
            tmp_path,
            "foliplus/js/host.ts",
            "/** @public host contract */\nfunction hostBridge(): void {}\n",
        )
        rc, out = self._run_repo(tmp_path, monkeypatch, capsys)
        assert rc == 1
        assert "public declaration 'hostBridge'" in out.out
        assert "not registered" in out.out

    def test_public_registered_without_reference_is_green(
        self, tmp_path, monkeypatch, capsys
    ):
        self._surface(tmp_path)
        _make(
            tmp_path,
            "foliplus/js/host.ts",
            "/** @public host contract, no in-repo consumer */\n"
            "function getStyle(): void {}\n",
        )
        rc, out = self._run_repo(tmp_path, monkeypatch, capsys)
        assert rc == 0, out.out + out.err

    def test_public_registered_as_method_is_green(self, tmp_path, monkeypatch, capsys):
        self._surface(tmp_path, ("hostBridge",))
        _make(
            tmp_path,
            "foliplus/js/host.ts",
            "class Host {\n  /** @public host contract */\n"
            "  hostBridge(id: string): void {}\n}\n",
        )
        rc, out = self._run_repo(tmp_path, monkeypatch, capsys)
        assert rc == 0, out.out + out.err

    def test_unmarked_declaration_is_not_checked(self, tmp_path, monkeypatch, capsys):
        self._surface(tmp_path)
        _make(
            tmp_path,
            "foliplus/js/host.ts",
            "/** Ordinary documentation */\nfunction lonely(): void {}\n",
        )
        rc, out = self._run_repo(tmp_path, monkeypatch, capsys)
        assert rc == 0, out.out + out.err

    def test_line_comment_marker_is_not_a_contract(self, tmp_path, monkeypatch, capsys):
        self._surface(tmp_path)
        _make(
            tmp_path,
            "foliplus/js/host.ts",
            "// @internal not a JSDoc contract\nfunction lonely(): void {}\n",
        )
        rc, out = self._run_repo(tmp_path, monkeypatch, capsys)
        assert rc == 0, out.out + out.err

    def test_internal_type_alias_is_checked(self, tmp_path, monkeypatch, capsys):
        self._surface(tmp_path)
        _make(
            tmp_path,
            "foliplus/js/host.ts",
            "/** @internal dead type */\ntype UnusedAlias = number;\n",
        )
        rc, out = self._run_repo(tmp_path, monkeypatch, capsys)
        assert rc == 1
        assert "internal declaration 'UnusedAlias'" in out.out

    def test_bare_named_reexport_is_not_a_consumer(self, tmp_path, monkeypatch, capsys):
        """A pass-through re-export is not a use; the guard's own export graph
        already says so, and the marker contract must agree."""
        self._surface(tmp_path)
        _make(
            tmp_path,
            "foliplus/js/host.ts",
            "/** @internal forwarded but unused */\nexport const orphan = 1;\n",
        )
        _make(
            tmp_path,
            "foliplus/js/barrel.ts",
            "export { orphan } from './host.js';\n",
        )
        rc, out = self._run_repo(tmp_path, monkeypatch, capsys)
        assert rc == 1
        assert "internal declaration 'orphan'" in out.out

    def test_bare_star_reexport_is_not_a_consumer(self, tmp_path, monkeypatch, capsys):
        self._surface(tmp_path)
        _make(
            tmp_path,
            "foliplus/js/host.ts",
            "/** @internal forwarded but unused */\nexport const orphan = 1;\n",
        )
        _make(tmp_path, "foliplus/js/barrel.ts", "export * from './host.js';\n")
        rc, out = self._run_repo(tmp_path, monkeypatch, capsys)
        assert rc == 1
        assert "internal declaration 'orphan'" in out.out

    def test_reexport_plus_real_import_is_a_consumer(
        self, tmp_path, monkeypatch, capsys
    ):
        """Forwarding still does not count, but an importing caller does."""
        self._surface(tmp_path)
        _make(
            tmp_path,
            "foliplus/js/host.ts",
            "/** @internal forwarded and used */\nexport const orphan = 1;\n",
        )
        _make(
            tmp_path,
            "foliplus/js/barrel.ts",
            "export { orphan } from './host.js';\n",
        )
        _make(
            tmp_path,
            "foliplus/js/use.ts",
            "import { orphan } from './barrel.js';\nconst value = orphan;\n",
        )
        rc, out = self._run_repo(tmp_path, monkeypatch, capsys)
        assert rc == 0, out.out + out.err

    def test_internal_export_list_checks_each_name(self, tmp_path, monkeypatch, capsys):
        self._surface(tmp_path)
        _make(
            tmp_path,
            "foliplus/js/host.ts",
            "const alpha = 1;\nconst beta = 2;\n/** @internal dead pair */\n"
            "export { alpha, beta };\n",
        )
        rc, out = self._run_repo(tmp_path, monkeypatch, capsys)
        assert rc == 1
        assert "internal declaration 'alpha'" in out.out
        assert "internal declaration 'beta'" in out.out

    def test_same_name_elsewhere_is_known_false_green(
        self, tmp_path, monkeypatch, capsys
    ):
        """Pinned known limit: no symbol resolution, only identifier matching."""
        self._surface(tmp_path)
        _make(
            tmp_path,
            "foliplus/js/host.ts",
            "class Host {\n  /** @internal orphan */\n  orphan(): void {}\n}\n",
        )
        _make(tmp_path, "test/js/unrelated.test.ts", "const orphan = 1;\n")
        rc, out = self._run_repo(tmp_path, monkeypatch, capsys)
        assert rc == 0, out.out + out.err

    def test_intervening_line_comment_misses_marker(
        self, tmp_path, monkeypatch, capsys
    ):
        """Pinned known limit: JSDoc must directly precede the declaration."""
        self._surface(tmp_path)
        _make(
            tmp_path,
            "foliplus/js/host.ts",
            "class Host {\n  /** @internal skipped */\n"
            "  // unrelated note\n  skipped(): void {}\n}\n",
        )
        rc, out = self._run_repo(tmp_path, monkeypatch, capsys)
        assert rc == 0, out.out + out.err

    def test_template_expression_reference_is_known_false_red(
        self, tmp_path, monkeypatch, capsys
    ):
        """Pinned known limit: template contents are masked with strings."""
        self._surface(tmp_path)
        _make(
            tmp_path,
            "foliplus/js/host.ts",
            "class Host {\n  /** @internal needle */\n  needle(): void {}\n}\n",
        )
        _make(
            tmp_path,
            "foliplus/js/use.ts",
            "const message = "
            + chr(96)
            + "value: "
            + chr(36)
            + "{needle}"
            + chr(96)
            + ";\n",
        )
        rc, out = self._run_repo(tmp_path, monkeypatch, capsys)
        assert rc == 1
        assert "internal declaration 'needle'" in out.out

    def test_parse_marked_declarations_shapes(self, tmp_path):
        f = _make(
            tmp_path,
            "foliplus/js/host.ts",
            "class Host {\n"
            "  /** @internal */\n"
            "  generic<K extends string>(value: K): void {}\n"
            "  /** @public */\n"
            "  slot?: (id: string) => void;\n"
            "}\n"
            "/** @internal */\nconst flag = 1;\n"
            "/** @internal */\ntype Dead = string;\n"
            "/** @internal */\nexport { flag, Dead };\n",
        )
        marks = mod.parse_marked_declarations(
            str(f), f.read_text(encoding="utf-8"), str(tmp_path)
        )
        by_name = {m.name: m for m in marks}
        assert set(by_name) == {"generic", "slot", "flag", "Dead"}
        assert by_name["generic"].kind == "internal"
        assert by_name["slot"].kind == "public"

    def test_collect_public_surface_reads_layer_api(self, tmp_path):
        _make(
            tmp_path,
            "foliplus/js/core/layer/type.ts",
            "interface LayerAPI {\n  getStyle?: (id: string) => unknown;\n"
            "  register(id: string): void;\n}\n",
        )
        assert mod.collect_public_surface(str(tmp_path)) == {"getStyle", "register"}

    def test_collect_public_surface_skips_unreadable_file(self, tmp_path):
        (tmp_path / "foliplus" / "js" / "core" / "layer").mkdir(parents=True)
        (tmp_path / "foliplus" / "js" / "core" / "layer" / "bad.ts").write_bytes(
            b"\xff\xfe\x00bad"
        )
        assert mod.collect_public_surface(str(tmp_path)) == set()

    def test_collect_public_surface_finds_nested_registry(self, tmp_path):
        """A LayerAPI moved into a subpackage is still the registry."""
        _make(
            tmp_path,
            "foliplus/js/core/layer/query/type.ts",
            "interface LayerAPI {\n  getStyle?: () => unknown;\n}\n",
        )
        assert mod.collect_public_surface(str(tmp_path)) == {"getStyle"}

    def test_collect_public_surface_rejects_duplicates(self, tmp_path):
        """Two LayerAPI declarations are ambiguous, never first-match-wins."""
        _make(
            tmp_path,
            "foliplus/js/core/layer/a.ts",
            "interface LayerAPI { stale?: () => void; }\n",
        )
        _make(
            tmp_path,
            "foliplus/js/core/layer/z.ts",
            "interface LayerAPI { getStyle?: () => void; }\n",
        )
        with pytest.raises(ValueError) as exc:
            mod.collect_public_surface(str(tmp_path))
        message = str(exc.value)
        assert "duplicate LayerAPI" in message
        assert "a.ts" in message and "z.ts" in message

    def test_duplicate_registry_fails_the_hook(self, tmp_path, monkeypatch, capsys):
        self._surface(tmp_path)
        _make(
            tmp_path,
            "foliplus/js/core/layer/duplicate.ts",
            "interface LayerAPI { stale?: () => void; }\n",
        )
        _make(
            tmp_path,
            "foliplus/js/host.ts",
            "/** @public host contract */\nfunction getStyle(): void {}\n",
        )
        rc, out = self._run_repo(tmp_path, monkeypatch, capsys)
        assert rc == 1
        assert "duplicate LayerAPI" in out.err
        assert "duplicate.ts" in out.err

    def test_repo_registry_contains_get_style(self):
        """The live LayerAPI registry carries the host-visible style reader."""
        assert "getStyle" in mod.collect_public_surface(str(REPO_ROOT))

    def test_collect_public_surface_missing_interface(self, tmp_path):
        _make(tmp_path, "foliplus/js/core/layer/type.ts", "type Other = number;\n")
        assert mod.collect_public_surface(str(tmp_path)) == set()


class TestMarkerParsingDefensive:
    """Negative shapes must be ignored, never invented as declarations."""

    @pytest.mark.parametrize(
        "tail",
        [
            "* leftover comment\n",
            "; not a name\n",
            "const\n",
            "See foo bar\n",
            "bareword\n",
        ],
    )
    def test_non_declaration_tail_is_ignored(self, tail):
        assert mod._decl_names_after(tail, 0) == []

    def test_unbalanced_layer_api_is_ignored(self, tmp_path):
        _make(
            tmp_path,
            "foliplus/js/core/layer/type.ts",
            "interface LayerAPI {\n  getStyle?: () => void;\n",
        )
        assert mod.collect_public_surface(str(tmp_path)) == set()

    def test_reference_outside_scan_dirs_is_ignored(self, tmp_path):
        decl = _make(tmp_path, "foliplus/js/host.ts", "")
        outside = _make(tmp_path, "other/refs.ts", "orphan();\n")
        marked = {
            str(decl): [
                mod.MarkedDeclaration("orphan", "internal", 1, "foliplus/js/host.ts")
            ]
        }
        refs = {str(outside): "orphan();\n"}
        violations = mod.find_marker_violations(marked, refs, set(), str(tmp_path))
        assert len(violations) == 1

    def test_markers_in_test_files_are_not_contracts(self, tmp_path):
        f = _make(
            tmp_path,
            "test/js/helper.ts",
            "/** @internal */\nfunction helper(): void {}\n",
        )
        assert mod.parse_marked_declarations(str(f), f.read_text(), str(tmp_path)) == []

    def test_masked_strings_preserve_newlines_and_escaped_quotes(self):
        masked = mod.mask_string_contents('const a = "x\\"y";\ncall(a);\n')
        assert masked == 'const a = "    ";\ncall(a);\n'


class TestStrictReachability:
    def _pipeline(self, tmp_path, sources):
        analyses = {}
        for rel, content in sources.items():
            fp = _make(tmp_path, rel, content)
            analyses[str(fp)] = mod.parse_file(str(fp), content, str(tmp_path))
        prod = {
            fp: fa
            for fp, fa in analyses.items()
            if mod._relpath(fp, str(tmp_path)).startswith("foliplus/js/")
        }
        graph = mod.build_graph(prod, str(tmp_path))
        sinks = mod.compute_sinks(prod, graph, set(), frozenset())
        dead = mod.find_dead_exports(prod, graph, sinks)
        return prod, graph, sinks, dead

    def test_test_only_barrel_surface_is_dead(self, tmp_path):
        prod, _graph, _sinks, dead = self._pipeline(
            tmp_path,
            {
                "foliplus/js/core/layer/present.ts": "export const presentDeclared = 1;\n",
                "foliplus/js/core/layer/index.ts": "export { presentDeclared } from './present.js';\n",
                "test/js/core/layer/present.test.ts": "import { presentDeclared } from "
                "'../../../../foliplus/js/core/layer/index.js';\n"
                "const seen = presentDeclared;\n",
            },
        )
        assert any(sym == "presentDeclared" for _fp, _line, sym, _kind in dead)

    def test_runtime_entry_is_a_live_root(self, tmp_path):
        _prod, _graph, _sinks, dead = self._pipeline(
            tmp_path,
            {
                "foliplus/js/core/helper.ts": "export const helper = 1;\n",
                "foliplus/js/runtime/index.ts": "import { helper } from '../core/helper.js';\n"
                "const used = helper;\n",
            },
        )
        assert dead == []

    def test_public_surface_member_is_live_without_an_import(self, tmp_path):
        prod, graph, _sinks, _dead = self._pipeline(
            tmp_path,
            {"foliplus/js/core/layer/api.ts": "export const resize = 1;\n"},
        )
        sinks = mod.compute_sinks(prod, graph, set(), {"resize"})
        fp = str(tmp_path / "foliplus" / "js" / "core" / "layer" / "api.ts")
        assert (fp, "resize") in sinks

    def test_barrel_forwarding_alone_is_not_consumption(self, tmp_path):
        _prod, _graph, _sinks, dead = self._pipeline(
            tmp_path,
            {
                "foliplus/js/core/layer/a.ts": "export const forwarded = 1;\n",
                "foliplus/js/core/layer/index.ts": "export { forwarded } from './a.js';\n",
            },
        )
        assert {sym for _fp, _line, sym, _kind in dead} == {"forwarded"}


class TestUnusedPrivateMembers:
    def _private_hits(self, tmp_path, sources):
        analyses = {}
        for rel, content in sources.items():
            fp = _make(tmp_path, rel, content)
            analyses[str(fp)] = mod.parse_file(str(fp), content, str(tmp_path))
        prod = {
            fp: fa
            for fp, fa in analyses.items()
            if mod._relpath(fp, str(tmp_path)).startswith("foliplus/js/")
        }
        return mod.find_unused_private_members(prod, str(tmp_path))

    def test_private_method_with_only_a_test_cast_is_dead(self, tmp_path):
        hits = self._private_hits(
            tmp_path,
            {
                "foliplus/js/control/LayerControl/controller.ts": "export class Manager {\n"
                "  private semanticQueryOf(): number { return 1; }\n"
                "  run(): number { return 2; }\n"
                "}\n"
                "export const createManager = () => new Manager();\n",
                "test/js/control/LayerControl/controller.semantic.test.ts": "const query = (manager as any).semanticQueryOf();\n",
            },
        )
        assert hits == [
            ("foliplus/js/control/LayerControl/controller.ts", 2, "semanticQueryOf")
        ]

    def test_private_field_never_read_is_dead(self, tmp_path):
        hits = self._private_hits(
            tmp_path,
            {
                "foliplus/js/core/layer/cache.ts": "export class Cache {\n"
                "  private readonly hidden = 1;\n"
                "  run(): number { return 2; }\n"
                "}\n"
            },
        )
        assert hits == [("foliplus/js/core/layer/cache.ts", 2, "hidden")]

    def test_private_method_called_in_its_own_file_is_live(self, tmp_path):
        hits = self._private_hits(
            tmp_path,
            {
                "foliplus/js/core/layer/cache.ts": "export class Cache {\n"
                "  private step(): number { return 1; }\n"
                "  run(): number { return this.step(); }\n"
                "}\n"
            },
        )
        assert hits == []

    def test_graph_rule_stays_green_for_a_private_dead_method(self, tmp_path):
        sources = {
            "foliplus/js/control/LayerControl/controller.ts": "class Manager {\n"
            "  private semanticQueryOf(): number { return 1; }\n"
            "}\n"
            "export const createManager = () => new Manager();\n",
            "foliplus/js/control/LayerControl/index.ts": "import { createManager } from './controller.js';\n"
            "const m = createManager();\n",
        }
        prod, _graph, _sinks, dead = TestStrictReachability()._pipeline(
            tmp_path, sources
        )
        assert dead == []
        hits = mod.find_unused_private_members(prod, str(tmp_path))
        assert [name for _rel, _line, name in hits] == ["semanticQueryOf"]


class TestBurnDownBaseline:
    def test_real_ledger_is_exact_and_action_only(self):
        baseline = mod.load_baseline()
        assert len(baseline["exports"]) == mod.BASELINE_MAX_EXPORTS
        assert len(baseline["private"]) == 0
        exports, private = mod.baseline_indexes(baseline)
        assert all(path.startswith("foliplus/js/") for path, _sym in exports)
        assert all(entry["card"] in mod.ALLOWED_CARDS for entry in exports.values())
        assert all(
            any(entry["reason"].startswith(p) for p in mod.ACTION_PREFIXES)
            for entry in exports.values()
        )
        assert private == {}
        # The filter matches/select entries were burned down: the reviewed
        # cap already counts their removal, so the ledger must carry no such
        # entry. Read the cap from BASELINE_MAX_EXPORTS instead of a literal,
        # because the ledger only shrinks and a copied number goes stale.
        filter_delta = {
            (entry["path"], entry["symbol"])
            for entry in baseline["exports"]
            if entry["symbol"] in {"matches", "select"}
            and entry["path"].startswith("foliplus/js/core/layer/")
        }
        assert filter_delta == set()
        comment_only = {
            (entry["path"], entry["symbol"])
            for entry in baseline["exports"]
            if entry["reason"] == "dead: comment-only reference in nested Python"
        }
        assert len(comment_only) == 0

    def test_partition_flags_new_and_stale_entries(self, tmp_path):
        fake = {
            "exports": [
                {
                    "path": "foliplus/js/core/layer/old.ts",
                    "symbol": "old",
                    "card": 36,
                    "reason": "delete export",
                }
            ],
            "private": [],
        }
        dead = [
            (
                str(tmp_path / "foliplus" / "js" / "core" / "layer" / "new.ts"),
                1,
                "fresh",
                "define",
            )
        ]
        private = [("foliplus/js/core/layer/controller.ts", 9, "secret")]
        new_dead, new_private, stale = mod.partition_baselined(
            dead, private, fake, str(tmp_path)
        )
        assert [sym for _fp, _line, sym, _kind in new_dead] == ["fresh"]
        assert [name for _rel, _line, name in new_private] == ["secret"]
        assert stale == [("export", ("foliplus/js/core/layer/old.ts", "old"))]


class TestPythonReferenceScan:
    def test_find_python_files_is_recursive(self, tmp_path):
        _make(tmp_path, "foliplus/top.py", "")
        _make(tmp_path, "foliplus/control/LayerControl/control.py", "")
        _make(tmp_path, "foliplus/_declaration/key.py", "")
        files = {
            mod._relpath(p, str(tmp_path)) for p in mod.find_python_files(str(tmp_path))
        }
        assert files == {
            "foliplus/top.py",
            "foliplus/control/LayerControl/control.py",
            "foliplus/_declaration/key.py",
        }

    def test_nested_control_python_reference_keeps_an_export_alive(self, tmp_path):
        _make(
            tmp_path, "foliplus/js/core/layer/api.ts", "export const fromPython = 1;\n"
        )
        _make(
            tmp_path,
            "foliplus/control/LayerControl/control.py",
            "def render(self):\n    names = ['fromPython']\n    return names\n",
        )
        files = mod.find_python_files(str(tmp_path))
        refs = mod.collect_python_references(files)
        assert "fromPython" in refs

    def test_python_reference_text_survives_tokenize_and_syntax_errors(self):
        assert mod.python_reference_text("VALUE = '''unterminated\n")
        assert mod.python_reference_text("def broken(:\n")

    def test_python_reference_text_skips_nodes_without_a_body(self, monkeypatch):
        tree = ast.Module(
            body=[
                ast.ClassDef(
                    name="Empty",
                    bases=[],
                    keywords=[],
                    body=[],
                    decorator_list=[],
                )
            ],
            type_ignores=[],
        )
        monkeypatch.setattr(mod.ast, "parse", lambda _text: tree)
        assert mod.python_reference_text("class Empty:\n    pass\n") == (
            "class Empty:\n    pass\n"
        )

    def test_baseline_cap_rejects_oversized_exports(self, tmp_path, monkeypatch):
        payload = {"exports": [{}] * (mod.BASELINE_MAX_EXPORTS + 1), "private": []}
        ledger = tmp_path / "ledger.json"
        ledger.write_text(json.dumps(payload), encoding="utf-8")
        monkeypatch.setitem(mod.load_baseline.__globals__, "BASELINE_FILE", ledger)
        with pytest.raises(ValueError, match="only shrink"):
            mod.load_baseline()

    def test_baseline_cap_rejects_oversized_private(self, tmp_path, monkeypatch):
        payload = {"exports": [], "private": [{}] * (mod.BASELINE_MAX_PRIVATE + 1)}
        ledger = tmp_path / "ledger.json"
        ledger.write_text(json.dumps(payload), encoding="utf-8")
        monkeypatch.setitem(mod.load_baseline.__globals__, "BASELINE_FILE", ledger)
        with pytest.raises(ValueError, match="only shrink"):
            mod.load_baseline()

    def test_nested_python_comment_reference_keeps_export_dead(self, tmp_path):
        _make(
            tmp_path, "foliplus/js/core/layer/api.ts", "export const notedOnly = 1;\n"
        )
        _make(
            tmp_path,
            "foliplus/control/LayerControl/control.py",
            "# notedOnly is only mentioned here\nclass C:\n    pass\n",
        )
        refs = mod.collect_python_references(mod.find_python_files(str(tmp_path)))
        assert "notedOnly" not in refs

    def test_comment_and_docstring_tokens_do_not_count(self):
        text = '"""fromDocString"""\n# fromComment\nVALUE = \'fromLiteral\'\n'
        masked = mod.python_reference_text(text)
        assert "fromDocString" not in masked
        assert "fromComment" not in masked
        assert "fromLiteral" in masked


class TestCoverageMirrorGaps:
    def _analysis(self, tmp_path: Path, rel: str, content: str):
        fp = _make(tmp_path, rel, content)
        return str(fp), mod.parse_file(str(fp), content, str(tmp_path))

    def test_test_file_import_is_not_a_sink(self, tmp_path):
        fp, fa = self._analysis(
            tmp_path,
            "test/js/a.test.ts",
            "import { x } from './a.js';\nconst seen = x;\n",
        )
        sinks = mod.compute_sinks({fp: fa}, {}, set())
        assert (fp, "x") not in sinks

    def test_star_import_in_real_file_is_a_sink(self, tmp_path):
        src, src_fa = self._analysis(
            tmp_path, "foliplus/js/core/a.ts", "export const star = 1;\n"
        )
        use, use_fa = self._analysis(
            tmp_path,
            "foliplus/js/core/b.ts",
            "import * as ns from './a.js';\nconst v = ns.star;\n",
        )
        analyses = {src: src_fa, use: use_fa}
        graph = mod.build_graph(analyses, str(tmp_path))
        sinks = mod.compute_sinks(analyses, graph, set())
        assert (use, "star") in sinks

    def test_runtime_entry_export_is_a_sink(self, tmp_path):
        fp, fa = self._analysis(
            tmp_path, "foliplus/js/runtime/index.ts", "export const boot = 1;\n"
        )
        sinks = mod.compute_sinks({fp: fa}, {}, set())
        assert (fp, "boot") in sinks

    def test_private_check_skips_tests_and_nonproduction(self, tmp_path):
        test_fp, test_fa = self._analysis(
            tmp_path,
            "test/js/a.test.ts",
            "class T { private hidden(): number { return 1; } }\n",
        )
        other_fp, other_fa = self._analysis(
            tmp_path,
            "other/a.ts",
            "class T { private hidden(): number { return 1; } }\n",
        )
        hits = mod.find_unused_private_members(
            {test_fp: test_fa, other_fp: other_fa}, str(tmp_path)
        )
        assert hits == []

    def test_private_check_ignores_unreadable_declaration_file(self, tmp_path):
        real, fa = self._analysis(
            tmp_path,
            "foliplus/js/core/live.ts",
            "class T { private gone(): number { return 1; } }\n",
        )
        missing = str(tmp_path / "foliplus" / "js" / "core" / "missing.ts")
        assert mod.find_unused_private_members({missing: fa}, str(tmp_path)) == []
        assert real  # keep the fixture path used

    def test_missing_baseline_is_empty(self, tmp_path, monkeypatch):
        monkeypatch.setitem(
            mod["main"].__globals__, "BASELINE_FILE", tmp_path / "missing.json"
        )
        assert mod.load_baseline() == {"exports": [], "private": []}

    @pytest.mark.parametrize(
        ("mutation", "message"),
        [
            ("duplicate", "duplicate baseline entry"),
            ("outside", "baseline entry outside production tree"),
            ("card", "baseline entry has an unknown card"),
            ("reason", "baseline reason is not an action"),
            ("id", "baseline reason contains an internal id"),
        ],
    )
    def test_baseline_rejects_bad_entries(
        self, tmp_path, monkeypatch, mutation, message
    ):
        entry = {
            "path": "foliplus/js/core/layer/a.ts",
            "symbol": "a",
            "card": 36,
            "reason": "delete export",
        }
        entries = [entry, dict(entry)] if mutation == "duplicate" else [entry]
        # The ledger cap is an independent constraint; keep this case about
        # entry validation instead of the reviewed size.
        monkeypatch.setitem(
            mod["main"].__globals__, "BASELINE_MAX_EXPORTS", len(entries)
        )
        if mutation == "outside":
            entries[0]["path"] = "other/a.ts"
        if mutation == "card":
            entries[0]["card"] = "36"
        if mutation == "reason":
            entries[0]["reason"] = "looks suspicious"
        if mutation == "id":
            entries[0]["reason"] = "delete export " + "task" + "-99"
        ledger = tmp_path / "ledger.json"
        ledger.write_text(
            json.dumps({"exports": entries, "private": []}), encoding="utf-8"
        )
        monkeypatch.setitem(mod["main"].__globals__, "BASELINE_FILE", ledger)
        with pytest.raises(ValueError, match=message):
            mod.load_baseline()

    def test_main_reports_baseline_error(self, tmp_path, monkeypatch, capsys):
        ledger = tmp_path / "bad.json"
        ledger.write_text("{broken", encoding="utf-8")
        for key, value in (
            ("REPO_ROOT", tmp_path),
            ("BASELINE_ROOT", tmp_path),
            ("BASELINE_FILE", ledger),
            ("argv", ["dead_barrel_export.py"]),
        ):
            if key == "argv":
                monkeypatch.setattr(sys, key, value)
            else:
                monkeypatch.setitem(mod["main"].__globals__, key, value)
        assert mod.main() == 1
        assert "baseline error" in capsys.readouterr().err

    def test_main_prints_private_stale_and_marker_summaries(
        self, tmp_path, monkeypatch, capsys
    ):
        _make(
            tmp_path,
            "foliplus/js/core/controller.ts",
            "class C { private orphan(): number { return 1; } }\n",
        )
        _make(
            tmp_path,
            "foliplus/js/host.ts",
            "/** @internal uncalled */\nfunction lonely(): void {}\n",
        )
        ledger = tmp_path / "ledger.json"
        ledger.write_text(
            json.dumps(
                {
                    "exports": [
                        {
                            "path": "foliplus/js/core/gone.ts",
                            "symbol": "gone",
                            "card": 36,
                            "reason": "delete export",
                        }
                    ],
                    "private": [],
                }
            ),
            encoding="utf-8",
        )
        for key, value in (
            ("REPO_ROOT", tmp_path),
            ("BASELINE_ROOT", tmp_path),
            ("BASELINE_FILE", ledger),
            ("argv", ["dead_barrel_export.py"]),
        ):
            if key == "argv":
                monkeypatch.setattr(sys, key, value)
            else:
                monkeypatch.setitem(mod["main"].__globals__, key, value)
        assert mod.main() == 1
        out = capsys.readouterr()
        assert "private 'orphan' is never used" in out.out
        assert "stale baseline entry" in out.out
        assert "internal declaration 'lonely'" in out.out
        assert "unused private member(s)" in out.err
        assert "stale baseline entr" in out.err
        assert "marker contract violation(s)" in out.err
