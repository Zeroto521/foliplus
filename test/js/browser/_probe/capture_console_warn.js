// Capture console.warn during page setup to detect duplicate overlay ids.
(() => {
  const _w = console.warn;
  window.__setupWarns = [];
  console.warn = (...a) => {
    window.__setupWarns.push(String(a[0]));
    _w(...a);
  };
})();
