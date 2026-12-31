import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(ROOT / "script" / "check"))

import pr_presence as mod


def test_a_feat_pr_without_a_declaration_is_a_problem() -> None:
    assert mod.presence_problems("feat(x): y", "plain body", []) != []


def test_a_declaration_or_a_changelog_change_is_accepted() -> None:
    assert (
        mod.presence_problems("feat(x): y", "This has No user-visible change", []) == []
    )
    assert mod.presence_problems("fix(x): y", "body", ["CHANGELOG.md"]) == []


def test_other_subjects_are_exempt() -> None:
    assert mod.presence_problems("docs(x): y", "body", []) == []
    assert mod.presence_problems("test(x): y", "body", []) == []


def test_the_message_names_the_rule() -> None:
    [problem] = mod.presence_problems("fix(x): y", "body", [])
    assert "CHANGELOG.md" in problem and "no user-visible change" in problem


def test_main_is_a_no_op_outside_a_pr_event() -> None:
    assert mod.main({}, lambda base: []) == 0


def test_main_fails_an_undeclared_feat_pr(tmp_path: Path) -> None:
    event = tmp_path / "event.json"
    event.write_text(
        '{"pull_request": {"title": "feat(x): y", "body": "plain"}}', encoding="utf-8"
    )
    env = {"GITHUB_EVENT_PATH": str(event), "GITHUB_BASE_REF": "main"}
    assert mod.main(env, lambda base: ["src/a.ts"]) == 1
    assert mod.main(env, lambda base: ["CHANGELOG.md"]) == 0


# ── Entry-level rule: a feat/fix PR must carry its own [#N] in Unreleased,
# not merely touch the file. The check is a pure function so the RED controls
# inject the changelog text directly.
UNRELEASED = "## [Unreleased]\n\n### Added\n\n- x ([#41](u))\n"
UNRELEASED_WITH_42 = "## [Unreleased]\n\n### Added\n\n- x ([#42](u))\n"
RELEASED_WITH_42 = "## [0.5.0]\n\n- x ([#42](u))\n"
# The real changelog shape: Unreleased is followed by a released version, so
# the entry scan must stop at the next `## [Version]` heading and never count a
# number from a released section.
UNRELEASED_AND_RELEASED = (
    "## [Unreleased]\n\n### Added\n\n- x ([#42](u))\n\n## [0.5.0]\n\n- old ([#41](u))\n"
)


def test_feat_pr_without_its_own_entry_is_a_problem() -> None:
    assert (
        mod.presence_problems("feat(x): y", "body", ["CHANGELOG.md"], UNRELEASED, 42)
        != []
    )
    assert (
        mod.presence_problems("fix(x): y", "body", ["CHANGELOG.md"], UNRELEASED, 42)
        != []
    )


def test_feat_pr_with_its_own_entry_is_accepted() -> None:
    assert (
        mod.presence_problems(
            "feat(x): y", "body", ["CHANGELOG.md"], UNRELEASED_WITH_42, 42
        )
        == []
    )


def test_docs_and_refactor_are_exempt_from_the_entry_rule() -> None:
    assert mod.presence_problems("docs(x): y", "body", [], UNRELEASED, 42) == []
    assert mod.presence_problems("refactor(x): y", "body", [], UNRELEASED, 42) == []
    assert mod.presence_problems("chore(x): y", "body", [], UNRELEASED, 42) == []


def test_an_entry_outside_unreleased_does_not_count() -> None:
    assert (
        mod.presence_problems(
            "fix(x): y", "body", ["CHANGELOG.md"], RELEASED_WITH_42, 42
        )
        != []
    )


def test_changelog_has_entry_is_pure() -> None:
    assert mod.changelog_has_entry(UNRELEASED_WITH_42, 42) is True
    assert mod.changelog_has_entry(UNRELEASED, 42) is False
    assert mod.changelog_has_entry(RELEASED_WITH_42, 42) is False
    assert mod.changelog_has_entry("no headings", 42) is False


def test_changelog_has_entry_stops_at_the_next_version_heading() -> None:
    # A number in a released section never counts, and a number in Unreleased
    # still counts when a released version follows it: the scan stops at the
    # next `## [Version]` heading.
    assert mod.changelog_has_entry(UNRELEASED_AND_RELEASED, 42) is True
    assert mod.changelog_has_entry(UNRELEASED_AND_RELEASED, 41) is False


def test_the_message_names_its_own_entry() -> None:
    [problem] = mod.presence_problems(
        "fix(x): y", "body", ["CHANGELOG.md"], UNRELEASED, 42
    )
    assert "#42" in problem and "Unreleased" in problem


def test_main_degrades_when_changelog_is_unreadable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # The checkout has no CHANGELOG.md (or it is unreadable): the entry check
    # must not fail the job on an unreadable checkout, it degrades to the
    # file-touch proxy. Covers the except OSError branch.
    event = tmp_path / "event.json"
    event.write_text(
        '{"pull_request": {"title": "feat(x): y", "body": "plain", "number": 42}}',
        encoding="utf-8",
    )
    env = {"GITHUB_EVENT_PATH": str(event), "GITHUB_BASE_REF": "main"}
    monkeypatch.chdir(tmp_path)
    assert mod.main(env, lambda base: ["CHANGELOG.md"]) == 0


def test_main_enforces_its_own_entry_when_the_number_is_known(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # The CI content path: the PR head's CHANGELOG.md carries the PR's own
    # number. A number present in Unreleased passes; one absent is a problem
    # even though the file is touched. The changelog mirrors the real shape
    # (a released version follows Unreleased) so the section scan stops at the
    # version heading.
    (tmp_path / "CHANGELOG.md").write_text(UNRELEASED_AND_RELEASED, encoding="utf-8")
    event = tmp_path / "event.json"
    env = {"GITHUB_EVENT_PATH": str(event), "GITHUB_BASE_REF": "main"}
    monkeypatch.chdir(tmp_path)

    event.write_text(
        '{"pull_request": {"title": "feat(x): y", "body": "plain", "number": 42}}',
        encoding="utf-8",
    )
    assert mod.main(env, lambda base: ["CHANGELOG.md"]) == 0

    event.write_text(
        '{"pull_request": {"title": "feat(x): y", "body": "plain", "number": 999}}',
        encoding="utf-8",
    )
    assert mod.main(env, lambda base: ["CHANGELOG.md"]) == 1
