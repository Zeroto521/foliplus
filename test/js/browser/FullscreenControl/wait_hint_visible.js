// Waits for the production hint's fade-in animation to finish: the settled
// computed opacity is the visible fact, not the value at animation start.
() => {
  const el = document.querySelector(".foliplus-hint.foliplus-hint-hy4-surface-scope");
  return !!el && getComputedStyle(el).opacity === "1";
};
