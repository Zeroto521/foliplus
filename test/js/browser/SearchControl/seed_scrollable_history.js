mode => {
  // Seed 30 entries in the requested mode to overflow the panel's 240px cap.
  const KEY = `foliplus_search_${document.querySelector(".folium-map").id}`;
  const entries = [];
  for (let i = 0; i < 30; i++) {
    entries.push({
      query: `${(121.47 + i / 1000).toFixed(5)}, ${(31.23 + i / 1000).toFixed(5)}`,
      type: mode,
      coordDisplay: `${(121.47 + i / 1000).toFixed(4)}, ${(31.23 + i / 1000).toFixed(4)}`,
      addrDisplay: `Place ${i}`,
      lng: 121.47 + i / 1000,
      lat: 31.23 + i / 1000,
      ts: 1000 + i,
      count: 1,
    });
  }
  localStorage.setItem(KEY, JSON.stringify(entries));
  return KEY;
};
