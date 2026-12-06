// Fire a settled map event, e.g. to make the tile snap re-run in a test.
() => window.map.fire("moveend");
