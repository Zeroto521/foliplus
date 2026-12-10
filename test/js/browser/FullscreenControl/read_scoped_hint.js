// Reads the real host and computed visibility of the production hint shown by
// show_scoped_hint.js. The hint manager re-seats it on fullscreen surface
// changes, so parentElement is the user-visible covering-surface fact.
() => {
  const el = document.querySelector(".foliplus-hint.foliplus-hint-hy4-surface-scope");
  if (!el) return null;
  const parent = el.parentElement;
  const cs = getComputedStyle(el);
  return {
    parentIsBody: parent === document.body,
    parentIsNative:
      !!document.fullscreenElement && parent === document.fullscreenElement,
    parentIsScope: parent === window.map?.getContainer?.(),
    parentClass: parent ? String(parent.className) : "",
    parentTag: parent ? parent.tagName : null,
    visible: cs.display !== "none" && cs.visibility !== "hidden" && cs.opacity !== "0",
    siblingHasHint: !!document.querySelector("#map-b .foliplus-hint-hy4-surface-scope"),
  };
};
