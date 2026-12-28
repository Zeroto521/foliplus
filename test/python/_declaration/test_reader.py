"""Tests for the shared declaration-reader skeleton (``_declaration.reader``)."""

from __future__ import annotations

import ast
import warnings
from collections.abc import Callable
from pathlib import Path

import pytest

import foliplus._declaration as declaration
from foliplus._declaration.face import normalize_icon_face
from foliplus._declaration.fill import normalize_fill
from foliplus._declaration.filter import normalize_layer_filter
from foliplus._declaration.label import normalize_label
from foliplus._declaration.reader import (
    ModeShell,
    Reject,
    declaration_site,
    make_rejector,
    parse_mode_shell,
    require_mapping,
    warn_declaration,
)
from foliplus._declaration.zoom_range import normalize_zoom_range

_SHELL = ModeShell(
    modes=("alpha", "value", "beta"),
    value_keys=("field", "method"),
    extra_keys=("color", "weight"),
    missing_hint="without a mode, a field or a color",
)


def _warned(call: Callable[[], object]) -> list[str]:
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        call()
    return [str(entry.message) for entry in caught]


def _emits_the_warning(path: Path) -> bool:
    """True when the module imports or calls ``warn_foliplus`` itself.

    A docstring that merely names the channel is prose, not an emission, so the
    check reads the AST rather than the text.
    """
    tree = ast.parse(path.read_text(encoding="utf-8"))
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom) and any(
            alias.name == "warn_foliplus" for alias in node.names
        ):
            return True
        if isinstance(node, ast.Attribute) and node.attr == "warn_foliplus":
            return True
    return False


def _capture(sink: list[str]) -> Reject:
    """The two-arg Reject a test passes a reader: it keeps the message."""

    def capture(message: str, _reason: str) -> None:
        sink.append(message)

    return capture


def _no_reject(_message: str, _reason: str) -> None:
    """A test Reject that records nothing (success-path parses)."""


class TestRejector:
    def test_site_names_the_subject_only_when_given(self) -> None:
        assert declaration_site("Owner") == "Owner"
        assert declaration_site("Owner", "layer L") == "Owner: layer L"

    def test_the_message_has_the_shared_shape(self) -> None:
        reject = make_rejector("Owner", "layer L", kind="k", source="foliplus['k']")
        assert _warned(
            lambda: reject("as 1; expected a string", "as 1; expected a string")
        ) == ["Owner: layer L declares foliplus['k'] as 1; expected a string - ignored"]

    def test_the_note_deduplicates_and_the_default_target_is_the_kind(self) -> None:
        reject = make_rejector("Owner", kind="k")
        assert _warned(lambda: (reject("bad", "bad"), reject("bad", "bad"))) == [
            "Owner declares foliplus['k'] bad - ignored"
        ]

    def test_target_overrides_the_declared_name(self) -> None:
        reject = make_rejector(
            "Owner", kind="icon:color", target="foliplus['icon']['color']"
        )
        assert _warned(lambda: reject("as None", "as None")) == [
            "Owner declares foliplus['icon']['color'] as None - ignored"
        ]

    def test_default_key_preserves_a_family_owned_default(self) -> None:
        reject = make_rejector("Owner", kind="color_opacity", default_key="icon")
        assert _warned(lambda: reject("bad", "bad")) == [
            "Owner declares foliplus['icon'] bad - ignored"
        ]

    def test_the_reason_and_the_message_stay_separate(self) -> None:
        def report(message: str) -> None:
            warn_declaration(
                "Owner", None, kind="filter", reason="missing-bound", message=message
            )

        messages = _warned(lambda: (report("needs min and max"), report("other text")))
        # Same reason -> same note -> the second report is suppressed even
        # though its message differs: the note, not the prose, is the identity.
        assert messages == [
            "Owner declares foliplus['filter'] needs min and max - ignored"
        ]

    def test_a_family_can_name_its_own_outcome(self) -> None:
        messages = _warned(
            lambda: warn_declaration(
                "Owner",
                "layer L",
                kind="label",
                reason="size:99",
                message="with a size 99; expected 6 to 32",
                outcome="clamped to 32",
            )
        )
        # A verdict that keeps the value ("clamped to") still uses the shared
        # sentence, so the one reader that does not ignore its value cannot
        # grow a second message shape.
        assert messages == [
            "Owner: layer L declares foliplus['label'] with a size 99; "
            "expected 6 to 32 - clamped to 32"
        ]


class TestMappingGate:
    def test_a_mapping_comes_back_unchanged(self) -> None:
        raw = {"field": "pop"}
        assert require_mapping(raw, _no_reject) is raw

    def test_a_container_of_the_wrong_type_is_reported_once(self) -> None:
        rejections: list[str] = []
        assert require_mapping("x", _capture(rejections)) is None
        assert rejections == ["as str; expected a mapping"]

    def test_the_sentence_names_the_type_the_author_wrote(self) -> None:
        rejections: list[str] = []
        assert require_mapping([("min", 0)], _capture(rejections)) is None
        assert rejections == ["as list; expected a mapping"]

    def test_absent_is_the_callers_gate_and_is_not_accepted_here(self) -> None:
        # Readers return early for None before they ask, so "not declared" never
        # warns; the primitive reports a None that reached it rather than
        # pretending a missing declaration was a mapping.
        rejections: list[str] = []
        assert require_mapping(None, _capture(rejections)) is None
        assert rejections == ["as NoneType; expected a mapping"]


class TestTheContainerVerdictIsOneSentence:
    """Every mapping-shaped reader reports the container defect identically."""

    @pytest.mark.parametrize(
        ("read", "declared"),
        [
            (lambda raw: normalize_label(raw, owner="Owner"), "label"),
            (lambda raw: normalize_zoom_range(raw, owner="Owner"), "zoom_range"),
            (lambda raw: normalize_layer_filter(raw, owner="Owner"), "filter"),
            (lambda raw: normalize_icon_face(raw, owner="Owner"), "icon"),
            (lambda raw: normalize_fill(raw, owner="Owner"), "fill"),
        ],
    )
    def test_each_family_says_the_same_sentence(
        self, read: Callable[[object], object], declared: str
    ) -> None:
        assert _warned(lambda: read("x")) == [
            f"Owner declares foliplus['{declared}'] as str; "
            "expected a mapping - ignored"
        ]


class TestOneWarningHome:
    def test_no_reader_emits_the_warning_itself(self) -> None:
        """One home for the note and the sentence: reader.py, over warning.py.

        A reader that reaches for ``warn_foliplus`` directly can spell its own
        ``owner:subject:kind:reason`` note and its own "declares ... - ignored"
        sentence, which is how eleven copies appeared before the skeleton
        landed. The container gate and the outcome parameter exist so a reader
        never needs to; this keeps it that way instead of trusting it.
        """
        package = Path(declaration.__file__).parent
        owners = {"reader.py", "__init__.py"}
        modules = {path.name: path for path in package.glob("*.py")}
        # Every exemption must still be a real emitter, so an entry that stops
        # importing the channel fails here instead of hiding nothing forever.
        assert {
            name for name in owners if not _emits_the_warning(modules[name])
        } == set()
        offenders = sorted(
            name
            for name, path in modules.items()
            if name not in owners and _emits_the_warning(path)
        )
        assert offenders == []


class TestModeShell:
    def test_none_is_silent(self) -> None:
        rejections: list[str] = []
        assert parse_mode_shell(None, _SHELL, _capture(rejections)) is None
        assert rejections == []

    def test_a_non_mapping_is_rejected(self) -> None:
        rejections: list[str] = []
        assert parse_mode_shell("x", _SHELL, _capture(rejections)) is None
        assert rejections == ["as str; expected a mapping"]

    def test_no_mode_names_the_family_hint(self) -> None:
        rejections: list[str] = []
        assert parse_mode_shell({}, _SHELL, _capture(rejections)) is None
        assert rejections == [_SHELL.missing_hint]

    def test_a_field_selects_value_mode_and_the_mapping_comes_back(self) -> None:
        parsed = parse_mode_shell({"field": "pop"}, _SHELL, _no_reject)
        assert parsed is not None
        record, raw = parsed
        assert record == {"mode": "value", "field": "pop"}
        assert raw == {"field": "pop"}

    def test_an_extra_key_selects_solid(self) -> None:
        parsed = parse_mode_shell({"color": "#fff"}, _SHELL, _no_reject)
        assert parsed is not None
        assert parsed[0] == {"mode": "solid"}

    def test_a_field_contradicts_a_non_value_mode(self) -> None:
        rejections: list[str] = []
        assert (
            parse_mode_shell(
                {"mode": "alpha", "field": "x"}, _SHELL, _capture(rejections)
            )
            is None
        )
        assert rejections == ["with a field; 'alpha' contradicts a value-mode field"]

    def test_value_keys_are_rejected_outside_value_mode(self) -> None:
        rejections: list[str] = []
        assert (
            parse_mode_shell(
                {"mode": "beta", "method": "m"}, _SHELL, _capture(rejections)
            )
            is None
        )
        assert rejections == ["with method; 'beta' does not classify by value"]

    def test_value_mode_requires_a_field(self) -> None:
        rejections: list[str] = []
        assert parse_mode_shell({"mode": "value"}, _SHELL, _capture(rejections)) is None
        assert rejections == [
            "with a mode 'value' but no field; value mode requires a field"
        ]

    def test_a_color_contradicts_a_non_solid_mode(self) -> None:
        rejections: list[str] = []
        assert (
            parse_mode_shell(
                {"mode": "beta", "color": "#fff"}, _SHELL, _capture(rejections)
            )
            is None
        )
        assert rejections == ["with a color; 'beta' contradicts a solid color"]

    def test_an_unknown_mode_lists_the_vocabulary(self) -> None:
        rejections: list[str] = []
        assert parse_mode_shell({"mode": "gamma"}, _SHELL, _capture(rejections)) is None
        assert rejections == [
            "with a mode 'gamma'; expected 'alpha', 'value' or 'beta'"
        ]

    def test_an_unknown_key_is_reported_but_the_parse_continues(self) -> None:
        rejections: list[str] = []
        parsed = parse_mode_shell(
            {"mode": "alpha", "opacity": 1}, _SHELL, _capture(rejections)
        )
        assert parsed is not None
        assert rejections == [
            "with unknown key 'opacity'; expected only "
            "color, field, method, mode, weight"
        ]


def _strip_call_offenders(package: Path) -> list[str]:
    """Every ``.strip()`` call in a package tree, as ``file:line`` offenders.

    Recursive (``rglob``): the guard must catch a reader added to a subpackage
    this package does not have yet, not only the modules it has today.
    """
    offenders: list[str] = []
    for path in sorted(package.rglob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if (
                isinstance(node, ast.Call)
                and isinstance(node.func, ast.Attribute)
                and node.func.attr == "strip"
            ):
                offenders.append(f"{path.name}:{node.lineno}")
    return offenders


class TestTrimPolicy:
    def test_declaration_readers_never_call_host_strip(self) -> None:
        """One trim policy: every declared string goes through the shared set.

        ``str.strip()`` disagrees with JavaScript's ``trim()`` (U+FEFF, the
        C0/C1 separators), so a reader that uses it accepts a different spelling
        than the runtime. The guard is repo-local to this package: no call is
        allowed, with or without an argument.
        """
        package = Path(declaration.__file__).parent
        assert not _strip_call_offenders(package)

    def test_the_guard_catches_a_strip_call_in_a_subpackage(
        self, tmp_path: Path
    ) -> None:
        """Injected RED: the recursive scan is not vacuous.

        A host ``strip()`` anywhere in the tree - including a subpackage the
        package does not have yet - is an offender, so the guard cannot
        silently rot when a reader moves into a subpackage.
        """
        (tmp_path / "subpackage").mkdir()
        (tmp_path / "subpackage" / "sneaky.py").write_text(
            "def read(raw):\n    return raw.strip()\n", encoding="utf-8"
        )
        assert _strip_call_offenders(tmp_path) == ["sneaky.py:2"]
