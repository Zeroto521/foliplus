() => {
  // Focus must land on the layer dropdown trigger, not on <body>.
  const select = document.querySelector("select[data-heatmap-layer]");
  const trigger =
    select && select.parentElement && select.parentElement.querySelector("button");
  return !!trigger && document.activeElement === trigger;
};
