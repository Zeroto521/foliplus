// test/js/snippet/LayerControl/rename_folder - persist a folder rename through
// the panel manager, so a reload test can prove the stored name survives.
// Synchronous (no Promise/setTimeout).
([role, key, name]) => window.__layerCtrl.mgr.renameFolder(role, key, name);
