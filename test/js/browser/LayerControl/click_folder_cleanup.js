() => {
  const row = document.querySelector('.foliplus-layer-toggle-all[data-role="overlay"]');
  const more = row ? row.querySelector(".foliplus-layer-more-btn") : null;
  if (more) more.click();
  const item = document.querySelector('[data-action="clean-empty-folders"]');
  if (!item) return { clicked: false, folderGone: false };
  // Two-step confirm, like every other delete entry: the first activation
  // asks for confirmation, the second commits.
  item.click();
  const pending = document.querySelector('[data-action="clean-empty-folders"]');
  if (pending) pending.click();
  const folder = document.querySelector(
    '.foliplus-layer-item-folder[data-folder-key="seed folder"]',
  );
  return { clicked: true, folderGone: !folder };
};
