#!/usr/bin/env python3
"""Decide whether a feat/fix PR declares its user-visible change.

A feat/fix PR must either touch CHANGELOG.md or say in its body that the change
has no user-visible effect. presence_problems is the pure rule; main() wires it
to a pull_request event so the CI step fails a PR that declares neither.
"""

import json
import os
import subprocess
import sys
from collections.abc import Callable, Mapping
from pathlib import Path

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
    problems = presence_problems(pr.get("title", ""), pr.get("body") or "", paths)
    for problem in problems:
        print(f"pr_presence: {problem}")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
