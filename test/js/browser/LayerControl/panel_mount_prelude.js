(() => {
  // Installed before the page's own scripts on every navigation
  // (add_init_script), so a reload restarts both counters. It answers the two
  // P2 questions a class assertion cannot: (1) did the mount write the record
  // back (Storage.setItem count), and (2) was the restored state already on
  // the FIRST VISIBLE frame -- the first animation frame where the panel
  // exists. The panel is not guaranteed to mount before the document's first
  // frame (script order/hydration are not fixed), so the probe waits for it
  // instead of recording "no panel" as a one-shot result; a mount after N
  // frames is a legal path, and N is recorded so a test can prove that path
  // was exercised. A panel that never appears leaves the record null after
  // __WAIT_MS__: the wait is bounded.
  window.__controlStateWrites = [];
  window.__firstFrame = null;
  window.__framesBeforeMount = 0;
  const original = Storage.prototype.setItem;
  Storage.prototype.setItem = function (key, value) {
    if (typeof key === "string" && key.indexOf("foliplus_layer_doc_") === 0) {
      window.__controlStateWrites.push(key);
    }
    return original.call(this, key, value);
  };
  const deadline = performance.now() + __WAIT_MS__;
  const record = () => {
    const panel = document.querySelector(".foliplus-layer-ctrl");
    if (panel) {
      window.__firstFrame = {
        open: panel.classList.contains("foliplus-is-expanded"),
        collapsed: panel.classList.contains("foliplus-is-collapsed"),
      };
      return;
    }
    window.__framesBeforeMount += 1;
    if (performance.now() < deadline) requestAnimationFrame(record);
  };
  requestAnimationFrame(record);
})();
