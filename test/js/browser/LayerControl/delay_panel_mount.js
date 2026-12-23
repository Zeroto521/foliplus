(() => {
  // A mount that lands after the document's early frames is legal (script
  // order and hydration are not fixed); this holds the panel out of the DOM
  // for several frames so the mount is provably later than the first
  // animation frame.
  const appendChild = Node.prototype.appendChild;
  Node.prototype.appendChild = function (node) {
    if (node instanceof Element && node.classList.contains("foliplus-layer-ctrl")) {
      const parent = this;
      setTimeout(() => appendChild.call(parent, node), 200);
      return node;
    }
    return appendChild.call(this, node);
  };
})();
