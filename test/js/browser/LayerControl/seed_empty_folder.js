() => {
  const api = window.map.foliplus && window.map.foliplus.layerApi;
  if (!api) return null;
  const id = "__seed_empty_folder__";
  window.__layerCtrl.mgr.registerLayer({
    id,
    name: "Seed Folder Layer",
    role: "overlay",
    folder: "Seed Folder",
    // A leaf, not a container: folders are root-only, so a folder declared on a
    // group layer would be dropped and the empty-folder state this seed creates
    // (register + delete leaves the folder record) would never exist.
    layer: L.marker([0, 0]),
  });
  const deleted = api.deleteLayer(id);
  const header = document.querySelector(
    '.foliplus-layer-toggle-all[data-role="overlay"]',
  );
  return { deleted, header: Boolean(header) };
};
