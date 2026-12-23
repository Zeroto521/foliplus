"""
Localization support for foliplus UI components.

Provides language-specific string tables for all frontend UI text. Controls select a
table by passing ``locale=`` to their constructor — the resolved config is serialised
into the JS ``CONFIG`` by :class:`foliplus.BaseControl`.

Usage
-----
.. code-block:: python

    >>> from foliplus import HeatmapControl

    # String input (recommended)
    >>> HeatmapControl(locale="zh")
    >>> HeatmapControl(locale="en")

    # Load from external JSON
    >>> from foliplus.locale import LocaleConfig
    >>> HeatmapControl(locale=LocaleConfig.from_json("my_locale.json"))
"""

from __future__ import annotations

from dataclasses import dataclass, field
from functools import lru_cache
from json import dumps, loads
from pathlib import Path

# ===========================================================================
# Locale directory — used to locate built-in JSON locale files
# ===========================================================================
_LOCALE_DIR = Path(__file__).parent


# ===========================================================================
# Locale table loading
# ===========================================================================
def _language_of(path: Path) -> str:
    """The language a built-in table declares: the last filename segment.

    ``common.en.json`` -> ``en``, ``HeatmapControl.zh.json`` -> ``zh``. The
    filename is the one source of a built-in table's language: the
    ``locale.name`` / ``locale.code`` header lives only in the common tables
    (it is the language identity shared by every component), so no component
    table repeats it. A custom table from :meth:`LocaleConfig.from_json` is
    different - it is external data with no filename convention, so it keeps
    carrying ``locale.code``.
    """
    return path.stem.rsplit(".", 1)[-1]


def _locale_signature() -> tuple[str, tuple[tuple[str, int, int], ...]]:
    """Cheap fingerprint of the locale directory for process-wide caches.

    Uses file size + mtime rather than reading every table again. A staged or
    edited locale directory therefore changes the cache key without any caller
    having to clear a cache by hand.
    """
    stamps = []
    for path in sorted(_LOCALE_DIR.glob("*.json")):
        try:
            stat = path.stat()
        except OSError:
            continue
        stamps.append((path.name, stat.st_size, stat.st_mtime_ns))
    return (str(_LOCALE_DIR.resolve()), tuple(stamps))


@lru_cache(maxsize=8)
def _load_tables_cached(
    pattern: str, signature: tuple[str, tuple[tuple[str, int, int], ...]]
) -> dict[str, dict[str, str]]:
    """Load locale tables matching a glob pattern (cache implementation)."""
    tables: dict[str, dict[str, str]] = {}
    for path in sorted(_LOCALE_DIR.glob(pattern)):
        table: dict[str, str] = loads(path.read_text(encoding="utf-8"))
        tables[_language_of(path)] = table
    return tables


def _load_tables(pattern: str) -> dict[str, dict[str, str]]:
    """Load locale tables matching a glob pattern, keyed by directory bytes.

    ``pattern`` is unchanged in the public surface; the locale fingerprint is
    an internal key argument so an in-process locale edit is visible on the
    next call. Returns a dict mapping language code → string table for the
    files matching ``pattern`` (the code is the filename's last segment, see
    :func:`_language_of`).

    ``common.*.json`` is read with this function to fill
    ``window.foliplus.localeTables``; :func:`_load_component_tables` builds the
    per-component payload. The browser picks a language at runtime regardless
    of the Python-side ``locale`` parameter.
    """
    return _load_tables_cached(pattern, _locale_signature())


@lru_cache(maxsize=8)
def _load_component_tables_cached(
    signature: tuple[str, tuple[tuple[str, int, int], ...]],
) -> dict[str, dict[str, dict[str, str]]]:
    """Load all per-component locale tables (cache implementation)."""
    result: dict[str, dict[str, dict[str, str]]] = {}
    for path in sorted(_LOCALE_DIR.glob("*.json")):
        stem = path.stem
        if "." not in stem:
            continue
        comp = stem.split(".")[0]
        if comp == "common":
            continue
        code = _language_of(path)
        if not code:
            continue
        table: dict[str, str] = loads(path.read_text(encoding="utf-8"))
        result.setdefault(comp, {})[code] = table
    return result


def _trim_langs(
    langs: dict[str, dict[str, str]], locale_code: str
) -> dict[str, dict[str, str]]:
    """Keep one language: the explicit code, else en, else the whole table.

    The last fallback matters: a component without the requested language and
    without en must not silently disappear from the page.
    """
    if locale_code in langs:
        return {locale_code: langs[locale_code]}
    if "en" in langs:
        return {"en": langs["en"]}
    return langs


def _load_component_tables(
    locale_code: str | None = None,
) -> dict[str, dict[str, dict[str, str]]]:
    """Load per-component tables, grouped by component and language.

    Injected once per map as ``window.foliplus.componentTables`` so the
    browser can pick a language at runtime regardless of the Python locale.

    ``locale_code`` is an explicit opt-in filter for a caller that already
    decided the language: only that table is kept, and a component without it
    falls back to en. ``None`` (the default) keeps every language, so the
    injected payload is unchanged.
    """
    tables = _load_component_tables_cached(_locale_signature())
    if locale_code is None:
        return tables
    filtered: dict[str, dict[str, dict[str, str]]] = {}
    for name, langs in tables.items():
        trimmed = _trim_langs(langs, locale_code)
        if trimmed:
            filtered[name] = trimmed
    return filtered


def resolve_locale(locale: str | LocaleConfig | None, component: str) -> LocaleConfig:
    """Normalize a ``locale`` parameter to a :class:`LocaleConfig` instance.

    Parameters
    ----------
    locale : str or LocaleConfig or None
        Language code (``"en"``, ``"zh"``) or a :class:`LocaleConfig` instance.
        ``None`` yields an empty (auto-detect) config.
    component : str
        Component name used to load the per-component tables.

    Returns
    -------
    LocaleConfig

    Raises
    ------
    ValueError
        If ``locale`` is a string not available for the component.
    """
    if locale is None:
        return LocaleConfig(language="")
    if isinstance(locale, str):
        tables = _load_tables(f"{component}.*.json")
        if locale not in tables:
            raise ValueError(
                f"unsupported locale {locale!r} for {component}; "
                f"available: {list(tables)}"
            )
        # The table carries no locale.code header (only common does), so the
        # requested language is the config's language: `.code` then answers the
        # language even though the component table does not repeat it.
        obj = LocaleConfig(language=locale)
        obj._strings = dict(tables[locale])
        return obj

    if isinstance(locale, LocaleConfig):
        return locale
    raise TypeError(
        f"locale must be a str, LocaleConfig, or None, got {type(locale).__name__!s}"
    )


# ===========================================================================
# Public helpers
# ===========================================================================
@dataclass
class LocaleConfig:
    """Locale configuration for a control instance.

    Stores a language code and a custom string table. The ``language`` argument only
    records the code — it does **not** load the built-in string table, so a bare
    ``LocaleConfig("zh")`` carries no strings. At render time a stringless config means
    "auto-detect at runtime": the control ships the built-in tables and lets the browser
    pick the language. Pass a ``str`` code (``HeatmapControl(locale="zh")``) for a
    built-in language, or :meth:`from_json` for a custom one — only then do translated
    strings actually reach the page.

    A custom table need not be complete: keys it omits fall back to the built-in
    translation for that language (English when the language itself is new), so
    ``{"locale.code": "ja", "HeatmapControl.title": "こんにちは"}`` overrides one label
    while the other 27 keep their built-in strings.

    Parameters
    ----------
    language : str, default "en"
        Language code, e.g. ``"en"``, ``"zh"``. Custom codes such as ``"fr"`` are
        accepted as-is; without strings from :meth:`from_json` they select no table,
        so the control falls back to the browser's language at runtime.

    Examples
    --------
    >>> from foliplus import HeatmapControl
    >>> HeatmapControl(locale="zh")
    >>> HeatmapControl(locale=LocaleConfig.from_json("my_locale.json"))
    """

    language: str = "en"
    _strings: dict[str, str] = field(default_factory=dict, init=False, repr=False)

    @classmethod
    def from_json(cls, path: str | Path) -> LocaleConfig:
        """Load locale strings from an external JSON file.

        The file must contain a flat dictionary of ``key: "translated text"`` entries,
        plus a ``locale.code`` key that identifies the language.

        A missing ``locale.code`` raises rather than defaulting to ``"en"``, because
        shipping translated strings under an English code is the same defect class as
        the silent-fallback bug this module exists to fix. Non-string values are
        rejected for the same reason: :meth:`get` promises ``str``.

        Parameters
        ----------
        path : str or Path
            Path to a ``.json`` file.

        Returns
        -------
        LocaleConfig

        Raises
        ------
        ValueError
            If the file is not ``.json``, its root is not an object, it has no
            ``locale.code``, or any value is not a string.

        Examples
        --------
        >>> LocaleConfig.from_json("locales/ja.json")
        """
        if (path := Path(path)).suffix != ".json":
            raise ValueError(
                f"only .json locale files are supported, got '{path.suffix}'"
            )
        raw: object = loads(path.read_text(encoding="utf-8"))
        if not isinstance(raw, dict):
            raise ValueError(
                f"locale file must contain a JSON object, got "
                f"{type(raw).__name__!s}: {path}"
            )
        if not isinstance(raw.get("locale.code"), str):
            raise ValueError(
                f"locale file must contain a 'locale.code' string, got "
                f"{raw.get('locale.code')!r}: {path}"
            )
        bad = {k: v for k, v in raw.items() if not isinstance(v, str)}
        if bad:
            raise ValueError(
                f"locale values must all be strings, got non-string entries: "
                f"{sorted(bad)}: {path}"
            )
        obj = cls(language=raw["locale.code"])
        obj._strings = dict(raw)
        return obj

    def to_json(self, path: str | Path) -> None:
        """Export the current string table to a JSON file.

        Always writes ``locale.code`` so the file round-trips through
        :meth:`from_json`. A bare ``LocaleConfig("zh")`` has no strings and therefore
        no table to export; raising here keeps that from writing a ``{}`` that would
        reload as English.
        """
        if not self._strings:
            raise ValueError(
                f"{type(self).__name__!s} has no strings to export — resolve_locale() "
                f"or from_json() returns a table, the constructor does not"
            )
        out = dict(self._strings)
        out["locale.code"] = self.code
        Path(path).write_text(
            dumps(out, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )

    def get(self, key: str, default: str | None = None) -> str:
        """Look up a localized string by key, falling back to the key itself.

        An explicit ``default=""`` is honored (an empty translation is valid),
        so the key fallback only applies when ``default`` is ``None``.
        """
        if default is not None:
            return self._strings.get(key, default)
        return self._strings.get(key, key)

    @property
    def code(self) -> str:
        return self._strings.get("locale.code", self.language)
