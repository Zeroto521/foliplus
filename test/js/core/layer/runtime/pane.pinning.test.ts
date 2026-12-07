import { makeMap, resetLeafletMocks } from "./pane.fixture.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PaneManager } from "#core/layer/index.js";

beforeEach(resetLeafletMocks);

describe("PaneManager", () => {
  // ── pinLateContent (the pin primitive LayerSurface calls for late content) ──

  it("pinLateContent is a no-op for empty input", () => {
    const map = { getPane: vi.fn(), createPane: vi.fn() };
    const pm = new PaneManager(map);
    expect(() => pm.pinLateContent([])).not.toThrow();
  });

  it("pinLateContent moves path nodes into the target pane", () => {
    const paneEl = document.createElement("div");
    const container = document.createElement("div");
    const path = document.createElement("path");
    const map = { getPane: vi.fn(() => paneEl), createPane: vi.fn() };
    const pm = new PaneManager(map);
    const layer = {
      getElement: () => path,
      options: {} as Record<string, unknown>,
      eachLayer: undefined,
    };
    Object.setPrototypeOf(layer, new window.L.Path());
    const renderer = { _container: container };
    pm.pinLateContent([
      { layer, paneName: "foliplus-measure-graph", renderer, owner: "test" },
    ]);
    expect(layer.options.pane).toBe("foliplus-measure-graph");
    expect(path.parentNode).toBe(container);
  });

  it("pinLateContent recurses through LayerGroup subtrees", () => {
    const paneEl = document.createElement("div");
    const container = document.createElement("div");
    const childPath = document.createElement("path");
    const map = { getPane: vi.fn(() => paneEl), createPane: vi.fn() };
    const pm = new PaneManager(map);
    const child = {
      getElement: () => childPath,
      options: {} as Record<string, unknown>,
    };
    Object.setPrototypeOf(child, new window.L.Path());
    const parent = {
      eachLayer: (cb: (c: unknown) => void) => cb(child),
      options: {},
    };
    const renderer = { _container: container };
    pm.pinLateContent([
      { layer: parent, paneName: "foliplus-measure-graph", renderer, owner: "test" },
    ]);
    expect(child.options.pane).toBe("foliplus-measure-graph");
    expect(childPath.parentNode).toBe(container);
  });

  it("pinLateContent moves marker icons into the pane", () => {
    const paneEl = document.createElement("div");
    const icon = document.createElement("img");
    const shadow = document.createElement("img");
    const map = { getPane: vi.fn(() => paneEl), createPane: vi.fn() };
    const pm = new PaneManager(map);
    const layer = {
      getElement: () => icon,
      _shadow: shadow,
      options: {},
      eachLayer: undefined,
    };
    Object.setPrototypeOf(layer, new window.L.Marker());
    const renderer = { _container: document.createElement("div") };
    pm.pinLateContent([
      { layer, paneName: "foliplus-measure-graph", renderer, owner: "test" },
    ]);
    expect(icon.parentNode).toBe(paneEl);
  });

  it("pinLateContent batches every marker of one pane into a single append", () => {
    // The second marker against the same target pane is the path where the
    // per-pane group already exists — and it is what proves the batch appends
    // both icons (not just the last one) instead of replacing the first.
    const paneEl = document.createElement("div");
    const map = { getPane: vi.fn(() => paneEl), createPane: vi.fn() };
    const pm = new PaneManager(map);
    const renderer = { _container: document.createElement("div") };
    const markers = [0, 1].map(() => {
      const icon = document.createElement("img");
      const shadow = document.createElement("img");
      const layer = {
        getElement: () => icon,
        _shadow: shadow,
        options: {},
        eachLayer: undefined,
      };
      Object.setPrototypeOf(layer, new window.L.Marker());
      return { layer, icon, shadow };
    });
    pm.pinLateContent(
      markers.map(({ layer }) => ({
        layer,
        paneName: "foliplus-measure-graph",
        renderer,
        owner: "test",
      })),
    );
    expect(Array.from(paneEl.children)).toEqual([markers[0].icon, markers[1].icon]);
  });

  it("pinLateContent is idempotent for markers already in the target pane", () => {
    // A reconcile re-runs this after every content change, so a node that is
    // already where it belongs must not be re-appended — appending a node that
    // is already a child re-orders it. A marker with no icon element yet has
    // to survive the same pass.
    const paneEl = document.createElement("div");
    document.body.appendChild(paneEl);
    const map = { getPane: vi.fn(() => paneEl), createPane: vi.fn() };
    const pm = new PaneManager(map);
    const renderer = { _container: document.createElement("div") };

    const icon = document.createElement("img");
    paneEl.appendChild(icon);
    const inPlace = {
      getElement: () => icon,
      options: {},
      eachLayer: undefined,
    };
    Object.setPrototypeOf(inPlace, new window.L.Marker());

    const bareIcon = document.createElement("img");
    const newIcon = {
      getElement: () => bareIcon,
      options: {},
      eachLayer: undefined,
    };
    Object.setPrototypeOf(newIcon, new window.L.Marker());

    pm.pinLateContent([
      { layer: inPlace, paneName: "foliplus-measure-graph", renderer, owner: "test" },
      { layer: newIcon, paneName: "foliplus-measure-graph", renderer, owner: "test" },
    ]);

    expect(Array.from(paneEl.children)).toEqual([icon, bareIcon]);
  });

  it("pinLateContent skips a null icon element", () => {
    // A marker whose icon has not yet been created (e.g. before it joins the
    // map) must not push a null element into the group.
    const paneEl = document.createElement("div");
    document.body.appendChild(paneEl);
    const map = { getPane: vi.fn(() => paneEl), createPane: vi.fn() };
    const pm = new PaneManager(map);
    const renderer = { _container: document.createElement("div") };

    const layer = {
      getElement: () => null,
      options: {},
      eachLayer: undefined,
    };
    Object.setPrototypeOf(layer, new window.L.Marker());

    pm.pinLateContent([
      { layer, paneName: "foliplus-measure-graph", renderer, owner: "test" },
    ]);

    expect(Array.from(paneEl.children)).toEqual([]);
  });

  it("pinLateContent moves the marker shadow into the layer's shadow pane", () => {
    // The old design kept the shadow in Leaflet's shared shadowPane (z=500)
    // and leaned on the pane ladder for icon-over-shadow; that left the
    // shadow outside every pane write (opacity, focus) and forced the
    // global `.leaflet-shadow-pane { visibility: hidden }` focus patch. The
    // shadow now moves into the surface's own shadow pane — one step below
    // the base pane — which restores "write the panes, reach the whole
    // layer" without a DOM-order dependency (icons carry an inline z-index
    // that goes negative near the viewport top).
    const paneEl = document.createElement("div");
    document.body.appendChild(paneEl);
    const shadowPaneEl = document.createElement("div");
    document.body.appendChild(shadowPaneEl);
    const icon = document.createElement("img");
    const shadow = document.createElement("img");
    const sharedShadowPane = document.createElement("div");
    sharedShadowPane.appendChild(shadow);
    const map = {
      getPane: vi.fn((name: string) =>
        name === "foliplus-measure-graph" ? paneEl : shadowPaneEl,
      ),
      createPane: vi.fn(),
    };
    const pm = new PaneManager(map);
    // The surface books its shadow pane before pinning into it — the pin only
    // writes `options.shadowPane` for a lease it still holds.
    pm.ensurePane("foliplus-measure-graph-shadow", false, "measure");
    const renderer = { _container: document.createElement("div") };

    const layer = {
      getElement: () => icon,
      _shadow: shadow,
      options: {} as Record<string, unknown>,
      eachLayer: undefined,
    };
    Object.setPrototypeOf(layer, new window.L.Marker());

    pm.pinLateContent([
      {
        layer,
        paneName: "foliplus-measure-graph",
        renderer,
        shadowPaneName: "foliplus-measure-graph-shadow",
        owner: "measure",
      },
    ]);

    expect(icon.parentNode).toBe(paneEl);
    expect(shadow.parentNode).toBe(shadowPaneEl);
    expect(sharedShadowPane.children).toHaveLength(0);
    // The options write is what keeps a later `setIcon` re-creation inside
    // the layer's pane: Leaflet re-reads `options.shadowPane` in `_initIcon`.
    expect(layer.options.shadowPane).toBe("foliplus-measure-graph-shadow");

    // Second call: idempotent — both elements already where they belong, so
    // a reconcile re-run must not re-append (a re-append re-orders).
    pm.pinLateContent([
      {
        layer,
        paneName: "foliplus-measure-graph",
        renderer,
        shadowPaneName: "foliplus-measure-graph-shadow",
        owner: "measure",
      },
    ]);
    expect(icon.parentNode).toBe(paneEl);
    expect(shadow.parentNode).toBe(shadowPaneEl);
    expect(Array.from(shadowPaneEl.children)).toEqual([shadow]);
  });

  it("pinLateContent leaves the shadow in shadowPane when no shadow pane is declared", () => {
    // Declared-pane surfaces do not synthesize a shadow pane, so they pass no
    // `shadowPaneName` — the pin must not invent a destination for the shadow
    // (dropping it into the base pane would put it above the icons' pane
    // ladder, and into a pane whose styles the surface only partially owns).
    const paneEl = document.createElement("div");
    document.body.appendChild(paneEl);
    const shadowPane = document.createElement("div");
    const icon = document.createElement("img");
    const shadow = document.createElement("img");
    shadowPane.appendChild(shadow);
    const map = { getPane: vi.fn(() => paneEl), createPane: vi.fn() };
    const pm = new PaneManager(map);
    const renderer = { _container: document.createElement("div") };

    const layer = {
      getElement: () => icon,
      _shadow: shadow,
      options: {} as Record<string, unknown>,
      eachLayer: undefined,
    };
    Object.setPrototypeOf(layer, new window.L.Marker());

    pm.pinLateContent([
      { layer, paneName: "foliplus-measure-graph", renderer, owner: "test" },
    ]);

    expect(icon.parentNode).toBe(paneEl);
    expect(shadow.parentNode).toBe(shadowPane);
    expect(layer.options.shadowPane).toBeUndefined();
  });

  it("pinLateContent moves a GridLayer's container into the target pane", () => {
    // Tile basemaps are GridLayers: Leaflet appends their container to
    // `options.pane` once at addLayer, so rewriting options.pane alone never
    // moves the visible tiles. The pin must physically relocate the container
    // — otherwise every tile stays in the shared tilePane (z fixed at 200)
    // and base-basemap reorder cannot change what the user sees.
    const paneEl = document.createElement("div");
    document.body.appendChild(paneEl);
    const map = { getPane: vi.fn(() => paneEl), createPane: vi.fn() };
    const pm = new PaneManager(map);
    const renderer = { _container: document.createElement("div") };

    const container = document.createElement("div");
    container.className = "leaflet-layer";
    const layer = {
      getContainer: () => container,
      options: {} as Record<string, unknown>,
      eachLayer: undefined,
    };
    Object.setPrototypeOf(layer, new window.L.GridLayer());

    pm.pinLateContent([
      { layer, paneName: "foliplus-pane-1", renderer, owner: "test" },
    ]);

    expect(container.parentNode).toBe(paneEl);
    expect(layer.options.pane).toBe("foliplus-pane-1");
  });

  it("pinLateContent moves an ImageOverlay as the first child of its pane group", () => {
    // The first family into a pane creates the group; the image lands alone.
    const paneEl = document.createElement("div");
    document.body.appendChild(paneEl);
    const overlayPane = document.createElement("div");
    const map = {
      getPane: vi.fn((name: string) =>
        name === "foliplus-pane-1" ? paneEl : overlayPane,
      ),
      createPane: vi.fn(),
    };
    const pm = new PaneManager(map);
    const renderer = { _container: document.createElement("div") };
    const image = document.createElement("img");
    overlayPane.appendChild(image);
    const overlay = {
      _image: image,
      options: {} as Record<string, unknown>,
      eachLayer: undefined,
    };
    Object.setPrototypeOf(overlay, new window.L.ImageOverlay());

    pm.pinLateContent([
      { layer: overlay, paneName: "foliplus-pane-1", renderer, owner: "test" },
    ]);

    expect(Array.from(paneEl.children)).toEqual([image]);
  });

  it("pinLateContent moves an ImageOverlay's image into the target pane", () => {
    // ImageOverlay appends its <img> to `options.pane` once at addLayer; an
    // image that joined the map before the pin sits in the shared
    // `overlayPane`, invisible to the surface's z ladder and to every
    // pane-scoped focus rule (setZ writes panes, not the layer). Symmetric
    // with the GridLayer container branch: physically relocate the image.
    const paneEl = document.createElement("div");
    document.body.appendChild(paneEl);
    const overlayPane = document.createElement("div");
    overlayPane.className = "leaflet-overlay-pane";
    const map = {
      getPane: vi.fn((name: string) =>
        name === "foliplus-pane-1" ? paneEl : overlayPane,
      ),
      createPane: vi.fn(),
    };
    const pm = new PaneManager(map);
    const renderer = { _container: document.createElement("div") };

    const image = document.createElement("img");
    overlayPane.appendChild(image);
    const layer = {
      _image: image,
      options: {} as Record<string, unknown>,
      eachLayer: undefined,
    };
    Object.setPrototypeOf(layer, new window.L.ImageOverlay());

    pm.pinLateContent([
      { layer, paneName: "foliplus-pane-1", renderer, owner: "test" },
    ]);

    expect(image.parentNode).toBe(paneEl);
    expect(layer.options.pane).toBe("foliplus-pane-1");
    // Idempotent: a reconcile re-run must not re-append the image.
    pm.pinLateContent([
      { layer, paneName: "foliplus-pane-1", renderer, owner: "test" },
    ]);
    expect(Array.from(paneEl.children)).toEqual([image]);
  });
  it("pinLateContent is idempotent for a GridLayer already in the target pane", () => {
    const paneEl = document.createElement("div");
    document.body.appendChild(paneEl);
    const map = { getPane: vi.fn(() => paneEl), createPane: vi.fn() };
    const pm = new PaneManager(map);
    const renderer = { _container: document.createElement("div") };

    const container = document.createElement("div");
    paneEl.appendChild(container);
    const layer = {
      getContainer: () => container,
      options: {},
      eachLayer: undefined,
    };
    Object.setPrototypeOf(layer, new window.L.GridLayer());

    pm.pinLateContent([
      { layer, paneName: "foliplus-pane-1", renderer, owner: "test" },
    ]);

    // Not re-appended: appending an existing child re-orders it.
    expect(Array.from(paneEl.children)).toEqual([container]);
  });

  it("pinLateContent tolerates a GridLayer without getContainer", () => {
    // Leaflet mocks that strip the GridLayer implementation have no
    // getContainer; the pin must fall through without moving anything or
    // throwing, while still marking the layer handled.
    const paneEl = document.createElement("div");
    document.body.appendChild(paneEl);
    const map = { getPane: vi.fn(() => paneEl), createPane: vi.fn() };
    const pm = new PaneManager(map);
    const renderer = { _container: document.createElement("div") };

    const layer = { options: {} as Record<string, unknown>, eachLayer: undefined };
    Object.setPrototypeOf(layer, new window.L.GridLayer());

    expect(() =>
      pm.pinLateContent([
        { layer, paneName: "foliplus-pane-1", renderer, owner: "test" },
      ]),
    ).not.toThrow();
    expect(layer.options.pane).toBe("foliplus-pane-1");
  });
  it("pinLateShadows moves only marker shadows and writes options.shadowPane", () => {
    // The declared-container sweep: icons and paths keep their declarer's
    // pane assignment — only the shadows are reclaimed for the layer's own
    // shadow pane, and `options.shadowPane` keeps a later setIcon inside.
    const shadowPaneEl = document.createElement("div");
    document.body.appendChild(shadowPaneEl);
    const iconPaneEl = document.createElement("div");
    document.body.appendChild(iconPaneEl);
    const icon = document.createElement("img");
    const shadow = document.createElement("img");
    const sharedShadowPane = document.createElement("div");
    sharedShadowPane.appendChild(shadow);
    const map = {
      getPane: vi.fn((name: string) =>
        name === "foliplus-graph-shadow" ? shadowPaneEl : iconPaneEl,
      ),
      createPane: vi.fn(),
    };
    const pm = new PaneManager(map);
    // The sweep runs for the surface that booked the shadow pane.
    pm.ensurePane("foliplus-graph-shadow", false, "graph");

    const marker = {
      getElement: () => icon,
      _shadow: shadow,
      options: {} as Record<string, unknown>,
      eachLayer: undefined,
    };
    Object.setPrototypeOf(marker, new window.L.Marker());

    pm.pinLateShadows(marker as never, "foliplus-graph-shadow", "graph");

    expect(shadow.parentNode).toBe(shadowPaneEl);
    expect(sharedShadowPane.children).toHaveLength(0);
    expect(marker.options.shadowPane).toBe("foliplus-graph-shadow");
    // Idempotent: a reconcile re-run must not re-append the shadow.
    pm.pinLateShadows(marker as never, "foliplus-graph-shadow", "graph");
    expect(Array.from(shadowPaneEl.children)).toEqual([shadow]);
  });

  it("pinLateShadows walks a mixed tree and touches only markers", () => {
    const shadowPaneEl = document.createElement("div");
    document.body.appendChild(shadowPaneEl);
    const map = {
      getPane: vi.fn(() => shadowPaneEl),
      createPane: vi.fn(),
    };
    const pm = new PaneManager(map);
    pm.ensurePane("foliplus-graph-shadow", false, "graph");
    const icon = document.createElement("img");
    const shadow = document.createElement("img");
    const marker = {
      getElement: () => icon,
      _shadow: shadow,
      options: {} as Record<string, unknown>,
      eachLayer: undefined,
    };
    Object.setPrototypeOf(marker, new window.L.Marker());
    const path = {
      options: {} as Record<string, unknown>,
      eachLayer: undefined,
    };
    Object.setPrototypeOf(path, new window.L.Path());
    const group = {
      options: {},
      eachLayer: (cb: (l: unknown) => void) => {
        cb(path);
        cb(marker);
      },
    };

    pm.pinLateShadows(group as never, "foliplus-graph-shadow", "graph");

    // The path leaf answers the walk but takes no shadow write; the marker's
    // shadow moved.
    expect(path.options.shadowPane).toBeUndefined();
    expect(marker.options.shadowPane).toBe("foliplus-graph-shadow");
    expect(shadow.parentNode).toBe(shadowPaneEl);
  });

  it("pinLateShadows skips a null shadow pane name or a missing pane", () => {
    const map = { getPane: vi.fn(() => null), createPane: vi.fn() };
    const pm = new PaneManager(map);
    expect(() =>
      pm.pinLateShadows({ options: {} } as never, null, "graph"),
    ).not.toThrow();
    expect(() =>
      pm.pinLateShadows({ options: {} } as never, "gone-shadow", "graph"),
    ).not.toThrow();
  });

  it("pinLateShadows skips a leased shadow pane whose element left the map", () => {
    // The lease can outlive the element (a pane removed underneath us). The
    // move must not guess a destination: it returns like the missing-name
    // case, and leaves `options.shadowPane` unwritten.
    const panes: Record<string, HTMLElement> = {};
    const pm = new PaneManager(makeMap(panes));
    pm.ensurePane("foliplus-graph-shadow", false, "graph");
    const marker = {
      getElement: () => null,
      _shadow: document.createElement("img"),
      options: {} as Record<string, unknown>,
    };
    Object.setPrototypeOf(marker, new window.L.Marker());
    // Keep the lease, drop the element: `getPane` now answers null while
    // `leasedBy` still confirms the booking.
    delete panes["foliplus-graph-shadow"];

    expect(() =>
      pm.pinLateShadows(marker as never, "foliplus-graph-shadow", "graph"),
    ).not.toThrow();
    expect(marker.options.shadowPane).toBeUndefined();
  });

  it("pinLateShadows refuses a shadow pane another surface holds the lease on", () => {
    // A name is not ownership. If surface-a holds the shadow pane's lease,
    // surface-b's sweep must neither write `options.shadowPane` nor move a
    // shadow in: that write would migrate every one of b's marker shadows
    // into a's pane, which no pane write of b's could then reach back.
    const foreignPaneEl = document.createElement("div");
    document.body.appendChild(foreignPaneEl);
    const map = {
      getPane: vi.fn(() => foreignPaneEl),
      createPane: vi.fn(),
    };
    const pm = new PaneManager(map);
    pm.ensurePane("foliplus-graph-shadow", false, "surface-a");

    const shadow = document.createElement("img");
    const marker = {
      getElement: () => document.createElement("img"),
      _shadow: shadow,
      options: {} as Record<string, unknown>,
      eachLayer: undefined,
    };
    Object.setPrototypeOf(marker, new window.L.Marker());

    pm.pinLateShadows(marker as never, "foliplus-graph-shadow", "surface-b");

    expect(marker.options.shadowPane).toBeUndefined();
    expect(foreignPaneEl.children).toHaveLength(0);
    // The holder still writes.
    pm.pinLateShadows(marker as never, "foliplus-graph-shadow", "surface-a");
    expect(marker.options.shadowPane).toBe("foliplus-graph-shadow");
    expect(foreignPaneEl.children).toHaveLength(1);
  });
  it("pinLateContent skips the shadow pin when the shadow pane is not ours", () => {
    const paneEl = document.createElement("div");
    const foreignShadowPaneEl = document.createElement("div");
    const sharedShadowPane = document.createElement("div");
    document.body.appendChild(paneEl);
    document.body.appendChild(foreignShadowPaneEl);
    document.body.appendChild(sharedShadowPane);
    const icon = document.createElement("img");
    const shadow = document.createElement("img");
    sharedShadowPane.appendChild(shadow);
    const map = {
      getPane: vi.fn((name: string) =>
        name === "foliplus-pane-1"
          ? paneEl
          : name === "foliplus-pane-1-shadow"
            ? foreignShadowPaneEl
            : null,
      ),
      createPane: vi.fn(),
    };
    const pm = new PaneManager(map);
    // Held by another surface: no adoption, no lease for surface-b.
    pm.ensurePane("foliplus-pane-1-shadow", false, "surface-a");
    const renderer = { _container: document.createElement("div") };
    const marker = {
      getElement: () => icon,
      _shadow: shadow,
      options: {} as Record<string, unknown>,
      eachLayer: undefined,
    };
    Object.setPrototypeOf(marker, new window.L.Marker());

    pm.pinLateContent([
      {
        layer: marker,
        paneName: "foliplus-pane-1",
        renderer,
        shadowPaneName: "foliplus-pane-1-shadow",
        owner: "surface-b",
      },
    ]);

    // The icon still lands in the pane we do own ...
    expect(icon.parentNode).toBe(paneEl);
    // ... but the shadow write is refused, so the shadow stays where Leaflet
    // put it and no option points at a foreign pane.
    expect(marker.options.shadowPane).toBeUndefined();
    expect(shadow.parentNode).toBe(sharedShadowPane);
    expect(foreignShadowPaneEl.children).toHaveLength(0);
  });

  it("pinLateContent skips the DOM moves when the pane element is missing", () => {
    // A pane name that resolves to nothing (a destroyed pane, a mock): the
    // options write still marks the layer handled — the pane contract is
    // decided before the layer joins the map, so the DOM move is a no-op —
    // and every element branch (icon, shadow, image) must fall through
    // without a null parent landing in the batch.
    const icon = document.createElement("img");
    const shadow = document.createElement("img");
    const image = document.createElement("img");
    const overlayPane = document.createElement("div");
    overlayPane.appendChild(image);
    const map = {
      getPane: vi.fn((name: string) =>
        name === "foliplus-pane-1" ? null : overlayPane,
      ),
      createPane: vi.fn(),
    };
    const pm = new PaneManager(map);
    const renderer = { _container: document.createElement("div") };

    const marker = {
      getElement: () => icon,
      _shadow: shadow,
      options: {} as Record<string, unknown>,
      eachLayer: undefined,
    };
    Object.setPrototypeOf(marker, new window.L.Marker());
    const overlay = {
      _image: image,
      options: {} as Record<string, unknown>,
      eachLayer: undefined,
    };
    Object.setPrototypeOf(overlay, new window.L.ImageOverlay());

    expect(() =>
      pm.pinLateContent([
        {
          layer: marker,
          paneName: "foliplus-pane-1",
          renderer,
          shadowPaneName: "x",
          owner: "surface-1",
        },
        { layer: overlay, paneName: "foliplus-pane-1", renderer, owner: "test" },
      ]),
    ).not.toThrow();
    expect(marker.options.pane).toBe("foliplus-pane-1");
    expect(overlay.options.pane).toBe("foliplus-pane-1");
    expect(icon.parentNode).toBeNull();
    expect(shadow.parentNode).toBeNull();
    // The image stays where Leaflet put it — there is nowhere to move it to.
    expect(image.parentNode).toBe(overlayPane);
  });
  it("pinLateContent moves an ImageOverlay after markers of the same pane", () => {
    // The second family against one pane hits the existing markerGroups
    // entry: the image appends after the icons instead of replacing them.
    const paneEl = document.createElement("div");
    document.body.appendChild(paneEl);
    const map = { getPane: vi.fn(() => paneEl), createPane: vi.fn() };
    const pm = new PaneManager(map);
    const renderer = { _container: document.createElement("div") };

    const icon = document.createElement("img");
    const marker = {
      getElement: () => icon,
      options: {} as Record<string, unknown>,
      eachLayer: undefined,
    };
    Object.setPrototypeOf(marker, new window.L.Marker());
    const image = document.createElement("img");
    const overlay = {
      _image: image,
      options: {} as Record<string, unknown>,
      eachLayer: undefined,
    };
    Object.setPrototypeOf(overlay, new window.L.ImageOverlay());

    pm.pinLateContent([
      { layer: marker, paneName: "foliplus-pane-1", renderer, owner: "test" },
      { layer: overlay, paneName: "foliplus-pane-1", renderer, owner: "test" },
    ]);

    expect(Array.from(paneEl.children)).toEqual([icon, image]);
  });

  it("pinLateContent batches two GridLayers of one pane into a single append", () => {
    // The second GridLayer against the same target pane hits the already-
    // existing group (`markerGroups.has` true) and appends after the first.
    const paneEl = document.createElement("div");
    document.body.appendChild(paneEl);
    const map = { getPane: vi.fn(() => paneEl), createPane: vi.fn() };
    const pm = new PaneManager(map);
    const renderer = { _container: document.createElement("div") };

    const c1 = document.createElement("div");
    const c2 = document.createElement("div");
    const mk = (container: HTMLElement) => {
      const layer = {
        getContainer: () => container,
        options: {},
        eachLayer: undefined,
      };
      Object.setPrototypeOf(layer, new window.L.GridLayer());
      return layer;
    };

    pm.pinLateContent([
      { layer: mk(c1), paneName: "foliplus-pane-1", renderer, owner: "test" },
      { layer: mk(c2), paneName: "foliplus-pane-1", renderer, owner: "test" },
    ]);

    expect(Array.from(paneEl.children)).toEqual([c1, c2]);
  });

  it("pinLateContent skips the GridLayer move when the target pane is missing", () => {
    // getPane can return null for a pane name the registry still reports —
    // the GridLayer branch's `paneEl &&` guard short-circuits and nothing
    // moves, but the layer is still marked handled.
    const map = { getPane: vi.fn(() => null), createPane: vi.fn() };
    const pm = new PaneManager(map);
    const renderer = { _container: document.createElement("div") };

    const container = document.createElement("div");
    const layer = {
      getContainer: () => container,
      options: {} as Record<string, unknown>,
      eachLayer: undefined,
    };
    Object.setPrototypeOf(layer, new window.L.GridLayer());

    expect(() =>
      pm.pinLateContent([
        { layer, paneName: "foliplus-pane-1", renderer, owner: "test" },
      ]),
    ).not.toThrow();
    expect(layer.options.pane).toBe("foliplus-pane-1");
  });

  it("pinLateContent skips the GridLayer move when getContainer returns null", () => {
    // A GridLayer whose container was torn down before the pin runs: the
    // `tileContainer &&` guard falls through, no throw.
    const paneEl = document.createElement("div");
    document.body.appendChild(paneEl);
    const map = { getPane: vi.fn(() => paneEl), createPane: vi.fn() };
    const pm = new PaneManager(map);
    const renderer = { _container: document.createElement("div") };

    const layer = {
      getContainer: () => null,
      options: {} as Record<string, unknown>,
      eachLayer: undefined,
    };
    Object.setPrototypeOf(layer, new window.L.GridLayer());

    expect(() =>
      pm.pinLateContent([
        { layer, paneName: "foliplus-pane-1", renderer, owner: "test" },
      ]),
    ).not.toThrow();
    expect(layer.options.pane).toBe("foliplus-pane-1");
  });

  it("pinLateContent skips layers without a paneName", () => {
    const map = { getPane: vi.fn(), createPane: vi.fn() };
    const pm = new PaneManager(map);
    const layer = { options: {}, eachLayer: undefined };
    expect(() =>
      pm.pinLateContent([{ layer, paneName: null, renderer: null, owner: "test" }]),
    ).not.toThrow();
  });

  it("pinLateContent marks a layer handled even when the renderer container is missing", () => {
    const map = { getPane: vi.fn(), createPane: vi.fn() };
    const pm = new PaneManager(map);
    const layer = { options: {} as Record<string, unknown>, eachLayer: undefined };
    // A null renderer (e.g. tile layers with a paneName) previously skipped the
    // whole layer without setting options.pane, so a dirty surface
    // re-queued it on every reconcile. The options must still be marked handled.
    pm.pinLateContent([
      { layer, paneName: "foliplus-measure-graph", renderer: null, owner: "test" },
    ]);
    expect(layer.options.pane).toBe("foliplus-measure-graph");
  });
});
