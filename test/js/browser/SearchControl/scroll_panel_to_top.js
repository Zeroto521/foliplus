// Scroll the floating result panel back to its top boundary.
//
// The wheel-containment test needs the panel at scrollTop 0 before wheeling up;
// doing it from the snippet corpus keeps page-side code out of the Python test
// (same as every other SearchControl interaction).
() => {
  const panel = document.querySelector(".foliplus-search-result-panel");
  if (!panel) return false;
  panel.scrollTop = 0;
  return true;
};
