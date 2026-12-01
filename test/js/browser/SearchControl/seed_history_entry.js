mode => {
  // Seed one history entry seeded with the requested mode; reload afterwards.
  const KEY = `foliplus_search_${document.querySelector(".folium-map").id}`;
  localStorage.setItem(
    KEY,
    JSON.stringify([
      {
        query: "121.47,31.23",
        type: mode,
        coordDisplay: "121.4700, 31.2300",
        addrDisplay: "Shanghai, China",
        lng: 121.47,
        lat: 31.23,
        ts: 1000,
        count: 1,
      },
    ]),
  );
  return KEY;
};
