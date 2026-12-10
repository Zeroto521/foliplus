// test/js/guard/shared/guardProbes — the injected inputs each guard's checker must report.
//
// Registered at import time; guardHygiene.test.ts imports this module and runs
// every probe. Each probe reuses the guard's own checker from the shared
// modules, never a copy, so a probe cannot stay green while its guard drifts.
import { authorNameWriteSites } from "./authorNameScan.js";
import { overDepthDoc, overDepthKeys } from "./depthClampCheck.js";
import { registerGuardProbe } from "./guardHygiene.js";
import { priorityChainViolations } from "./invariantRegistry.js";
import { bareProvenance } from "./styleProvenance.js";

registerGuardProbe({
  name: "author-name-single-write:second-write",
  violations: () =>
    authorNameWriteSites(
      "foliplus/js/control/LayerControl/ui/context.ts",
      [
        "const applyNameProjection = () => {",
        "  layerInfo.authorName = name;",
        "};",
      ].join("\n"),
    ),
});

registerGuardProbe({
  name: "nested-depth-clamp:over-depth-input",
  violations: () => overDepthKeys(overDepthDoc()),
});

registerGuardProbe({
  name: "style-provenance-literal:bare-literal",
  violations: () => bareProvenance('return "none";'),
});

registerGuardProbe({
  name: "invariant-registry:priority-chain-reorg",
  violations: () =>
    priorityChainViolations(
      "const merged = intent ?? layerInfo.declared;",
      "foliplus/js/control/injected/priority.ts",
    ),
});
