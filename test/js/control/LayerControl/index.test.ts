// test/js/control/LayerControl/index — the panel-open feature stays wired at
// the one assembly point.
//
// `foliplus/js/control/LayerControl/index.ts` is the IIFE component entry: it
// constructs the control at import time and is excluded from coverage, so it is
// not imported here. The wiring invariant is a source pin, like the listener
// scan in test/js/listener-tracking.test.ts: the panel factory call must spread
// `panelOpenOptions(...)`, the options must come from the panelOpen module, and
// there must be exactly one panel construction (a second one would silently
// skip persistence). Behaviour is covered by the panelOpen browser scenario.
import { repoPath } from "#test/path.js";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const INDEX = readFileSync(
  repoPath("foliplus/js/control/LayerControl/index.ts"),
  "utf8",
);

describe("LayerControl panel-open wiring", () => {
  it("spreads panelOpenOptions into the panel factory call", () => {
    expect(INDEX).toMatch(
      /createPanelControl\(\{[\s\S]*?\.\.\.panelOpenOptions\(this\.mgr\.controlState, config\.panel_open\)[\s\S]*?\}\)/,
    );
  });

  it("imports panelOpenOptions from the panelOpen module", () => {
    expect(INDEX).toMatch(
      /import\s*\{[^}]*\bpanelOpenOptions\b[^}]*\}\s*from\s*"\.\/ui\/panelOpen\.js"/,
    );
    // One read of the control-state record per render; a second call would
    // register a second schedule/subscription.
    expect(INDEX.match(/panelOpenOptions\(/g)).toHaveLength(1);
  });

  it("builds exactly one panel", () => {
    expect(INDEX.match(/createPanelControl\(/g)).toHaveLength(1);
  });

  it("registers the bringToFront release as a cleanup instead of calling it", () => {
    // BaseControl.effect runs its setup immediately: passing the release
    // itself would release the patch right after the build succeeded.
    expect(INDEX).toMatch(/this\.effect\(\(\) => release\)/);
    expect(INDEX).not.toMatch(/this\.effect\(release\)/);
  });
});

describe("LayerControl single-owner entry", () => {
  it("claims the map owner before constructing the control", () => {
    expect(INDEX).toMatch(
      /claimLayerControlEntry\(map, config\.name, T\("single_control"\)\)/,
    );
    expect(INDEX.indexOf("claimLayerControlEntry(map")).toBeLessThan(
      INDEX.indexOf("new LayerControl("),
    );
  });

  it("constructs exactly one control and mounts no LayerAPI itself", () => {
    expect(INDEX.match(/new LayerControl\(/g)).toHaveLength(1);
    expect(INDEX.match(/\.addTo\(map\)/g)).toHaveLength(1);
    expect(INDEX).not.toMatch(/mountMapApi|ensureLayerAPI/);
  });
});
