"""Tests for schema export (``foliplus._config_schema.export``)."""

from __future__ import annotations

import dataclasses
import hashlib
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Annotated, Any

import pytest

from foliplus import (
    ExportControl,
    FullscreenControl,
    HeatmapControl,
    LayerControl,
    LocateControl,
    MeasureControl,
    ScaleControl,
    SearchControl,
)
from foliplus._config_schema import (
    UNSET,
    FieldSpec,
    compute_schema_fingerprint,
    config_fields,
    derive_schema,
    serialize_schema_json,
    validate_shape,
    wire_key,
)
from foliplus._config_schema.__main__ import main
from foliplus._config_schema.export import (
    _DROPPED,
    _EMITTED,
    DUMP_META_KEYS,
    FieldSpecKey,
    SchemaSection,
    emitted_field_keys,
    uncovered_fieldspec_fields,
)

from .helper import (
    _JS_CONFIG_READ_RE,
    CONF_COMMON,
    CONTROL_CLASSES,
    _default_literal,
    _derived,
    _js_files,
    _py_control_field_sets,
    _read_committed_fixture_defaults,
    _schema_defaults,
    _ts_interface_fields,
    _ts_short_to_control,
    _walk_specs,
    strip_js_comments,
)


class TestSchemaDump:
    """The JSON dump must be deterministic, valid JSON, and name-checked."""

    def test_dump_is_valid_json(self) -> None:
        text = serialize_schema_json()
        data = json.loads(text)
        assert data["version"] == 1
        assert "common" in data
        assert "controls" in data

    def test_dump_is_deterministic(self) -> None:
        # Two independent dumps must byte-match — reflection is keyed off
        # class definition order, and the controls dict is sorted by name.
        # PYTHONHASHSEED is fixed for the life of a process, so this pins only
        # within-process stability; the cross-process guard is
        # test_dump_is_byte_identical_across_hash_seeds below.
        a = serialize_schema_json()
        b = serialize_schema_json()
        assert a == b

    def test_dump_is_byte_identical_across_hash_seeds(self) -> None:
        # A set/frozenset iteration order leaking into the payload (the dump
        # is serialized with sort_keys=False) would make the bytes vary with
        # PYTHONHASHSEED — invisible to an in-process double dump, but fatal
        # to the --verify gate and to the page fingerprint. Run fresh
        # interpreters with two fixed seeds and compare the whole hash.
        repo_root = Path(__file__).resolve().parents[3]
        env = os.environ.copy()
        # sys.path[0] for ``-c`` is the working directory; without this an
        # editable install could resolve foliplus to the checkout it was
        # installed from instead of this worktree.
        env["PYTHONPATH"] = os.pathsep.join(
            p for p in (str(repo_root), env.get("PYTHONPATH", "")) if p
        )
        probe = (
            "import hashlib, json\n"
            "from foliplus._config_schema import (\n"
            "    compute_schema_fingerprint, serialize_schema_json,\n"
            ")\n"
            "text = serialize_schema_json()\n"
            "print(json.dumps({\n"
            "    'sha256': hashlib.sha256(text.encode('utf-8')).hexdigest(),\n"
            "    'fingerprint': compute_schema_fingerprint(),\n"
            "}))\n"
        )
        by_seed: dict[str, dict[str, str]] = {}
        for seed in ("0", "12345"):
            env["PYTHONHASHSEED"] = seed
            result = subprocess.run(
                [sys.executable, "-c", probe],
                cwd=repo_root,
                env=env,
                capture_output=True,
                text=True,
                check=True,
                timeout=300,
            )
            by_seed[seed] = json.loads(result.stdout)
        assert by_seed["0"] == by_seed["12345"], (
            "the schema dump changed between PYTHONHASHSEED=0 and 12345: a "
            "set/frozenset iteration order leaked into the payload"
        )
        assert by_seed["0"]["fingerprint"] == by_seed["0"]["sha256"][:12]
        schema_ts = repo_root / "foliplus" / "js" / "config-schema.ts"
        match = re.search(
            r'const SCHEMA_FINGERPRINT = "([0-9a-f]{12})"',
            schema_ts.read_text(encoding="utf-8"),
        )
        assert match is not None, "config-schema.ts has no SCHEMA_FINGERPRINT"
        assert by_seed["0"]["fingerprint"] == match.group(1)

    def test_dump_lists_all_controls(self) -> None:
        data = json.loads(serialize_schema_json())
        assert set(data["controls"]) == set(CONTROL_CLASSES)

    def test_dump_order_is_signature_order(self) -> None:
        # Schema order becomes CONFIG key order; pin it so a reordered
        # signature is a visible contract change, not a silent one. The dump's
        # top-level keys are the camelCase wire names, so the schema's
        # snake_case names are mapped through wire_key for the comparison.
        data = json.loads(serialize_schema_json())
        for name in CONTROL_CLASSES:
            assert list(data["controls"][name]) == [wire_key(k) for k in _derived(name)]

    def test_main_dump_prints_to_stdout(
        self, capsys: pytest.CaptureFixture[str]
    ) -> None:
        # Without ``--out`` the payload goes to stdout (manual `python -m
        # foliplus._config_schema` usage); ``--dump`` is the explicit form of it.
        assert main([]) == 0
        assert capsys.readouterr().out == serialize_schema_json()

    def test_main_out_and_dump_go_through_the_cli_parser(
        self, tmp_path: Path, capsys: pytest.CaptureFixture[str]
    ) -> None:

        out = tmp_path / "config-schema.json"
        assert main(["--out", str(out)]) == 0
        assert out.read_text(encoding="utf-8") == serialize_schema_json()
        # The tracked copy is LF on every platform: pin the raw bytes too, so a
        # Windows CRLF rewrite cannot slip through text-mode read_text().
        assert out.read_bytes() == serialize_schema_json().encode("utf-8")
        assert main(["--dump"]) == 0
        assert capsys.readouterr().out == serialize_schema_json()


class TestJSSchemaParity:
    """The committed ``config-schema.ts`` must agree with the Python schema."""

    def test_every_python_control_has_a_matching_ts_interface(self) -> None:
        py = _py_control_field_sets()
        ts = _ts_interface_fields()
        ts_by_control = {
            c: name
            for name in ts
            if (c := _ts_short_to_control(name.removeprefix("Config")))
        }
        missing = sorted(set(py) - set(ts_by_control))
        assert not missing, (
            "controls in Python schema but no matching "
            f"`Config<Name>` interface in foliplus/js/config-schema.ts: {missing}. "
            "Regenerate the TS file (see its header comment)."
        )

    def test_ts_interface_field_sets_match_python_schema(self) -> None:
        py = _py_control_field_sets()
        ts = _ts_interface_fields()
        ts_by_control = {
            c: name
            for name in ts
            if (c := _ts_short_to_control(name.removeprefix("Config")))
        }
        problems: list[str] = []
        for control, py_fields in py.items():
            ts_iface = ts_by_control.get(control)
            if ts_iface is None:
                continue
            ts_fields = ts[ts_iface]
            only_py = py_fields - ts_fields
            only_ts = ts_fields - py_fields
            if only_py:
                problems.append(
                    f"{control}: in Python not in TS — {sorted(only_py)} (TS is stale)"
                )
            if only_ts:
                problems.append(
                    f"{control}: in TS not in Python — {sorted(only_ts)} "
                    "(TS declares a field Python does not emit)"
                )
        assert not problems, "\n".join(problems)


class TestJSReadsPythonExports:
    """Every ``CONFIG.field`` JS reads must be exported by some Python control.

    The other half of the parity story: ``ComponentConfig`` ends in
    ``[key: string]: unknown``, so a field Python stops exporting still
    typechecks — JS just reads ``undefined`` and no checker complains. This
    scan catches that.
    """

    def test_every_config_field_read_by_js_is_exported_by_python(self) -> None:
        py_all: set[str] = set()
        for fields in _py_control_field_sets().values():
            py_all |= fields
        js_read: set[str] = set()
        for f in _js_files():
            text = strip_js_comments(f.read_text(encoding="utf-8"))
            js_read |= set(_JS_CONFIG_READ_RE.findall(text))
        missing = sorted(f for f in js_read if f not in CONF_COMMON and f not in py_all)
        assert not missing, (
            f"read by JS but no control exports them: {missing}. Either a "
            "control dropped the field (add it back) or JS is reading a "
            "stale name."
        )

    def test_comments_are_not_reads(self) -> None:
        """Generated headers may show an example without it being a read."""
        assert _JS_CONFIG_READ_RE.findall(strip_js_comments("// CONFIG.ghost\n")) == []
        assert _JS_CONFIG_READ_RE.findall(strip_js_comments("/* CONFIG.ghost */")) == []
        assert _JS_CONFIG_READ_RE.findall(
            strip_js_comments("// CONFIG.ghost\nconst x = CONFIG.real;")
        ) == ["real"]

    def test_string_literals_do_not_swallow_code(self) -> None:
        """A URL's // must not eat the real read that follows it."""
        assert _JS_CONFIG_READ_RE.findall(
            strip_js_comments('const u = "http://x"; const y = CONFIG.real;')
        ) == ["real"]


# ── Fixture parity: config-fixture.ts vs schema defaults ──────────────────
#
# The vitest fixture (`test/js/configFixture.ts`) is the JS side's default
# CONFIG per control, generated by `test/js/script/emit-config-fixture.mjs`
# from the Python schema. The generator used to run as vitest's globalSetup,
# so `npx vitest` spawned Python (which imports branca via `foliplus`). The
# fixture is committed to git and the drift check lives here instead — same
# shape as `TestJSSchemaParity` above for `config-schema.ts`.


class TestConfigFixtureParity:
    """The committed ``config-fixture.ts`` must reflect the schema's defaults.

    This is the JS side of the drift gate the vitest globalSetup used to
    enforce: rather than regenerating the fixture on every test run (which
    requires spawning Python — see the block comment above), the pytest
    suite owns the check, and a stale committed fixture fails pytest here.
    """

    def test_fixture_lists_exactly_the_controls_in_the_schema(self) -> None:
        fixture = _read_committed_fixture_defaults()
        schema = _schema_defaults()
        missing = sorted(set(schema) - set(fixture))
        extra = sorted(set(fixture) - set(schema))
        assert not missing, (
            f"controls in the Python schema but missing from the fixture: "
            f"{missing}. Run `node test/js/script/emit-config-fixture.mjs`."
        )
        assert not extra, (
            f"controls in the fixture but not in the Python schema: {extra}. "
            "The fixture is stale — regenerate it."
        )

    def test_fixture_defaults_match_schema_defaults(self) -> None:
        fixture = _read_committed_fixture_defaults()
        schema = _schema_defaults()
        problems: list[str] = []
        for control in sorted(set(schema) | set(fixture)):
            fix = fixture.get(control, {})
            sch = schema.get(control, {})
            for fname in sorted(set(fix) | set(sch)):
                if fname not in fix:
                    problems.append(
                        f"{control}.{fname}: in schema (default "
                        f"{_default_literal(sch[fname])}) but absent from the fixture"
                    )
                    continue
                if fname not in sch:
                    problems.append(
                        f"{control}.{fname}: in the fixture (default "
                        f"{_default_literal(fix[fname])}) but absent from the schema"
                    )
                    continue
                if fix[fname] != sch[fname]:
                    problems.append(
                        f"{control}.{fname}: fixture has "
                        f"{_default_literal(fix[fname])}, schema has "
                        f"{_default_literal(sch[fname])}"
                    )
        assert not problems, "\n".join(problems)


class TestComponentRegistryParity:
    """The generated JS roster is a projection of the Python control set."""

    _REGISTRY = (
        Path(__file__).resolve().parents[3]
        / "foliplus/js/core/lifecycle/componentRegistry.ts"
    )
    _ENTRY = re.compile(r'^\s{2}(\w+): "(\w+)",', re.MULTILINE)

    def _entries(self) -> list[tuple[str, str]]:
        text = self._REGISTRY.read_text(encoding="utf-8")
        rows = self._ENTRY.findall(text)
        # A scan that matched nothing must never read as a clean table.
        assert rows, f"no COMPONENTS entries parsed from {self._REGISTRY.name}"
        return rows

    def test_registry_names_match_the_schema_controls(self) -> None:
        names = [key for key, _ in self._entries()]
        schema_names = list(json.loads(serialize_schema_json())["controls"])
        assert names == sorted(schema_names), (
            "foliplus/js/core/lifecycle/componentRegistry.ts is stale. "
            "Regenerate it from the schema dump."
        )


class TestSchemaFingerprint:
    """The short schema fingerprint shipped in the page's shared header."""

    def test_is_short_sha256_of_the_dump(self) -> None:
        expected = hashlib.sha256(serialize_schema_json().encode("utf-8")).hexdigest()[
            :12
        ]
        assert compute_schema_fingerprint() == expected

    def test_is_stable_and_lowercase_hex(self) -> None:
        first = compute_schema_fingerprint()
        assert first == compute_schema_fingerprint()
        assert re.fullmatch(r"[0-9a-f]{12}", first) is not None

    def test_matches_the_committed_js_fingerprint(self) -> None:
        # The JS build inlines the SCHEMA_FINGERPRINT embedded in the generated
        # config-schema.ts as __FOLIPLUS_SCHEMA__ and the runtime compares it
        # against this same page value. If the embedded value drifts, a bundle
        # ships a stale schema id and every page warns about a mismatch that is
        # really a stamp bug.
        repo_root = Path(__file__).resolve().parents[3]
        schema_ts = repo_root / "foliplus" / "js" / "config-schema.ts"
        match = re.search(
            r'const SCHEMA_FINGERPRINT = "([0-9a-f]{12})"',
            schema_ts.read_text(encoding="utf-8"),
        )
        assert match is not None, "config-schema.ts has no SCHEMA_FINGERPRINT"
        assert match.group(1) == compute_schema_fingerprint()


class TestEmissionTable:
    """Every ``FieldSpec`` attribute is either emitted by the dump or dropped.

    The dump is the contract the generated ``config-schema.ts`` reads: a new
    ``FieldSpec`` attribute that no emission row mentions would be silently
    absent from the dump. The declared table (:data:`_EMITTED`) and the
    deliberate drops (:data:`_DROPPED`) are therefore checked against the real
    dataclass fields, so adding an attribute fails here until it is emitted or
    dropped with a reason.
    """

    def test_every_fieldspec_attribute_is_emitted_or_dropped(self) -> None:
        emitted = emitted_field_keys()
        # Empty-scan protection: a table that scanned to nothing must never
        # read as a complete contract.
        assert emitted, "the emission table is empty"
        assert "ts" in emitted, "the emission table does not emit 'ts'"
        assert emitted.isdisjoint(_DROPPED), (
            f"emitted and dropped overlap: {sorted(emitted & set(_DROPPED))}"
        )
        real_fields = {field.name for field in dataclasses.fields(FieldSpec)}
        assert real_fields == emitted | set(_DROPPED), (
            "FieldSpec and the dump emission table disagree: emit the new "
            "attribute or add it to _DROPPED with a reason: "
            f"{sorted(real_fields ^ (emitted | set(_DROPPED)))}"
        )
        assert uncovered_fieldspec_fields(emitted) == set()

    def test_emission_order_is_the_dump_key_order(self) -> None:
        # Row order is the key order of every field entry (sort_keys=False),
        # so reordering the table moves the dump bytes and the fingerprint.
        assert [key for key, _ in _EMITTED] == [
            FieldSpecKey.TS,
            FieldSpecKey.OPTIONAL,
            FieldSpecKey.NULLABLE,
            FieldSpecKey.DYNAMIC,
            FieldSpecKey.VALUES,
            FieldSpecKey.VALUE_DICT,
            FieldSpecKey.NOTE,
            FieldSpecKey.DEFAULT,
            FieldSpecKey.SHAPE,
            FieldSpecKey.NAME,
        ]
        assert [key.value for key, _ in _EMITTED] == [
            "ts",
            "optional",
            "nullable",
            "dynamic",
            "values",
            "value_dict",
            "note",
            "default",
            "shape",
            "name",
        ]

    def test_injected_future_field_is_reported(self) -> None:
        # RED proof: a declared key that is not a real FieldSpec attribute
        # (a row added for a field the dataclass does not have) must surface
        # as a problem instead of reading as a complete contract.
        real_fields = {field.name for field in dataclasses.fields(FieldSpec)}
        declared = emitted_field_keys() | {"future_field"}
        assert "future_field" in uncovered_fieldspec_fields(declared)
        assert "future_field" in uncovered_fieldspec_fields(
            real_fields | {"future_field"}
        )
        # The other direction: a real attribute whose row was removed.
        assert uncovered_fieldspec_fields(emitted_field_keys() - {"ts"}) == {"ts"}

    def test_dump_meta_keys_is_the_derived_vocabulary(self) -> None:
        # DUMP_META_KEYS is the single source the config_key_style checker
        # imports on its dump path: it must be exactly {version} ∪ emitted
        # keys ∪ dropped keys, never a second hand-written table.
        assert DUMP_META_KEYS == frozenset(
            {
                SchemaSection.VERSION.value,
                *emitted_field_keys(),
                *(key.value for key in _DROPPED),
            }
        )
        # The literal vocabulary the checker used to carry is a subset of the
        # derived set; the derived set adds config_key, a dropped key that
        # never appears in the dump (harmless as a case-rule exemption).
        legacy_checker_meta_keys = {
            "version",
            "ts",
            "optional",
            "nullable",
            "dynamic",
            "default",
            "note",
            "values",
            "name",
            "shape",
            "item",
            "value_dict",
        }
        assert legacy_checker_meta_keys <= DUMP_META_KEYS
        assert "config_key" in DUMP_META_KEYS
        assert "version" in DUMP_META_KEYS

    def test_meta_key_vocabularies_are_the_dump_vocabulary(self) -> None:
        # The keys are named enum members, not scattered string literals:
        # FieldSpecKey covers the emitted keys in order then the dropped
        # attributes; SchemaSection covers the payload's top-level sections.
        assert [key.value for key in FieldSpecKey] == [
            "ts",
            "optional",
            "nullable",
            "dynamic",
            "values",
            "value_dict",
            "note",
            "default",
            "shape",
            "name",
            "item",
            "config_key",
        ]
        assert [key.value for key in SchemaSection] == [
            "version",
            "tags",
            "common",
            "controls",
        ]
        assert all(isinstance(key, FieldSpecKey) for key, _ in _EMITTED)
        assert all(isinstance(key, FieldSpecKey) for key in _DROPPED)
        # StrEnum members serialize as their string value, so a dump keyed by
        # members is byte-identical to one keyed by bare strings.
        assert (
            json.dumps(
                {SchemaSection.VERSION: 1, FieldSpecKey.TS: "string"},
                indent=2,
                ensure_ascii=False,
                sort_keys=False,
            )
            == '{\n  "version": 1,\n  "ts": "string"\n}'
        )
