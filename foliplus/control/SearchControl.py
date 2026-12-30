from __future__ import annotations

from collections.abc import Mapping
from typing import Annotated, Literal, TypedDict, get_args

from foliplus._config_schema import FieldSpec
from foliplus._config_schema.normalizer import NormalizerSpec, validate_normalizer
from foliplus._typing import ControlPosition, Zoom
from foliplus._validate import validate
from foliplus.BaseControl import PANEL_OPEN_DEFAULT, BaseControl
from foliplus.locale import LocaleConfig

SearchType = Literal["coord", "addr"]
# Single source of truth: the Literal drives both the annotation (static
# checks) and the runtime allowlist below.
ProviderId = Literal["nominatim", "photon", "pelias"]
PROVIDER_IDS = get_args(ProviderId)


class ProviderEndpoint(TypedDict):
    """One geocode endpoint template: ``url`` plus query ``params``."""

    url: str
    # JSON number is either an int or a float, matching the JS side
    # ``Record<string, string | number>`` (``withParams`` stringifies values).
    params: Mapping[str, str | int | float]


class ProviderOverrides(TypedDict, total=False):
    """Overrides allowed for a built-in string provider.

    This is the *override* payload, distinct from ``CustomProvider`` (the
    declarative custom provider dict).
    """

    base_url: str
    throttle_ms: int
    headers: Mapping[str, str]


class _CustomProviderId(TypedDict):
    """The one required ``CustomProvider`` key. Split into its own ``total=True``
    TypedDict because ``Required`` is inert under ``from __future__ import
    annotations`` (annotations are strings there, so the wrapper is lost)."""

    id: str


class CustomProvider(_CustomProviderId, ProviderOverrides, total=False):
    """Declarative custom geocode provider (serialized to the JS runtime).

    ``id`` is required at runtime (enforced in ``__init__``); the remaining
    keys are optional endpoint templates and tuning knobs. Inherits
    ``base_url`` / ``throttle_ms`` / ``headers`` from ``ProviderOverrides``.
    """

    suggest: ProviderEndpoint
    search: ProviderEndpoint
    reverse: ProviderEndpoint
    normalize: NormalizerSpec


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

    is_collapsed_on_outside : bool, default True
        Whether a press outside the panel collapses it.

    is_panel_open : bool, default False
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
    ...                                 "displayName": {"$get": "$.label"},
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
        mode: SearchType = "coord",
        zoom: Zoom = 15,
        provider: Annotated[
            ProviderId | CustomProvider,
            FieldSpec(
                ts="string | CustomProvider",
                note="Built-in provider id or a custom CustomProvider dict.",
                # value_dict=True: a custom provider dict's keys (id, base_url,
                # throttle_ms, headers, suggest/search/reverse) are data names
                # the author chose, not wire keys. The wire recursor stops at
                # this field's boundary and emits the dict as-is, so the inner
                # keys keep the snake_case the CustomProvider type reads instead
                # of being camelCased like the rest of the payload. The single
                # source of the boundary is FieldSpec.value_dict (see
                # foliplus/_config_schema/spec.py).
                value_dict=True,
            ),
        ] = "nominatim",
        provider_config: Annotated[
            ProviderOverrides | None,
            FieldSpec(
                ts="ProviderOverrides",
                name="ProviderOverrides",
                shape={
                    "base_url": ("string", "?"),
                    "throttle_ms": ("number", "?"),
                    "headers": ({"*": "string"}, "?"),
                },
                note="Overrides for a built-in provider; only valid with a "
                "string provider.",
                # value_dict=True: the override keys (base_url, throttle_ms,
                # headers) are data names the author chose, so the wire recursor
                # stops here and they keep the snake_case the ProviderOverrides
                # alias declares (the one value-dict alias the config-key-style
                # gate exempts).
                value_dict=True,
            ),
        ] = None,
        is_collapsed_on_outside: bool = True,
        is_panel_open: bool = PANEL_OPEN_DEFAULT,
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
        super().__init__(position=position, is_panel_open=is_panel_open, locale=locale)
        self.mode = mode
        self.zoom = zoom
        self.provider = provider
        self.provider_config = provider_config
        self.is_collapsed_on_outside = is_collapsed_on_outside
