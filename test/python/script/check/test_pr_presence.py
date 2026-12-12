import sys
from pathlib import Path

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
