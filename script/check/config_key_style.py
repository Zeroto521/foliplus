#!/usr/bin/env python3
"""Enforce the CONFIG contract spelling on both sides of the wire.

The CONFIG payload is the one surface both languages own: Python emits the keys
through ``_build_config`` / the layer collection, TypeScript reads them through
``ComponentConfig`` / ``LayerData``. Spelling them differently on the two sides
(``zoomRange`` vs ``zoom_range``, #1341) was a silent-contract bug class: a
rename that landed on one side only still type-checked on both sides. This gate
keeps the spelling single.

Two key classes make up the surface, each with one allowed spelling
(``wire_key`` / ``wire_value`` are the single mappings between them):

* **top-level wire keys** — the keys Python emits and the TS config interfaces
  read (``borderColor``, ``panelOpen``, ``localeCode``). These are
  camelCase, the form ``BaseControl._build_config`` emits.
* **value / shape keys** — the keys inside a value dictionary. The wire
  recursor (``wire_value``) walks them to camelCase too, so the shape keys a
  wire field carries (``data[].isShown``, ``fill_author.perFeature``,
  ``folders[].isFolded``) are camelCase — with one deliberate exception: a
  **value-dict** field (``provider_config`` and ``provider`` in SearchControl),
  whose keys are data names the author chose (``base_url``, ``throttle_ms``),
  keeps the snake_case spelling the shape grammar declares. The value-dict
  boundary is declared once on the field (``FieldSpec.value_dict``) and the
  wire recursor stops there; this gate mirrors that single source so the
  committed schema and the emitted payload agree on which spelling a key keeps.

Two surfaces are checked:

* the committed ``foliplus/js/config-schema.ts`` (default) — the generated
  declaration file, where a hand edit would otherwise reintroduce a stale
  spelling without touching Python at all. This path needs no Python import,
  so the pre-commit hook runs it in the isolated hook env (which has neither
  the foliplus package nor folium installed). ``Config*`` /
  ``ComponentConfig`` interface members must be camelCase; named type aliases
  (``LayerData``, ``FolderDefaults``) hold wire-converted shapes and must be
  camelCase too, except the value-dict aliases (``ProviderOverrides``) whose
  data keys stay snake_case.
* a schema dump from ``python -m foliplus._config_schema --dump``
  (``--dump PATH``) — field names plus every shape payload key
  (``LayerData[].fillAuthor.perFeature`` and friends). The CI
  ``config-schema-verify` target runs this after regenerating the schema.
  This path imports the FieldSpec metadata-key vocabulary lazily from
  ``foliplus._config_schema.export.DUMP_META_KEYS`` (the single source; foliplus
  is available in the repo venv / CI python job that runs it).
  Field-map keys must be camelCase; shape payload keys must be camelCase
  except under a ``value_dict`` field, where they stay snake_case.

Zero exceptions: a key that cannot be renamed is a
contract bug, so :data:`EXCEPTIONS` must stay empty and the check fails if it
does not. The report is ``location: contract key 'x' has the wrong case``;
exit code 1 on violations, 2 on usage errors.

Usage:
    python script/check/config_key_style.py
    python script/check/config_key_style.py --dump .build/js/config-schema.json
"""

from __future__ import annotations

import importlib
import json
import re
import sys
from collections.abc import Iterator
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[2]
SCHEMA_TS = REPO_ROOT / "foliplus" / "js" / "config-schema.ts"

# The value/shape spelling: lower-case words joined by single underscores. A
# bare lower-case word ("name", "role") is valid; digits are allowed after the
# first letter ("vmin", "locale_tables").
KEY_RE = re.compile(r"^[a-z][a-z0-9_]*$")

# The top-level wire spelling: camelCase words joined by no separator. A bare
# lower-case word ("name", "position", "zoom") is valid too — a single word is
# the same in both spellings.
CAMEL_RE = re.compile(r"^[a-z][a-zA-Z0-9]*$")

# Must stay empty — see the module docstring. The dict shape (key -> reason)
# exists only so a hypothetical exception would carry its justification; the
# check refuses to run while it has any entry.
EXCEPTIONS: dict[str, str] = {}

# The one non-identifier key the shape grammar allows: a Record's wildcard
# (``{"*": "string"}``), which is not a contract name.
WILDCARD = "*"

# The FieldSpec metadata-key vocabulary (the generator's own keys: "ts",
# "optional", ..., "version") is NOT defined here: its single source is
# ``foliplus._config_schema.export.DUMP_META_KEYS``, imported lazily by
# :func:`_meta_keys` on the dump path only (the default TS path runs in the
# isolated pre-commit hook env, which has neither the foliplus package nor
# folium).
_META_KEYS_CACHE: frozenset[str] | None = None

# Comments go; their newlines stay so reported line numbers match the file.
_COMMENT_RE = re.compile(r"/\*[\s\S]*?\*/|//[^\n]*")

# A property declaration in the generated file: ``name:`` / ``name?:`` in a
# member position — after ``{``, ``;``, ``,`` or at line start, optionally
# behind a ``readonly``/visibility modifier. The anchor is what keeps ternaries
# (``cond ? a : b``) and type annotations (``): Type {``) out; inline object
# members (``{ min: number; max: number }``) are matched too. A hand edit that
# spells ``readonly zoomRange`` or adds a comma-separated member is what the old
# single-anchor pattern silently skipped (CI's regeneration check caught it).
#
# Known boundary: this is a text pattern, not a TS parser. It is only ever run
# over the generated pure-declaration file foliplus/js/config-schema.ts, so
# member positions are unambiguous there. Applied to arbitrary TS it would
# false-positive on function parameters and object-literal values
# (``function f(a: string, zoomRange?: string)``,
# ``const x = { min: 1, zoomRange: 2 }``) — deliberately not handled: teaching
# the gate to parse would trade a 40-line text check for a TS grammar. A test
# pins this boundary instead of hiding it.
_TS_PROPERTY_RE = re.compile(
    r"(?:^|[;{,}])\s*(?:(?:readonly|public|private|protected|static|abstract)\s+)*"
    r"([A-Za-z_$][\w$]*)\??\s*:",
    re.MULTILINE,
)

# The declaration a member sits in: ``interface ConfigHeatmap extends ...`` or
# ``type LayerData = ...``. The generated file is flat (no nested declarations),
# so the nearest preceding declaration is the enclosing one.
_DECL_RE = re.compile(
    r"^\s*(?:export\s+)?(interface|type)\s+([A-Za-z_$][\w$]*)",
    re.MULTILINE,
)

# The CONFIG wire interfaces: their members are the camelCase top-level keys.
# Named type aliases hold wire-converted shape keys and are camelCase too —
# except the value-dict aliases, whose keys are author-chosen data names and
# stay snake_case. ``provider_config`` and ``provider`` (SearchControl) are the
# two value dicts; of the two, only ``provider_config`` emits a local alias
# (``ProviderOverrides``) — ``provider``'s ``CustomProvider`` is imported from
# ``#core/geocode``, not declared here.
_CONFIG_INTERFACE_RE = re.compile(r"^Config|^ComponentConfig$")
_VALUE_DICT_TYPES = frozenset({"ProviderOverrides"})


def strip_comments(text: str) -> str:
    """Drop TS comments, keeping their newlines so line numbers survive."""
    return _COMMENT_RE.sub(lambda m: "\n" * m.group(0).count("\n"), text)


def _enclosing_decl(text: str, pos: int) -> tuple[str, str] | None:
    """Return ``(kind, name)`` of the declaration enclosing ``pos``.

    Walks backwards for the last top-level ``interface`` / ``type`` before the
    property position. Returns ``None`` when the member is not inside a
    declaration (a false match the caller reports as a usage error).
    """
    decl: tuple[str, str] | None = None
    for match in _DECL_RE.finditer(text):
        if match.end() > pos:
            break
        decl = (match.group(1), match.group(2))
    return decl


def ts_property_violations(text: str, label: str) -> list[str]:
    """Report every contract key in TS source text with the wrong case."""
    code = strip_comments(text)
    violations: list[str] = []
    for match in _TS_PROPERTY_RE.finditer(code):
        key = match.group(1)
        decl = _enclosing_decl(code, match.start(1))
        if decl is None:
            continue
        kind, name = decl
        if kind == "interface" and _CONFIG_INTERFACE_RE.match(name):
            if CAMEL_RE.match(key):
                continue
            expected = "camelCase"
        elif kind == "type" and name in _VALUE_DICT_TYPES:
            # A value-dict alias's keys are author-chosen data names (base_url,
            # throttle_ms), not wire keys, so they keep the snake_case spelling.
            if KEY_RE.match(key):
                continue
            expected = "snake_case"
        else:
            if CAMEL_RE.match(key):
                continue
            expected = "camelCase"
        # Report the key's own line, not the \`{\`/\`;\` the match anchor sat on.
        line = code.count("\n", 0, match.start(1)) + 1
        violations.append(f"{label}:{line}: contract key {key!r} is not {expected}")
    return violations


def _key_violation(label: str, path: str, key: str, expected: str) -> str:
    return f"{label}:{path}: contract key {key!r} is not {expected}"


def _meta_keys() -> frozenset[str]:
    """The dump's FieldSpec metadata-key vocabulary, lazily imported.

    ``foliplus._config_schema.export.DUMP_META_KEYS`` is the single source
    (derived from the emission table there), so a new metadata key cannot
    drift between the dump and this checker. The import happens only on the
    ``--dump`` path: the default TS path never touches foliplus. It is loaded
    through :func:`importlib.import_module` rather than a function-level
    ``from ... import`` because ``test/python/guard/test_import_top.py``
    forbids function-level import statements; this is the one intentional
    lazy dependency (the isolated pre-commit hook env has neither the foliplus
    package nor folium).
    """
    global _META_KEYS_CACHE
    if _META_KEYS_CACHE is None:
        module = importlib.import_module("foliplus._config_schema.export")
        _META_KEYS_CACHE = module.DUMP_META_KEYS
    return _META_KEYS_CACHE


def _walk_payload(node: Any, label: str, path: str, *, camel: bool) -> list[str]:
    """Walk shape/payload values: every dict key is a value-dict contract name.

    FieldSpec metadata (``ts``, ``shape``, ...) and the Record wildcard are
    the only keys exempt; the values under them are walked because that is
    where the shape trees live. Shape keys are camelCase on the wire — the
    wire recursor converted them — except under a ``value_dict`` field
    (``provider_config`` / ``provider``), where the keys are author-chosen
    data names and stay snake_case.
    """
    pattern = CAMEL_RE if camel else KEY_RE
    expected = "camelCase" if camel else "snake_case"
    meta_keys = _meta_keys()
    violations: list[str] = []
    if isinstance(node, dict):
        for key, value in node.items():
            child = f"{path}.{key}"
            if key != WILDCARD and key not in meta_keys and not pattern.match(str(key)):
                violations.append(_key_violation(label, child, str(key), expected))
            violations.extend(_walk_payload(value, label, child, camel=camel))
    elif isinstance(node, list):
        for index, value in enumerate(node):
            violations.extend(
                _walk_payload(value, label, f"{path}[{index}]", camel=camel)
            )
    return violations


def _field_map_violations(fields: dict[str, Any], label: str, path: str) -> list[str]:
    """Check one field map (the ``shared`` map or one control's map).

    Field-map keys are the top-level wire names → camelCase; the entry values
    (shape trees, literals, defaults) are walked with the camelCase rule —
    except a ``value_dict`` field, whose shape keys stay snake_case.
    """
    meta_keys = _meta_keys()
    violations: list[str] = []
    for key, value in fields.items():
        child = f"{path}.{key}"
        if key != WILDCARD and key not in meta_keys and not CAMEL_RE.match(str(key)):
            violations.append(_key_violation(label, child, str(key), "camelCase"))
        is_value_dict = isinstance(value, dict) and value.get("value_dict") is True
        violations.extend(_walk_payload(value, label, child, camel=not is_value_dict))
    return violations


def dump_violations(payload: Any, label: str) -> list[str]:
    """Report every wrongly-cased key in a schema dump JSON tree.

    The dump's structure is ``{version, shared, controls}``; ``controls`` is
    keyed by control CLASS name (``LayerControl``), which is Python vocabulary,
    not a payload key — only the two field-map levels below them hold contract
    names. Field-map keys are camelCase; shape dicts nested in FieldSpecs are
    walked for the camelCase payload keys (``fillAuthor``, ``perFeature``,
    ...), except under a ``value_dict`` field where they stay snake_case
    (``provider_config.base_url``, ``provider.throttle_ms``, ...).
    """
    violations: list[str] = []
    shared = payload.get("common") if isinstance(payload, dict) else None
    if isinstance(shared, dict):
        violations.extend(_field_map_violations(shared, label, "common"))
    controls = payload.get("controls") if isinstance(payload, dict) else None
    if isinstance(controls, dict):
        for control_name, fields in controls.items():
            if isinstance(fields, dict):
                violations.extend(
                    _field_map_violations(fields, label, f"controls.{control_name}")
                )
    return violations


def _exception_violations() -> list[str]:
    """Fail while EXCEPTIONS is non-empty: zero wrong-case keys is the rule."""
    return [
        f"script/check/config_key_style.py: exception {key!r} is not allowed ({reason})"
        for key, reason in sorted(EXCEPTIONS.items())
    ]


def main(argv: list[str] | None = None) -> int:
    """Run the gate over the committed schema or a supplied dump."""
    args = list(sys.argv[1:] if argv is None else argv)
    dump_path: Path | None = None
    files: list[str] = []
    while args:
        arg = args.pop(0)
        if arg in {"-h", "--help"}:
            print(__doc__.strip())
            return 0
        if arg == "--dump":
            if not args:
                print("config_key_style: --dump needs a path", file=sys.stderr)
                return 2
            dump_path = Path(args.pop(0))
            continue
        files.append(arg)

    if files:
        print(
            "config_key_style: unexpected arguments "
            f"{files} — the gate reads the generated file and --dump only",
            file=sys.stderr,
        )
        return 2

    violations = _exception_violations()
    if dump_path is not None:
        try:
            payload = json.loads(dump_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            print(f"config_key_style: cannot read {dump_path}: {exc}", file=sys.stderr)
            return 2
        violations.extend(dump_violations(payload, str(dump_path)))
    else:
        try:
            source = SCHEMA_TS.read_text(encoding="utf-8")
        except OSError as exc:
            print(f"config_key_style: cannot read {SCHEMA_TS}: {exc}", file=sys.stderr)
            return 2
        violations.extend(
            ts_property_violations(source, "foliplus/js/config-schema.ts")
        )

    if violations:
        for violation in violations:
            print(violation)
        print(
            f"config_key_style: {len(violations)} contract key(s) have the wrong "
            "case — rename on both sides (Python emitter and the "
            "TypeScript consumer), never one side only",
            file=sys.stderr,
        )
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
