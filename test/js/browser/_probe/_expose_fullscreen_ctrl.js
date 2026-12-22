(() => {
  // Resolve the mounted FullscreenControl from the captured controls instead
  // of rewriting its inline constructor call in the rendered source.
  const ctrl = (window.__allCtrls || []).find(
    c => c && c.config && c.config.name === "FullscreenControl",
  );
  if (ctrl) window.__fullscreenCtrl = ctrl;
})();
