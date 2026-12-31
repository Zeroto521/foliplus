#!/usr/bin/env python3
"""Decide whether a feat/fix PR declares its user-visible change.

A feat/fix PR must carry its own `[#N]` entry in the CHANGELOG.md Unreleased
section, or say in its body that the change has no user-visible effect.
presence_problems is the pure rule; main() wires it to a pull_request event so
the CI step fails a PR that declares neither.

The rule lives in PR_POLICY_RULES (title prefix -> requirement) so a new
policy word is one table edit, and the entry check is a pure function over the
changelog text so the RED controls can inject. The Unreleased-section scoping
mirrors the repo changelog rule: only the Unreleased section is edited per PR,
so an entry in a released section does not count as a declaration.
"""

import json
import os
import re
import subprocess
import sys
from collections.abc import Callable, Mapping
from pathlib import Path

NO_USER_VISIBLE = "no user-visible change"

# ── The one policy table: title prefix -> whether the change is user-visible
# and therefore must be declared in CHANGELOG.md. `feat`/`fix` carry a user
# visible change; docs/test/refactor/chore/style/ci/build and every other
# prefix are exempt and never require an entry.
PR_POLICY_RULES: dict[str, bool] = {
    "feat": True,
    "fix": True,
}

UNRELEASED_RE = re.compile(r"^##\s+\[Unreleased\]", re.M)
ENTRY_LABEL_RE = re.compile(r"\[#(\d+)\]")


def _requires_changelog(subject: str) -> bool:
    """Whether a PR title prefix demands a CHANGELOG entry."""
    return any(
        subject.startswith(prefix) and requires
        for prefix, requires in PR_POLICY_RULES.items()
    )


def changelog_has_entry(text: str, pr_number: int) -> bool:
    """Whether the CHANGELOG.md Unreleased section carries this PR's number."""
    head = UNRELEASED_RE.search(text)
    if head is None:
        return False
    rest = text[head.end() :]
    # The Unreleased section runs to the next `## [Version]` heading (or EOF).
    next_heading = re.search(r"^##\s+\[", rest, re.M)
    section = rest if next_heading is None else rest[: next_heading.start()]
    return pr_number in {int(n) for n in ENTRY_LABEL_RE.findall(section)}


def presence_problems(
    subject: str,
    body: str,
    changed_paths: list[str],
    changelog_text: str | None = None,
    pr_number: int | None = None,
) -> list[str]:
    """Problems for one PR; empty means the change is declared.

    When both ``changelog_text`` and ``pr_number`` are given (the CI path) the
    entry is checked directly: the PR must add its own ``[#N]`` in Unreleased,
    not merely touch the file. Without them (a pure call-site) the check falls
    back to the historical file-touch proxy so the rule stays usable standalone.
    """
    if not _requires_changelog(subject):
        return []
    if NO_USER_VISIBLE in body.lower():
        return []
    if changelog_text is not None and pr_number is not None:
        if changelog_has_entry(changelog_text, pr_number):
            return []
        return [
            "a feat/fix PR must add an entry carrying its own "
            f"#{pr_number} in the CHANGELOG.md Unreleased section or declare "
            f'"{NO_USER_VISIBLE}" in its body'
        ]
    if "CHANGELOG.md" in changed_paths:
        return []
    return [
        "a feat/fix PR must change CHANGELOG.md or declare "
        f'"{NO_USER_VISIBLE}" in its body'
    ]


def git_changed_paths(base: str) -> list[str]:
    """Paths this branch changes against origin/<base>."""
    out = subprocess.run(
        ["git", "diff", "--name-only", f"origin/{base}...HEAD"],
        check=True,
        capture_output=True,
        text=True,
    ).stdout
    return [line for line in out.splitlines() if line]


def main(
    environ: Mapping[str, str] | None = None,
    changed_paths: Callable[[str], list[str]] | None = None,
) -> int:
    """Check the pull_request event; 0 when declared or not a PR event."""
    env = os.environ if environ is None else environ
    event_path = env.get("GITHUB_EVENT_PATH", "")
    base = env.get("GITHUB_BASE_REF", "")
    if not event_path or not base:
        print("pr_presence: not a pull_request event; nothing to check")
        return 0
    payload = json.loads(Path(event_path).read_text(encoding="utf-8"))
    pr = payload.get("pull_request") or {}
    paths = (changed_paths or git_changed_paths)(base)
    # The entry check needs the PR head's CHANGELOG.md (the checkout is the PR
    # head) and the PR's own number; either missing degrades to the file-touch
    # proxy rather than failing on an unreadable checkout.
    changelog_text: str | None = None
    try:
        changelog_text = Path("CHANGELOG.md").read_text(encoding="utf-8")
    except OSError:
        changelog_text = None
    problems = presence_problems(
        pr.get("title", ""),
        pr.get("body") or "",
        paths,
        changelog_text,
        pr.get("number"),
    )
    for problem in problems:
        print(f"pr_presence: {problem}")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
