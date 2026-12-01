() => {
  // One read for all three segmented buttons: coord = globe, addr = pin,
  // layer = info. data-mode is the stable handle; aria-pressed is the mode.
  const read = mode => {
    const btn = document.querySelector(
      '.foliplus-search-mode-btn[data-mode="' + mode + '"]',
    );
    return {
      globe: !!btn?.querySelector('circle[cx="12"][cy="12"][r="10"]'),
      pin: !!btn?.querySelector('circle[cx="12"][cy="9"][r="2.5"]'),
      info: !!btn?.querySelector('circle[cx="12"][cy="7.4"][r="1.15"]'),
      pressed: btn?.getAttribute("aria-pressed") === "true",
    };
  };
  return { coord: read("coord"), addr: read("addr"), layer: read("layer") };
};
