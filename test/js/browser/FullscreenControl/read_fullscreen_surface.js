// Reads the covering surface for an optional scope and proves where a
// portalled overlay lands. The sentinel is removed before returning, so the
// probe leaves no DOM behind. window.foliplus.platform.fullscreen is registered
// by the build's scan-registry from the exports the control bundles consume.
([scopeSelector]) => {
  const api =
    window.foliplus && window.foliplus.platform && window.foliplus.platform.fullscreen;
  if (!api || typeof api.fullscreenSurface !== "function")
    return { error: "no-fullscreen-api" };
  const scope = scopeSelector ? document.querySelector(scopeSelector) : null;
  if (scopeSelector && !scope) return { error: "no-scope" };
  const host = api.fullscreenSurface(scope);
  const sentinel = document.createElement("div");
  sentinel.className = "foliplus-surface-probe";
  host.appendChild(sentinel);
  const out = {
    hostTag: host.tagName,
    hostClass: host.className,
    parentTag: sentinel.parentElement ? sentinel.parentElement.tagName : null,
    parentIsHost: sentinel.parentElement === host,
    native: document.fullscreenElement === host,
    pseudo: host.classList.contains("leaflet-pseudo-fullscreen"),
  };
  sentinel.remove();
  return out;
};
