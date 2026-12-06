from __future__ import annotations

from foliplus.BaseControl import BaseControl
from foliplus.locale import LocaleConfig


class ScaleControl(BaseControl):
    """Scale bar with metric units and optional zoom level display.

    Parameters
    ----------
    show_zoom : bool, default True
        Whether to show the current map zoom level.

    locale : str or LocaleConfig, optional
        Language code ("en", "zh") or a LocaleConfig instance.
        Defaults to auto-detection, falling back to English.

    panel_open : bool, default False
        Initial open state of the panel, when the control has one. A stored
        user choice wins over it (intent > declared > author).

    Examples
    --------
    >>> import folium
    >>> from foliplus import ScaleControl
    >>> m = folium.Map()
    >>> ScaleControl().add_to(m)
    """

    def __init__(
        self,
        *,
        show_zoom: bool = True,
        locale: str | LocaleConfig | None = None,
        panel_open: bool = False,
    ):
        # ScaleControl deliberately exposes no position parameter. A scale bar
        # reads correctly only along the map's bottom edge; the top corners look
        # wrong for a measurement instrument and the bottom-right corner is
        # occupied by Leaflet's attribution. bottomleft is therefore the only
        # legal position, so it is pinned here as an intentional exception —
        # unlike Measure/Locate/Fullscreen, which expose position because every
        # corner is meaningful to them.
        super().__init__(position="bottomleft", locale=locale, panel_open=panel_open)
        self.show_zoom = show_zoom
