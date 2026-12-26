sel => {
  // Center and vertical extent of the first match, for flip/placement checks.
  const r = document.querySelector(sel).getBoundingClientRect();
  return {
    x: r.left + r.width / 2,
    y: r.top + r.height / 2,
    top: r.top,
    bottom: r.bottom,
    height: r.height,
  };
};
