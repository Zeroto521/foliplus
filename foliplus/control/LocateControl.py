from __future__ import annotations

from foliplus._typing import ControlPosition, Zoom
from foliplus._validate import validate
from foliplus.BaseControl import BaseControl
from foliplus.locale import LocaleConfig


class LocateControl(BaseControl):
    """Fly to the user's current position.

    Parameters
    ----------
    position : str, default "topleft"
        One of "topleft", "topright", "bottomleft", "bottomright".

    zoom : int, default 15
        Zoom level after locating, between 1 and 18.

    locale : str or LocaleConfig, optional
        Language code ("en", "zh") or a LocaleConfig instance.
        Defaults to auto-detection, falling back to English.

    panel_open : bool, default False
        Initial open state of the panel, when the control has one. A stored
        user choice wins over it (intent > declared > author).

    Examples
    --------
    >>> import folium
    >>> from foliplus import LocateControl
    >>> m = folium.Map()
    >>> LocateControl().add_to(m)
    """

    @validate
    def __init__(
        self,
        *,
        position: ControlPosition = "bottomright",
        zoom: Zoom = 15,
        locale: str | LocaleConfig | None = None,
        panel_open: bool = False,
    ):
        super().__init__(position=position, locale=locale, panel_open=panel_open)
        self.zoom = zoom
