() => {
  const map = window.map;
  const api = map && map.foliplus && map.foliplus.layerApi;
  if (!api) return { error: "LayerApi not found" };
  if (typeof api.createCanvas !== "function") {
    return { error: "LayerApi.createCanvas missing" };
  }

  const events = map.foliplus.events;
  const shown = [];
  const membership = [];
  const shownHandler = payload => {
    shown.push(payload);
  };
  const membershipHandler = payload => {
    membership.push(payload);
  };
  events.on("foliplus:layer:shown-changed", shownHandler);
  events.on("foliplus:layer:membership-changed", membershipHandler);

  const cvs = api.createCanvas({ id: "__test_canvas_vis__" });
  cvs.register();
  // Register itself announces on the membership channel (the layer entered the
  // registry), not on the shown channel. Baseline the shown counter: the
  // following counts are the carrier flips the visibility dispatches cause.
  const baseline = shown.length;
  const our = () => shown.filter(p => p && p.id === "__test_canvas_vis__");
  const ourMembership = () =>
    membership.filter(p => p && p.id === "__test_canvas_vis__");

  const out = {
    registerShownEmits: our().length,
    registerMembershipEmits: ourMembership().length,
    hiddenBefore: cvs.element.classList.contains("hidden"),
  };

  api.dispatch({ kind: "visibility", id: "__test_canvas_vis__", visible: false });
  out.hiddenAfterFalse = cvs.element.classList.contains("hidden");
  out.eventsAfterFalse = our().length - baseline;
  out.lastAfterFalse = our()[our().length - 1] || null;

  api.dispatch({ kind: "visibility", id: "__test_canvas_vis__", visible: true });
  out.hiddenAfterTrue = cvs.element.classList.contains("hidden");
  out.eventsAfterTrue = our().length - baseline;
  out.lastAfterTrue = our()[our().length - 1] || null;

  api.dispatch({ kind: "visibility", id: "__test_canvas_vis__", visible: false });
  out.eventsAfterSecondFalse = our().length - baseline;

  events.off("foliplus:layer:shown-changed", shownHandler);
  events.off("foliplus:layer:membership-changed", membershipHandler);
  return out;
};
