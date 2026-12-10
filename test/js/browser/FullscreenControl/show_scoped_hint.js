// Shows a persistent hint through the real production hint manager (the same
// overlay path MeasureControl/LocateControl use), so a surface test never has
// to write a state class or append a diagnostic sentinel.
() => {
  const hint = window.map?.foliplus?.hint;
  if (!hint || typeof hint.set !== "function") return false;
  hint.set("hy4-surface", "scope", "surface host check", { duration: 0 });
  return true;
};
