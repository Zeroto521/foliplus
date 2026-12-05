key => {
  // Seed localStorage with saved geo bounds under the given storage key.
  localStorage.setItem(
    key,
    // Current envelope only (ExportControl STORAGE.VERSION = 1); the reader
    // migrates nothing and drops a flat record.
    JSON.stringify({
      version: 1,
      data: {
        nw: { lat: 26.07, lng: 119.28 },
        se: { lat: 26.09, lng: 119.32 },
      },
    }),
  );
};
