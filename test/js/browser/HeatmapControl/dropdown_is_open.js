// True while the list owned by the given select trigger is open. Passing a
// selector scopes the check to that trigger's aria-controls list; the fallback
// keeps older no-argument callers working but is not used by the flake tests.
selectSelector => {
  const select = selectSelector ? document.querySelector(selectSelector) : null;
  const trigger = select
    ?.closest(".foliplus-form-row")
    ?.querySelector(".foliplus-dropdown-trigger");
  const listId = trigger?.getAttribute("aria-controls");
  const list = listId
    ? document.getElementById(listId)
    : [...document.querySelectorAll(".foliplus-dropdown-list")].find(l => !l.hidden);
  return !!list && !list.hidden;
};
