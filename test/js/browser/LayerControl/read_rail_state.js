// Reads the rail state of a row: drag-handle opacity and fold-tree opacity.
// Addressed by selector so the same probe measures a root layer row and a
// folder member row. The fold-tree is absent on a root row (the rail cell is
// empty at rest), so treeOpacity is null when no tree node exists.
// Drives the keyboard focus state (the panel's focusin delegate via
// focus({ focusVisible }), the same path Tab takes) and reads rest + settled
// focus. The drag handle carries an opacity transition (0.15s), so the focus
// read waits for transitionend; a short fallback covers the case where no
// transition fires. page.evaluate awaits the returned promise.
async ([selector]) => {
  const row = document.querySelector(selector);
  if (!row) return null;
  const rail = row.querySelector(".foliplus-layer-rail");
  const handle = rail ? rail.querySelector(".drag-handle") : null;
  const tree = rail ? rail.querySelector(".foliplus-fold-tree") : null;
  const read = () => ({
    grip: handle ? getComputedStyle(handle).opacity : null,
    tree: tree ? getComputedStyle(tree).opacity : null,
  });
  const rest = read();
  row.focus({ focusVisible: true });
  row.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  await new Promise(resolve => {
    if (!handle) {
      resolve();
      return;
    }
    let settled = false;
    let timer;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      handle.removeEventListener("transitionend", done);
      resolve();
    };
    timer = setTimeout(done, 300);
    handle.addEventListener("transitionend", done);
  });
  const focus = read();
  return {
    rest,
    focus,
    focused: row.classList.contains("foliplus-is-focused-row"),
    hasTree: tree !== null,
  };
};
