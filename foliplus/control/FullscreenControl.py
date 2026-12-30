from __future__ import annotations

from foliplus._typing import ControlPosition
from foliplus.BaseControl import BaseControl
from foliplus.locale import LocaleConfig


class FullscreenControl(BaseControl):
    """Fullscreen toggle with auto-hide for other controls.

    When toggling fullscreen, other controls (HeatmapControl, LayerControl, ScaleControl,
    SearchControl, MeasureControl, etc.), inside ``.leaflet-control-container`` are
    automatically hidden/shown for a cleaner view.

    Parameters
    ----------
    position : str, default "bottomright"
        One of "topleft", "topright", "bottomleft", "bottomright".

    is_self_hidden : bool, default True
        Whether to hide this control's own buttons (the fullscreen toggle and
        the zoom in/out buttons) after entering fullscreen.
        Users can exit via the ``Esc`` key.

    is_others_hidden : bool, default True
        Whether to hide other map controls after entering fullscreen.

    locale : str or LocaleConfig, optional
        Language code ("en", "zh") or a LocaleConfig instance.
        Defaults to auto-detection, falling back to English.

    Examples
    --------
    >>> import folium
    >>> from foliplus import FullscreenControl
    >>> m = folium.Map()
    >>> FullscreenControl().add_to(m)
    """

    def __init__(
        self,
        *,
        position: ControlPosition = "bottomright",
        is_self_hidden: bool = True,
        is_others_hidden: bool = True,
        locale: str | LocaleConfig | None = None,
    ):
        super().__init__(position=position, locale=locale)
        self.is_self_hidden = is_self_hidden
        self.is_others_hidden = is_others_hidden
