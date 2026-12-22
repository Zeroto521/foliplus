(() => {
  // Record every hint insertion for the whole page lifetime.
  //
  // A hint auto-dismisses after 2.5 s by default, so a test that waits for the
  // selector races the removal under load. The observer sees the insertion the
  // moment it happens; the test reads the log afterwards. Installed as an init
  // script, so it also catches hints shown while the page's own scripts run.
  if (window.__hintLog) return;
  window.__hintLog = [];
  const seen = new WeakSet();
  const record = root => {
    if (!(root instanceof Element)) return;
    for (const el of [root, ...root.querySelectorAll(".foliplus-hint")]) {
      if (!el.classList.contains("foliplus-hint") || seen.has(el)) continue;
      seen.add(el);
      window.__hintLog.push(el.textContent);
    }
  };
  new MutationObserver(records => {
    for (const mutation of records) {
      for (const node of mutation.addedNodes) record(node);
    }
  }).observe(document, { childList: true, subtree: true });
})();
