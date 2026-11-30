// core/leaflet/panelIsolation — Leaflet element isolation for DOM-built panels.
//
// The DOM-only panel host must not reach the Leaflet global. This is the one
// place that stops click / scroll / touch gestures on a panel shell from
// reaching the map container underneath it.
const isolatePanelElement = (element: HTMLElement): void => {
  L.DomEvent.disableClickPropagation(element);
  L.DomEvent.disableScrollPropagation(element);
};

export { isolatePanelElement };
