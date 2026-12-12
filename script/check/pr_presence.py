"""Decide whether a feat/fix PR declares its user-visible change.

A feat/fix PR must either touch CHANGELOG.md or say in its body that the change
has no user-visible effect. This module is the pure half: CI passes the PR
subject, body and changed paths, so the rule is testable without network access.
"""

NO_USER_VISIBLE = "no user-visible change"


def presence_problems(subject: str, body: str, changed_paths: list[str]) -> list[str]:
    """Problems for one PR; empty means the change is declared."""
    if not subject.startswith(("feat", "fix")):
        return []
    if "CHANGELOG.md" in changed_paths:
        return []
    if NO_USER_VISIBLE in body.lower():
        return []
    return [
        "a feat/fix PR must change CHANGELOG.md or declare "
        f'"{NO_USER_VISIBLE}" in its body'
    ]
