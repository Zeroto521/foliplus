"""Base class for all foliplus controls: the render contract.

Every foliplus component (FullscreenControl, HeatmapControl, LayerControl, ...)
inherits from :class:`BaseControl`. This module owns the Python -> JS bridge:

* **Shared assets** -- the merged shared stylesheet (``css/common/*.css``),
  ``runtime.js`` (with ``runtime/*.js`` bundled), and the common locale tables
  (``localeTables``) plus all per-component locale tables (``componentTables``)
  are emitted **once per map** into ``<head>`` by :meth:`BaseControl.render`,
  deduplicated by identity (see :data:`_SHARED_ASSETS_MARKER`). The artifact pipeline itself lives
  in :mod:`foliplus._asset`; this module re-exports it so the historical
  ``foliplus.BaseControl`` import surface is unchanged.

* **Config serialization** -- each control's instance attributes are serialized into
  the JS ``CONFIG`` object. The static part is assembled by :meth:`BaseControl._build_config`
  (shared ``name``/``position`` keys + schema-derived :attr:`_config_fields` +
  dynamic :meth:`_extra_config` data), then :attr:`BaseControl._config_block` overlays
  the locale tables (custom strings only) and code.
"""

from __future__ import annotations

from typing import Any

from branca.element import Element, Figure
from folium import MacroElement
from folium.elements import JSCSSMixin
from jinja2 import Template

from ._asset import (
    _LINE_TERMINATORS,
    _SHARED_ASSETS_NAME,
    MANIFEST,
    MissingAssetsError,
    _build_component_template,
    _build_shared_header,
    _load_asset,
    _safe_json,
    control_assets,
    dist_dir,
    expected_artifacts,
    src_dir,
)
from ._cdn_loader import load_cdn
from ._config_schema import config_fields, derive_schema, wire_key, wire_value
from ._folium_tree import (
    figure_controls as _tree_figure_controls,
)
from ._folium_tree import (
    header_child_names,
    header_children,
)
from ._typing import ControlPosition
from ._validate import validate
from .locale import LocaleConfig, _load_component_tables, _load_tables, resolve_locale

#: Default initial open state of a control's panel. One definition shared by
#: every control signature (see :attr:`BaseControl.is_panel_open`), so changing the
#: default is one edit rather than five.
PANEL_OPEN_DEFAULT = False

#: Attribute marking the header child injected by :meth:`BaseControl.render`.
#: Deduplication is by identity, not by name: an author element that occupies
#: :data:`_SHARED_ASSETS_NAME` must not silently suppress the runtime bundle.
_SHARED_ASSETS_MARKER = "_foliplus_shared_assets"


class BaseControl(JSCSSMixin, MacroElement):
    """Base class for all foliplus controls.

    Handles resource loading (CSS/JS), template injection, and localization. All
    foliplus components (FullscreenControl, HeatmapControl, LayerControl, etc.) inherit
    from this class.

    Subclasses declare their CONFIG surface in :mod:`foliplus._config_schema`; the
    :attr:`_config_fields` tuple each subclass exposes is derived from that table at
    class-definition time, and may be extended with dynamic render-time data by
    overriding :meth:`_extra_config`. The base class merges these with the shared
    ``name``/``position`` keys and the locale code into the ``CONFIG`` dict.
    Built-in component locale tables are injected once per map in
    ``window.foliplus.componentTables``; only user-custom strings
    (:meth:`LocaleConfig.from_json`) ship per-instance in ``CONFIG.locale_tables``.

    Parameters
    ----------
    position : str, default "topleft"
        One of "topleft", "topright", "bottomleft", "bottomright".

    is_panel_open : bool, default False
        Initial open state of the control's panel, when it has one. It is the
        author's default only: a user's own open/close choice, once persisted,
        wins over it (intent > declared > author). Only the panel-owning
        controls expose it (:class:`LayerControl`, :class:`HeatmapControl`,
        :class:`MeasureControl`, :class:`SearchControl`); a control without a
        panel does not take the parameter at all, so passing it is a
        ``TypeError`` rather than a silently unused key.

    locale : str or LocaleConfig, optional
        Language code ("en", "zh") or a :class:`LocaleConfig` instance. If
        omitted, the browser's ``navigator.language`` is used at runtime to select the
        appropriate locale table, falling back to English.
    """

    #: Instance attributes re-exported as JS ``CONFIG`` keys (key name == attr name).
    #:
    #: For a control defined in the ``foliplus`` package this tuple is derived by
    #: :meth:`__init_subclass__` from the schema reflected by
    #: :func:`foliplus._config_schema.derive_schema` — the schema is the single
    #: source of truth and the tuple cannot drift from it. Each name is looked up via
    #: ``getattr(self, name)`` during :meth:`_build_config`, so the attribute
    #: must be set in ``__init__`` before the template is rendered. A name that
    #: does not resolve raises ``ValueError`` from :meth:`_build_config`
    #: (fail-fast) rather than failing later as a bare ``AttributeError``.
    _config_fields: tuple[str, ...] = ()

    #: The schema's value-dict keys (fields whose value's keys are author-chosen
    #: data names, not wire keys), so ``_build_config`` tells the wire recursor
    #: which values to skip. A value-dict field is the one place the CONFIG
    #: payload keeps an author's raw dict: the wire recursor stops at its
    #: boundary and the inner keys (``provider_config.base_url``,
    #: ``provider.throttle_ms``) stay snake_case, while every other value's
    #: keys are camelCased. Empty for a base/manual control;
    #: ``__init_subclass__`` fills it for every ``foliplus.`` control alongside
    #: ``_config_fields``, derived from the schema's ``FieldSpec.value_dict``
    #: (the single source of the boundary).
    _value_dict_fields: frozenset[str] = frozenset()

    #: CDN dependencies for the control, as ``[(name, url), ...]``.
    #:
    #: Derived by :meth:`__init_subclass__` from :mod:`foliplus._cdn_loader`
    #: for controls with a schema entry (which is every shipped control), so
    #: renaming a class cannot silently break its CDN wiring. Controls without
    #: a schema entry keep whatever they (or a base class) declared.
    default_js: list[tuple[str, str]] = []

    def __init_subclass__(cls, **kwargs: Any) -> None:
        """Derive ``_config_fields`` and ``default_js`` from the schema.

        For every subclass **defined in the ``foliplus`` package** — which is
        every shipped control — two class attributes are derived here at import
        time (``cls`` is being defined):

        * ``cls._config_fields`` — the schema's non-runtime-only keys, in
          declaration order. The schema comes from
          :func:`foliplus._config_schema.derive_schema`, which reflects the
          subclass's ``__init__`` signature, so the tuple cannot drift from it.
        * ``cls._value_dict_fields`` — the schema's value-dict keys (fields
          whose value's keys are author-chosen names, not wire keys), so
          ``_build_config`` can tell the wire recursor which values to skip.
        * ``cls.default_js`` — the CDN dependency list for this control, keyed
          by class name (:func:`foliplus._cdn_loader.load_cdn`), so renaming
          a class cannot silently sever its CDN wiring.

        Subclasses outside the ``foliplus`` package are always left untouched,
        whatever their ``__init__`` looks like: a third-party control named
        ``SearchControl`` in its own module keeps its declared
        ``_config_fields`` / ``default_js`` rather than being overwritten by
        foliplus's ``SearchControl`` schema. The gate is the module name alone —
        the schema is reflected from whatever ``__init__`` the class has, so
        there is no registration table to keep in step.
        """
        super().__init_subclass__(**kwargs)
        if not cls.__module__.startswith("foliplus."):
            return
        schema = derive_schema(cls)
        cls._config_fields = config_fields(schema)
        cls._value_dict_fields = frozenset(
            k for k, spec in schema.items() if spec.value_dict
        )
        # Snapshot at class definition. load_cdn follows cdn.json freshness,
        # but an already-defined class keeps the list resolved here; a live
        # edit needs a re-import or re-registration to update class defaults.
        cls.default_js = load_cdn(cls.__name__)

    @validate
    def __init__(
        self,
        *,
        position: ControlPosition = "topleft",
        is_panel_open: bool = PANEL_OPEN_DEFAULT,
        locale: str | LocaleConfig | None = None,
    ):
        super().__init__()
        self._name = self.__class__.__name__
        self.position = position
        # The author's initial open state for a control that has a panel. A
        # persisted user intent wins over it at runtime (intent > declared >
        # author); controls without a panel simply carry the key unused.
        self.is_panel_open = is_panel_open
        self._locale = (
            resolve_locale(locale, self._name) if locale is not None else None
        )
        self._config: dict[str, object] = {}

    @property
    def _locale_code(self) -> str:
        """The resolved locale code, or ``""`` when unset (auto-detect at runtime).

        A lightweight assertion point: it exposes the resolved code without
        rendering, which would otherwise require the full Jinja2 + dist pipeline.
        """
        return self._locale.language if self._locale else ""

    @property
    def _config_block(self) -> str:
        """Render the JS ``CONFIG`` dict as a JSON string for IIFE injection.

        Builds on the static config assembled by :meth:`_build_config` on every
        call (the latest result is kept on :attr:`_config` for test inspection)
        and overlays the two render-time pieces only known when the template is
        rendered:

        * ``locale_tables`` — user-custom string table (only from
          :meth:`LocaleConfig.from_json`; built-in component tables are injected
          once per map in ``window.foliplus.componentTables``).
        * ``locale_code`` — the resolved language code (``"en"``, ``"zh"``, ...).

        Returns ``"{}"`` when the config is empty, otherwise a JSON string safe for
        inline ``<script>`` injection.

        The JSON is escaped through :func:`_safe_json` rather than plain
        ``json.dumps``: config values can carry model-supplied strings (layer
        names, export filenames, ...), and a literal ``</script>`` inside them
        would otherwise close the inline script tag and let the rest of the
        string execute as script.
        """
        config = dict(self._build_config())
        # Built-in component tables are injected once per map in
        # window.foliplus.componentTables. Only user-custom strings
        # (LocaleConfig.from_json) need to ship per-instance in CONFIG.
        code = self._locale.language if self._locale else ""
        strings = self._locale._strings if self._locale else {}
        builtins = _load_tables(f"{self._name}.*.json")
        custom = strings and strings != builtins.get(code, {})
        config["localeTables"] = {code: strings} if custom else {}
        config["localeCode"] = code

        # config always contains at least name/position — never empty.
        return _safe_json(config)

    def _extra_config(self) -> dict[str, object]:
        """Return render-time config injected into the JS ``CONFIG`` object.

        Subclasses override this to supply data that is only known at render time
        (e.g. LayerControl's layer list collected from the parent map). The base
        implementation returns an empty dict.
        """
        return {}

    def _build_config(self) -> dict[str, object]:
        """Assemble the static part of the JS ``CONFIG`` dict.

        The merge order is:

        1. Shared keys — ``name`` and ``position`` (always present).
        2. Exported fields — every attribute named in :attr:`_config_fields`. A name
           that does not resolve to a real instance attribute raises ``ValueError``
           (fail-fast, naming the control and the offending field).
        3. Dynamic data — whatever :meth:`_extra_config` returns (render-time only,
           e.g. LayerControl's layer list).

        Later entries win on key conflicts. The result is kept on :attr:`_config`
        only as the most recent build for test inspection: every call to
        :meth:`_config_block` rebuilds the CONFIG from the current exported
        attributes, so later attribute changes are reflected on the next render.
        Only the shared header assets are cached per map (see :meth:`render`).
        :attr:`_config_block` copies this dict before adding the locale overlay,
        so those render-time keys never pollute :attr:`_config`.
        """
        config: dict[str, object] = {"name": self._name, "position": self.position}
        for f in self._config_fields:
            try:
                # The schema key is the Python-side name (snake_case, also the
                # instance attribute); the CONFIG wire key the TS side reads is
                # its camelCase form, mapped here so the payload matches the
                # generated ComponentConfig type. The value is walked
                # recursively (wire_value) so nested value dicts — data[].is_shown,
                # fill_author.per_feature, folders[].is_folded — carry camelCase
                # keys too; a value-dict field (provider_config) is skipped so
                # its author-chosen keys keep their declared spelling.
                config[wire_key(f)] = wire_value(
                    getattr(self, f), skip=f in self._value_dict_fields
                )
            except AttributeError:
                raise ValueError(
                    f"{self._name}._config_fields: '{f}' not set in __init__"
                ) from None
        config.update(
            {wire_key(k): wire_value(v) for k, v in self._extra_config().items()}
        )
        self._config = config
        return config

    def render(self, **kwargs: Any) -> str:
        """Inject the shared asset bundle into the figure header exactly once.

        The runtime JS, shared CSS, common locale tables, and per-component
        locale tables are identical for every control, so they are emitted a
        single time per map (deduplicated by identity, see :data:`_SHARED_ASSETS_MARKER`)
        instead of being repeated in each control's template. Placing them in
        ``<head>`` also guarantees they load before any control's body script runs.
        """
        figure = self.get_root()
        # The header child table is read through foliplus._folium_tree, the
        # single folium/branca private-surface read point. The shared-asset
        # tests in test/python/BaseControl/test_rendering.py pin the dedupe
        # and suffix contract on it.
        if isinstance(figure, Figure) and not any(
            getattr(child, _SHARED_ASSETS_MARKER, False)
            for child in header_children(figure)
        ):
            # A foreign child may already own the canonical name; give the
            # bundle a suffixed sibling name instead of skipping the injection.
            name = _SHARED_ASSETS_NAME
            index = 1
            while name in header_child_names(figure):
                name = f"{_SHARED_ASSETS_NAME}_{index}"
                index += 1
            shared = Element(
                _build_shared_header(
                    self._figure_components(figure), self._shared_locale_code(figure)
                )
            )
            setattr(shared, _SHARED_ASSETS_MARKER, True)
            figure.header.add_child(shared, name=name)
        html: str = super().render(**kwargs)
        return html

    @staticmethod
    def _figure_controls(figure: Figure) -> tuple[BaseControl, ...]:
        """Every BaseControl anywhere under a figure, nested children included.

        One walk serves the component set and the locale decision, so the two
        can never disagree about which controls a page has.
        """
        # The walk itself lives in foliplus._folium_tree (the single
        # folium/branca private-surface read point); it is read-only and
        # tolerates non-control children, and test/python/BaseControl/
        # test_rendering.py fails loudly if folium changes the shape, so
        # no second version guard is kept here.
        return _tree_figure_controls(figure)

    @classmethod
    def _figure_components(cls, figure: Figure) -> tuple[str, ...]:
        """The foliplus component names present anywhere under a figure.

        The shared header injects each component's locale tables once per map;
        naming the controls that actually exist keeps a one-control page from
        shipping every other control's tables. Nested children are walked
        because a control can be wrapped in a group.
        """
        return tuple(
            sorted({control._name for control in cls._figure_controls(figure)})
        )

    @classmethod
    def _shared_locale_code(cls, figure: Figure) -> str | None:
        """The locale code every control on the figure agrees on, else ``None``.

        The trimming rule: trim the injected component tables only when every
        BaseControl under the figure - nested ones included - resolved a
        non-empty code and they are all equal. One auto-detect control (``""``)
        or two different explicit codes keeps every language, because the
        browser may pick any of them at runtime. ``None`` therefore means "do
        not trim", never "no locale".
        """
        codes = [control._locale_code for control in cls._figure_controls(figure)]
        if codes and all(codes) and len(set(codes)) == 1:
            return codes[0]
        return None

    @property
    def _template(self) -> Template:
        """This control's Jinja2 template, built once and shared per class.

        ``_build_component_template`` caches by component name plus a dist
        freshness fingerprint (manifest sourceHash and artifact stamps), so every
        instance shares one compiled ``Template`` until the bundle is rebuilt.
        A rebuild in the same process therefore produces a new template without
        any manual cache invalidation.

        An explicit per-instance assignment still wins, so branca's ``Element``
        contract is intact: ``Element.__init__(template=...)`` and the
        ``__setstate__`` unpickling path both store into the instance dict and
        are honored. Pickling is unaffected either way — ``__getstate__`` pops
        ``_template`` from the instance dict, which is absent when the
        freshness-keyed cache is in use.
        """
        instance_template: Template | None = self.__dict__.get("_template")
        if instance_template is not None:
            return instance_template
        return _build_component_template(self._name)

    @_template.setter
    def _template(self, value: Template) -> None:
        self.__dict__["_template"] = value
