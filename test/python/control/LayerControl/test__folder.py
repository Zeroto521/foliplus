"""The central folder-defaults declaration: normalize_folder_defaults.

The author passes ``folders={"overlay": [...], "base": [...]}`` to
``LayerControl``; this module normalises it into the CONF contract the JS
side reads. These tests pin the verdict rules: a malformed declaration warns
once and is ignored (never raises, never hides data), same-name declarations
merge last-wins on ``is_folded``, and the returned mapping always carries both
sections.
"""

from __future__ import annotations

import json
import warnings

import folium
import pytest
from conftest import feature_collection

from foliplus import LayerControl, _declaration
from foliplus.control.LayerControl._folder import _folder_key, normalize_folder_defaults
from foliplus.control.LayerControl._role import LayerRole


class TestNormalizeFolders:
    """normalize_folder_defaults verdicts: usable / ignored-with-warning."""

    def test_none_is_undeclared(self) -> None:
        assert normalize_folder_defaults(None) is None

    def test_non_mapping_is_undeclared(self) -> None:
        with pytest.warns(UserWarning, match="expected a mapping of sections"):
            assert normalize_folder_defaults("not a mapping") is None

    def test_basic_entries_round_trip(self) -> None:
        result = normalize_folder_defaults(
            {
                LayerRole.OVERLAY: [{"name": "业务数据", "is_folded": True}],
                LayerRole.BASE: [{"name": "底图"}],
            }
        )
        assert result == {
            LayerRole.OVERLAY: [{"name": "业务数据", "is_folded": True}],
            LayerRole.BASE: [{"name": "底图", "is_folded": False}],
        }

    def test_missing_section_becomes_empty_list(self) -> None:
        result = normalize_folder_defaults({LayerRole.OVERLAY: [{"name": "A"}]})
        assert result == {
            LayerRole.OVERLAY: [{"name": "A", "is_folded": False}],
            LayerRole.BASE: [],
        }

    def test_unknown_section_warns_once_and_is_ignored(self) -> None:
        # A section nobody declares is a typo the author would never hear about
        # if it were silently dropped. It warns once (the same "unknown section"
        # family the roles normalizer uses), is ignored, and the two real role
        # sections still parse.
        with pytest.warns(UserWarning, match="unknown section") as record:
            result = normalize_folder_defaults(
                {
                    "misc": [{"name": "Typo"}],
                    LayerRole.OVERLAY: [{"name": "A"}],
                    LayerRole.BASE: [{"name": "B"}],
                }
            )
        assert result == {
            LayerRole.OVERLAY: [{"name": "A", "is_folded": False}],
            LayerRole.BASE: [{"name": "B", "is_folded": False}],
        }
        assert sum("unknown section" in str(w.message) for w in record) == 1

    def test_unknown_key_rejects_the_entry(self) -> None:
        with pytest.warns(UserWarning, match=r"unknown key\(s\)"):
            result = normalize_folder_defaults(
                {LayerRole.OVERLAY: [{"name": "A", "extra": 1}]}
            )
        assert result == {LayerRole.OVERLAY: [], LayerRole.BASE: []}

    def test_non_bool_folded_warns_and_treats_as_expanded(self) -> None:
        with pytest.warns(UserWarning, match="expected a bool"):
            result = normalize_folder_defaults(
                {LayerRole.OVERLAY: [{"name": "A", "is_folded": "yes"}]}
            )
        assert result == {
            LayerRole.OVERLAY: [{"name": "A", "is_folded": False}],
            LayerRole.BASE: [],
        }

    def test_non_string_name_warns_and_is_ignored(self) -> None:
        with pytest.warns(UserWarning, match="non-empty string"):
            result = normalize_folder_defaults({LayerRole.OVERLAY: [{"name": 42}]})
        assert result == {LayerRole.OVERLAY: [], LayerRole.BASE: []}

    def test_blank_name_warns_and_is_ignored(self) -> None:
        with pytest.warns(UserWarning, match="empty or whitespace-only"):
            result = normalize_folder_defaults({LayerRole.OVERLAY: [{"name": "   "}]})
        assert result == {LayerRole.OVERLAY: [], LayerRole.BASE: []}

    def test_same_name_merges_last_wins_on_folded(self) -> None:
        result = normalize_folder_defaults(
            {
                LayerRole.OVERLAY: [
                    {"name": "业务数据", "is_folded": True},
                    {"name": " 业务数据 ", "is_folded": False},
                ],
            }
        )
        assert result == {
            LayerRole.OVERLAY: [{"name": "业务数据", "is_folded": False}],
            LayerRole.BASE: [],
        }

    def test_same_name_keeps_first_display_spelling(self) -> None:
        result = normalize_folder_defaults(
            {
                LayerRole.OVERLAY: [
                    {"name": "业务数据"},
                    {"name": " 业务数据 "},
                ],
            }
        )
        assert result == {
            LayerRole.OVERLAY: [{"name": "业务数据", "is_folded": False}],
            LayerRole.BASE: [],
        }

    def test_entries_must_be_mappings(self) -> None:
        with pytest.warns(UserWarning, match="expected a mapping"):
            result = normalize_folder_defaults({LayerRole.OVERLAY: ["not a mapping"]})
        assert result == {LayerRole.OVERLAY: [], LayerRole.BASE: []}

    def test_non_sequence_section_value_warns_and_is_ignored(self) -> None:
        # A section value that is not a sequence (a bare string, a mapping, an
        # int) is rejected wholesale rather than iterated as if it were entries.
        with pytest.warns(UserWarning, match="expected a list"):
            result = normalize_folder_defaults({LayerRole.OVERLAY: "not a list"})
        assert result == {LayerRole.OVERLAY: [], LayerRole.BASE: []}

    def test_mapping_section_value_warns_and_is_ignored(self) -> None:
        # A mapping as a section value is also not a sequence and is rejected.
        with pytest.warns(UserWarning, match="expected a list"):
            result = normalize_folder_defaults({LayerRole.OVERLAY: {"name": "A"}})
        assert result == {LayerRole.OVERLAY: [], LayerRole.BASE: []}


class TestFolderKey:
    """_folder_key mirrors the JS normalizeFolderName."""

    def test_folds_whitespace_and_case(self) -> None:
        assert _folder_key("  A  B ") == _folder_key("a b")

    def test_nfc_normalizes_composed_forms(self) -> None:
        assert _folder_key("é") == _folder_key("e\u0301")

    def test_the_two_hosts_whitespace_union_is_one_key(self) -> None:
        # Python's \s folds U+001C-U+001F / U+0085 and keeps U+FEFF; JS's \s
        # is the other way round. The key is a cross-stack identity, so all of
        # them fold on both sides.
        for space in ("\ufeff", "\u001c", "\u001d", "\u001e", "\u001f", "\u0085"):
            assert _folder_key(f"A{space}B") == "a b"
        assert _folder_key("Roads") == _folder_key("\ufeffRoads")

    def test_names_that_differ_only_by_host_whitespace_merge(self) -> None:
        result = normalize_folder_defaults(
            {
                LayerRole.OVERLAY: [
                    {"name": "A\u001cB", "is_folded": True},
                    {"name": "A B", "is_folded": False},
                ],
            }
        )
        assert result == {
            LayerRole.OVERLAY: [{"name": "A B", "is_folded": False}],
            LayerRole.BASE: [],
        }

    def test_matches_js_to_lowercase_not_casefold(self) -> None:
        # The shared folder identity is Default Case Conversion (JS
        # toLowerCase), not full case folding (Python casefold): "Straße" and
        # "STRASSE" are two folders on both sides. These literals are the JS
        # results; the JS reader is core/layer/model/folderName.ts and has its
        # own test, so a Python-only change here would break the cross-stack
        # agreement this test documents.
        assert _folder_key("Straße") == "straße"
        assert _folder_key("STRASSE") == "strasse"
        assert _folder_key("Straße") != _folder_key("STRASSE")
        # Capital sharp s lowercases to the small one, and Turkish dotted I
        # lowercases to i + combining dot -- both are Default Case Conversion.
        assert _folder_key("ẞ") == "ß"
        assert _folder_key("İ") == "i\u0307"


class TestLayerControlFoldersConfig:
    """LayerControl(folders=...) serialises the normalised config."""

    def test_default_folders_is_none(self) -> None:

        assert LayerControl().folders is None

    def test_folders_is_a_config_field(self) -> None:

        assert "folders" in LayerControl._config_fields

    def test_folders_serialises_into_config(self) -> None:

        ctrl = LayerControl(
            folders={LayerRole.OVERLAY: [{"name": "业务数据", "is_folded": True}]}
        )
        # No layer claims the declared folder yet, so serialising it warns; the
        # declaration still reaches CONF (it carries the fold default, not a row).
        with pytest.warns(UserWarning, match="no layer declares"):
            cfg = ctrl._build_config()
        assert cfg["folders"] == {
            LayerRole.OVERLAY: [{"name": "业务数据", "isFolded": True}],
            LayerRole.BASE: [],
        }

    def test_invalid_folders_serialises_as_none(self) -> None:

        ctrl = LayerControl(folders="bad")
        assert ctrl._build_config()["folders"] is None


class TestUnclaimedFolderDeclaration:
    """A centrally declared folder no layer claims warns once and never hides data."""

    @pytest.fixture(autouse=True)
    def _fresh_reports(self) -> None:
        # warn_foliplus deduplicates through a process-wide set; clear it so
        # each test sees the warning it would see on a fresh render.

        _declaration.foliplus_reports.clear()

    def test_unclaimed_folder_warns(self) -> None:

        m = folium.Map(location=[26.08, 119.30], zoom_start=12)
        LayerControl(
            folders={LayerRole.OVERLAY: [{"name": "Phantom", "is_folded": True}]}
        ).add_to(m)
        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always")
            m.get_root().render()
        assert any("no layer declares" in str(w.message) for w in caught), [
            str(w.message) for w in caught
        ]

    def test_claimed_folder_is_quiet(self) -> None:

        layer = folium.GeoJson(
            feature_collection(), name="L", foliplus={"folder": "Live"}
        )
        m = folium.Map(location=[26.08, 119.30], zoom_start=12)
        layer.add_to(m)
        LayerControl(
            folders={LayerRole.OVERLAY: [{"name": "Live", "is_folded": True}]}
        ).add_to(m)
        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always")
            m.get_root().render()
        assert not any("no layer declares" in str(w.message) for w in caught), [
            str(w.message) for w in caught
        ]

    def test_unclaimed_folder_still_serialises(self) -> None:
        # A miss warns but is not a rejection: the declaration stays in CONF so a
        # later layer can claim it; it does not create a row on its own. Render
        # the control alone (no layers) and read the serialised folders= payload.

        m = folium.Map(location=[26.08, 119.30], zoom_start=12)
        LayerControl(
            folders={LayerRole.OVERLAY: [{"name": "Phantom", "is_folded": True}]}
        ).add_to(m)
        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always")
            html = m.get_root().render()
        marker = "CONFIG = "
        start = html.index(marker) + len(marker)
        end = html.index(";", start)
        conf = json.loads(html[start:end])
        assert conf["folders"] == {
            LayerRole.OVERLAY: [{"name": "Phantom", "isFolded": True}],
            LayerRole.BASE: [],
        }
        # The warning fired exactly once for the one unclaimed declaration.
        assert sum("no layer declares" in str(w.message) for w in caught) == 1
