() => {
  // Measure the popup's overflow contract for a worst-case address. The
  // reverse-geocoded address can arrive as one comma-joined token with no
  // spaces, so the browser finds no break opportunity and the text paints
  // outside the popup unless the shared rule breaks it. jsdom cannot compute
  // the cascade, so this contract is measured in a real browser.
  const content = document.querySelector(".foliplus-popup-content");
  if (!content) return null;
  const long = "Road,Chenxiang,Heshahangcheng,Hangtou,Pudong,Shanghai,China";
  const setAddress = text => {
    const last = content.lastChild;
    if (last && last.nodeType === Node.TEXT_NODE) last.nodeValue = text;
    else content.appendChild(document.createTextNode(text));
  };
  setAddress(long);
  const cs = getComputedStyle(content);
  const wrapper = content.closest(".leaflet-popup-content");
  const metrics = {
    overflowWrap: cs.overflowWrap,
    overflowY: cs.overflowY,
    maxHeight: cs.maxHeight,
    clientWidth: content.clientWidth,
    scrollWidth: content.scrollWidth,
    popupWidth: wrapper
      ? wrapper.getBoundingClientRect().width
      : content.getBoundingClientRect().width,
  };
  // A very long address must scroll inside the capped box, not grow it.
  setAddress(long.repeat(40));
  return {
    ...metrics,
    clientHeight: content.clientHeight,
    scrollHeight: content.scrollHeight,
    viewportHeight: window.innerHeight,
  };
};
