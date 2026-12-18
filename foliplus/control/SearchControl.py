from __future__ import annotations

from collections.abc import Mapping
from typing import Annotated, Literal, TypedDict, get_args

from foliplus._config_schema import FieldSpec
from foliplus._config_schema.normalizer import NormalizerSpec, validate_normalizer
from foliplus._typing import ControlPosition, Zoom
from foliplus._validate import validate
from foliplus.BaseControl import PANEL_OPEN_DEFAULT, BaseControl
from foliplus.locale import LocaleConfig

MODE = Literal["coord", "addr"]
# Single source of truth: the Literal drives both the annotation (static
# checks) and the runtime allowlist below.
ProviderId = Literal["nominatim", "photon", "pelias"]
PROVIDER_IDS = get_args(ProviderId)


class ProviderEndpoint(TypedDict):
    """One geocode endpoint template: ``url`` plus query ``params``."""

    url: str
    params: Mapping[str, object]


class ProviderConfig(TypedDict, total=False):
    """Overrides allowed for a built-in string provider."""

    base_url: str
    throttle_ms: int
    headers: Mapping[str, str]


class _CustomProviderRequired(TypedDict):
    id: str


class CustomProvider(_CustomProviderRequired, total=False):
    """Declarative custom geocode provider (serialized to the JS runtime).

    ``id`` is required at runtime (enforced in ``__init__``); the remaining
    keys are optional endpoint templates and tuning knobs.
    """

    base_url: str
    throttle_ms: int
    headers: Mapping[str, str]
    suggest: ProviderEndpoint
    search: ProviderEndpoint
    reverse: ProviderEndpoint
    normalize: NormalizerSpec


# Shape descriptor for the emitted ``ProviderConfig`` alias — the single
# source for the declarative custom-provider config that
# ``providerFromConfig()`` consumes. The ``"*"`` key marks a
# ``Record<string, V>``; ``(X, "?")`` marks an optional field.
# ``ProviderEndpoint`` (``suggest`` / ``search`` / ``reverse``) is inlined
# to keep the descriptor flat. ``params`` is the primitive union
# ``("string", "number")``: ``withParams()`` accepts both, so narrowing it to
# strings would reject a numeric value the runtime already handles.
_PROVIDER_CONFIG_SHAPE = {
    "id": "string",
    "base_url": ("string", "?"),
    "throttle_ms": ("number", "?"),
    "headers": ({"*": "string"}, "?"),
    "suggest": (
        {
            "url": "string",
            "params": ({"*": ("string", "number")}, "?"),
        },
        "?",
    ),
    "search": (
        {
            "url": "string",
            "params": ({"*": ("string", "number")}, "?"),
        },
        "?",
    ),
    "reverse": (
        {
            "url": "string",
            "params": ({"*": ("string", "number")}, "?"),
        },
        "?",
    ),
    "normalize": ("NormalizerSpec", "?"),
}


class SearchControl(BaseControl):
    """Coordinate and address search with a pluggable geocode provider.

    - 📍 **Coordinate search**: enter a coordinate like `longitude, latitude` to fly to
      and place a marker.
    - 🌐 **Address search**: enter a keyword and geocode via the configured provider.

    The geocode provider is pluggable. Built-in providers are:

    +-----------------+---------------+-------------------+
    | id              | Provider      | Notes             |
    +=================+===============+===================+
    | ``nominatim``   | OpenStreetMap | Default provider. |
    +-----------------+---------------+-------------------+
    | ``photon``      | komoot        |                   |
    +-----------------+---------------+-------------------+
    | ``pelias``      | Pelias        |                   |
    +-----------------+---------------+-------------------+

    Pass a dict to define a custom provider (see below).

    Shortcuts
    ---------
    Focus a layer row by clicking it, then use:

    +-----------+-----------------------------------------------+
    | Key       | Action                                        |
    +===========+===============================================+
    | Escape    | Close the search panel or dismiss suggestions |
    +-----------+-----------------------------------------------+
    | ArrowDown | Move to the next suggestion                   |
    +-----------+-----------------------------------------------+
    | ArrowUp   | Move to the previous suggestion               |
    +-----------+-----------------------------------------------+

    Parameters
    ----------
    position : str, default "topleft"
        One of "topleft", "topright", "bottomleft", "bottomright".

    mode : Literal["coord", "addr"], default "coord"
        Default search mode on first open.

    zoom : int, default 15
        Zoom level after coordinate search, between 1 and 18.

    provider : str or dict, default "nominatim"
        Geocode provider. A built-in id (``"nominatim"``, ``"photon"``,
        ``"pelias"``) or a custom provider dict with keys:

        +-----------------+----------+------------------------------------------------------------------+
        | Key             | Required | Meaning                                                          |
        +=================+==========+==================================================================+
        | ``id``          | yes      | Unique provider id.                                              |
        +-----------------+----------+------------------------------------------------------------------+
        | ``base_url``    | no       | API root, e.g. ``"https://api.example.com"``.                    |
        +-----------------+----------+------------------------------------------------------------------+
        | ``throttle_ms`` | no       | Minimum ms between requests (default 1000).                      |
        +-----------------+----------+------------------------------------------------------------------+
        | ``headers``     | no       | Extra request headers.                                           |
        +-----------------+----------+------------------------------------------------------------------+
        | ``suggest`` /   | no       | ``{"url": ..., "params": ...}`` — ``url`` supports the ``{q}``   |
        | ``search`` /    |          | ``{limit}`` ``{lon}`` ``{lat}`` placeholders.                    |
        | ``reverse``     |          |                                                                  |
        +-----------------+----------+------------------------------------------------------------------+
        | ``normalize``   | no       | Declarative response mapping per slot: data, not code. No        |
        |                 |          | JavaScript source is accepted (the old arrow-function form is    |
        |                 |          | rejected); see *Custom provider normalizers* below.              |
        +-----------------+----------+------------------------------------------------------------------+

        The provider applies to suggestions **and** to the address search /
        reverse geocode this control triggers — SearchControl forwards the
        spec to the shared runtime geocoder, so cache keys and rate limits
        stay consistent per provider. Other controls' implicit geocoding
        (e.g. MeasureControl's marker reverse lookup) keeps the default
        Nominatim provider.

    provider_config : dict, optional
        Overrides for a built-in ``provider``: ``base_url``, ``throttle_ms``,
        ``headers``. Only valid when ``provider`` is a string.

        Rate limiting is shared per provider id, page-globally: all callers
        of the same id (this control, the runtime geocoder, suggestions) go
        through one throttle queue, and the strictest ``throttle_ms`` declared
        for the id wins. Give each distinct API instance (different
        ``base_url`` or throttle) its own ``id`` / provider string.

    collapse_on_outside : bool, default True
        Whether a press outside the panel collapses it.

    panel_open : bool, default False
        Initial open state of the panel, when the control has one. A stored
        user choice wins over it (intent > declared > author).

    locale : str or LocaleConfig, optional
        Language code ("en", "zh") or a LocaleConfig instance.
        Defaults to auto-detection, falling back to English.

    Custom provider normalizers
    ---------------------------
    ``normalize`` maps raw API responses to foliplus' shape with data, not
    code. Each ``suggest`` / ``search`` / ``reverse`` slot is one declarative
    expression: a JSON literal or a single-key object whose ``$op`` is one of
    ``$get`` (own-property path like ``$.features[0].name``), ``$index``
    (``[expr, n]``), ``$first``, ``$last``, ``$map`` (``{from, to}``),
    ``$coalesce``, ``$default`` (``[expr, fallback]``), ``$concat``,
    ``$toString``, ``$toNumber``, ``$object`` (``{key: expr}``) and ``$array``.
    Paths read own properties only; ``__proto__``, ``constructor`` and
    ``prototype`` are rejected. Expressions are limited to 32 levels, 256
    nodes per spec and 512 characters per path.

    The runtime evaluates the compiled expression tree as pure data: there is
    no ``eval``, no generated function and no dynamic import, so normalizers
    work under a strict Content-Security-Policy. Invalid specs raise
    ``ValueError`` here, at construction; a legacy arrow-function source string
    is rejected and is **not** migrated (v0.5 Breaking).

    Examples
    --------
    >>> import folium
    >>> from foliplus import SearchControl
    >>> m = folium.Map()
    >>> SearchControl().add_to(m)

    >>> SearchControl(provider="photon").add_to(m)

    >>> SearchControl(
    ...     provider="pelias",
    ...     provider_config={"base_url": "https://geocode.example.com"},
    ... ).add_to(m)

    >>> SearchControl(
    ...     provider={
    ...         "id": "myapi",
    ...         "base_url": "https://api.example.com",
    ...         "search": {"url": "/search?q={q}"},
    ...         "normalize": {
    ...             "search": {
    ...                 "$first": {
    ...                     "$map": {
    ...                         "from": {"$get": "$.results"},
    ...                         "to": {
    ...                             "$object": {
    ...                                 "lng": {"$toString": {"$get": "$.lon"}},
    ...                                 "lat": {"$toString": {"$get": "$.lat"}},
    ...                                 "display_name": {"$get": "$.label"},
    ...                             }
    ...                         },
    ...                     }
    ...                 }
    ...             }
    ...         },
    ...     }
    ... ).add_to(m)
    """

    @validate
    def __init__(
        self,
        *,
        position: ControlPosition = "topleft",
        mode: MODE = "coord",
        zoom: Zoom = 15,
        provider: Annotated[
            ProviderId | CustomProvider,
            FieldSpec(
                ts="string | ProviderConfig",
                note="Built-in provider id or a custom ProviderConfig dict.",
            ),
        ] = "nominatim",
        provider_config: Annotated[
            ProviderConfig | None,
            FieldSpec(
                ts="ProviderConfig",
                name="ProviderConfig",
                shape=_PROVIDER_CONFIG_SHAPE,
                note="Overrides for a built-in provider; only valid with a "
                "string provider.",
            ),
        ] = None,
        collapse_on_outside: bool = True,
        panel_open: bool = PANEL_OPEN_DEFAULT,
        locale: str | LocaleConfig | None = None,
    ):
        if isinstance(provider, str):
            if provider not in PROVIDER_IDS:
                raise ValueError(
                    f"provider must be one of {PROVIDER_IDS}, got {provider!r}"
                )
            if provider_config is not None and not isinstance(provider_config, dict):
                raise ValueError("provider_config must be a dict or None")
        elif isinstance(provider, dict):
            if "id" not in provider:
                raise ValueError("custom provider dict must contain an 'id' key")
            if provider_config is not None:
                raise ValueError(
                    "provider_config is only valid with a built-in string provider"
                )
            if "normalize" in provider:
                provider_id = provider["id"]
                validate_normalizer(
                    provider["normalize"],
                    provider_id=(
                        provider_id
                        if isinstance(provider_id, str)
                        else str(provider_id)
                    ),
                )
        else:
            raise ValueError(f"provider must be a str or dict, got {provider!r}")
        super().__init__(position=position, panel_open=panel_open, locale=locale)
        self.mode = mode
        self.zoom = zoom
        self.provider = provider
        self.provider_config = provider_config
        self.collapse_on_outside = collapse_on_outside
