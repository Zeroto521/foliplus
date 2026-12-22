() =>
  parseInt(
    getComputedStyle(document.documentElement).getPropertyValue(
      "--foliplus-z-index-floating",
    ),
    10,
  ) || 9990;
