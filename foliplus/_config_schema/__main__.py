"""CLI: dump the CONFIG schema JSON (python -m foliplus._config_schema)."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from .export import schema_to_json


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="foliplus._config_schema",
        description="Dump the CONFIG schema as JSON for pytest and manual regeneration.",
    )
    parser.add_argument(
        "--dump",
        action="store_true",
        help="Print the schema JSON to stdout (default when --out is omitted).",
    )
    parser.add_argument(
        "--out",
        metavar="PATH",
        help="Write the schema JSON to PATH instead of stdout.",
    )
    parser.add_argument(
        "--check",
        metavar="PATH",
        help="Fail when the published copy at PATH differs from the generated schema.",
    )
    args = parser.parse_args(argv)
    text = schema_to_json()
    if args.check:
        # Parsed, not byte, comparison: a Windows checkout may hold CRLF and
        # key order is not part of the contract (schema_to_json keeps insertion
        # order, json.loads ignores it).
        published = json.loads(Path(args.check).read_text(encoding="utf-8"))
        if published != json.loads(text):
            sys.stderr.write(
                f"config schema drift: {args.check} differs from the generated schema; "
                f"run python -m foliplus._config_schema --out {args.check}\n"
            )
            return 1
        return 0
    if args.out:
        # newline="\n" keeps the tracked copy LF on every platform.
        Path(args.out).write_text(text, encoding="utf-8", newline="\n")
        return 0
    sys.stdout.write(text)
    return 0


if __name__ == "__main__":  # pragma: no cover - entry point
    raise SystemExit(main())
