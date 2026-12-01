modes => {
  // One read for all requested segmented buttons; data-mode is the stable
  // handle and aria-pressed reports the active mode.
  const read = mode => {
    const btn = document.querySelector(
      `.foliplus-search-mode-btn[data-mode="${mode}"]`,
    );
    return {
      globe: !!btn?.querySelector('circle[cx="12"][cy="12"][r="10"]'),
      pin: !!btn?.querySelector('circle[cx="12"][cy="9"][r="2.5"]'),
      info: !!btn?.querySelector('circle[cx="12"][cy="7.4"][r="1.15"]'),
      pressed: btn?.getAttribute("aria-pressed") === "true",
    };
  };
  return Object.fromEntries(modes.map(m => [m, read(m)]));
};
