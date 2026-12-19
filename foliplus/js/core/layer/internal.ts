// core/layer/internal — the single internal entry into the filter runtime.
//
// Deliberately NOT re-exported from core/layer/index.ts (the public tier
// barrel). The import-boundary allowlist admits exactly one plugin-side file:
// control/LayerControl/controller.ts, the LayerAPI implementation owner that
// binds the LayerDoc persistence adapter. Every other plugin reaches filters
// only through the public LayerAPI filter slot; the static guard
// (test/js/guard/map-api-mount-registry) pins that set and injects RED for a
// new importer.
import { bindFilterPersistence } from "./runtime/filterRuntime.js";

export type { FilterRuntime } from "./runtime/filterRuntime.js";
export { bindFilterPersistence };
