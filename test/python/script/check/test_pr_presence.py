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
