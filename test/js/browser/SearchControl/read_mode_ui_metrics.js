() => {
  const group = document.querySelector(".foliplus-search-mode-group");
  const live = document.querySelector(".foliplus-search-live");
  const buttons = [...document.querySelectorAll(".foliplus-search-mode-btn")];
  if (!group || !live || buttons.length !== 3) return null;
  const groupStyle = getComputedStyle(group);
  const liveStyle = getComputedStyle(live);
  const rects = buttons.map(button => button.getBoundingClientRect());
  const toolbar = group.parentElement;
  const before = toolbar.getBoundingClientRect().height;
  live.textContent = "layer mode changed";
  const after = toolbar.getBoundingClientRect().height;
  return {
    groupDisplay: groupStyle.display,
    groupDirection: groupStyle.flexDirection,
    groupShrink: groupStyle.flexShrink,
    groupHeight: group.getBoundingClientRect().height,
    buttonHeight: rects[0].height,
    tops: rects.map(rect => Math.round(rect.top)),
    lefts: rects.map(rect => Math.round(rect.left)),
    livePosition: liveStyle.position,
    liveWidth: live.getBoundingClientRect().width,
    liveHeight: live.getBoundingClientRect().height,
    liveDisplay: liveStyle.display,
    liveAriaLive: live.getAttribute("aria-live"),
    liveHasHiddenClass: live.classList.contains("foliplus-visually-hidden"),
    layoutDelta: Math.round((after - before) * 100) / 100,
  };
};
