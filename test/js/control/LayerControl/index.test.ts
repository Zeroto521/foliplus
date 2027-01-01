// test/js/control/LayerControl/index — the panel-open feature stays wired at
// the one assembly point.
//
// `foliplus/js/control/LayerControl/index.ts` is the IIFE component entry: it
// constructs the control at import time and is excluded from coverage, so it is
// not imported here. The wiring invariant is a source pin, like the listener
// scan in test/js/guard/listener-tracking.test.ts: the panel factory call must spread
// `panelOpenOptions(...)`, the options must come from the panelOpen module, and
// there must be exactly one panel construction (a second one would silently
// skip persistence). Behavior is covered by the panelOpen browser scenario.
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
      /createPanelControl\(\{[\s\S]*?\.\.\.panelOpenOptions\(this\.mgr\.controlState, config\.isPanelOpen\)[\s\S]*?\}\)/,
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

  it("registers the bringToFront disposer as a cleanup instead of calling it", () => {
    // BaseControl.effect runs its setup immediately: passing the disposer
    // itself would dispose the patch right after the build succeeded.
    expect(INDEX).toMatch(/this\.effect\(\(\) => dispose\)/);
    expect(INDEX).not.toMatch(/this\.effect\(dispose\)/);
  });
});

describe("LayerControl single-owner entry", () => {
  it("has no private entry gate: the shared owner policy is the only gate", () => {
    // The gate lives in BaseControl.onAdd / core/controlIdentity, driven by
    // the defineControl default (multiplicity "single"). A control-local
    // pre-check or a "multi" override would fork that one policy again.
    expect(INDEX).not.toMatch(/claimLayerControlEntry/);
    expect(INDEX).not.toMatch(/single_control/);
    expect(INDEX).not.toMatch(/multiplicity\s*:\s*"multi"/);
  });

  it("constructs exactly one control and mounts no LayerApi itself", () => {
    expect(INDEX.match(/new LayerControl\(/g)).toHaveLength(1);
    expect(INDEX.match(/\.addTo\(map\)/g)).toHaveLength(1);
    expect(INDEX).not.toMatch(/mountMapApi|ensureLayerApi/);
  });
});
