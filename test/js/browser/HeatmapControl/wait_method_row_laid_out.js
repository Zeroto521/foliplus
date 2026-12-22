() => {
  // The Method wrapper only gets a box once the panel settles; a 0-width
  // element would make the geometry probe trivially true.
  const method = document.querySelector(
    ".foliplus-heatmap-ctrl .foliplus-dropdown.foliplus-heatmap-method",
  );
  return !!method && method.offsetWidth > 0 && method.offsetHeight > 0;
};
