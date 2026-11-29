// Negative control for the visibility assertion: hide the real hint inline so
// the same computed-style predicate must be able to report false.
() => {
  const el = document.querySelector(".foliplus-hint.foliplus-hint-hy4-surface-scope");
  if (!el) return false;
  el.style.animation = "none";
  el.style.opacity = "0";
  return true;
};
