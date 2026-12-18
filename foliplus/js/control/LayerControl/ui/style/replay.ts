// control/LayerControl/ui/style/replay — a neutral bridge that lets one style dimension
// schedule a re-apply of another dimension's face without importing the other
// dimension module. The style dimensions form a DAG (fill → border derives
// from the leaf's current fill); a direct fill ↔ border import would be a
// cycle. The bridge knows neither dimension: the face owner (border)
// registers its replay here, keyed by UI + face, and the writer (fill)
// asks for it by face. The callback takes the layerId the writer just
// committed, because a replay is only ever scheduled for one layer.
import type { LayerUI } from "../surface.js";
import { type SchedulerFace, scheduleStyleDimApply } from "./styleBag.js";

/** A replay callback: re-run the owning dimension's apply for one layer. */
type FaceReplay = (layerId: string) => void;

/** Weak key so a torn-down UI is collectable: this table is only read by key
 *  (no iteration), so nothing needs the strong reference a Map would keep. */
const replays = new WeakMap<LayerUI, Map<SchedulerFace, FaceReplay>>();

/** Register (or replace) the replay callback for a UI + face. The caller is
 *  the face owner; it should register once per UI (idempotent — the last
 *  registration wins). */
const registerFaceReplay = (
  ui: LayerUI,
  face: SchedulerFace,
  run: FaceReplay,
): void => {
  let byFace = replays.get(ui);
  if (!byFace) {
    byFace = new Map();
    replays.set(ui, byFace);
  }
  byFace.set(face, run);
};

/** Schedule a re-apply of a registered face for one layer. No-op when the
 *  face has no registered replay (nothing owns that face yet). */
const replayFace = (ui: LayerUI, layerId: string, face: SchedulerFace): void => {
  const run = replays.get(ui)?.get(face);
  if (!run) return;
  scheduleStyleDimApply(face, layerId, () => run(layerId), { owner: ui });
};

/** Per-UI "this layer's declared style has already been replayed" gate. A
 *  declared dimension paints once on attach, but the provenance sweep also
 *  runs on folds and renames — the paint is idempotent yet an O(N) walk the
 *  sweep must not repeat. Create one gate per dimension; the per-UI WeakMap
 *  lets a torn-down control's set be collected. */
type ReplayGate = {
  has: (ui: LayerUI, layerId: string) => boolean;
  mark: (ui: LayerUI, layerId: string) => void;
};

const createReplayGate = (): ReplayGate => {
  const replayed = new WeakMap<LayerUI, Set<string>>();
  return {
    has: (ui, layerId) => replayed.get(ui)?.has(layerId) ?? false,
    mark: (ui, layerId) => {
      let painted = replayed.get(ui);
      if (!painted) {
        painted = new Set();
        replayed.set(ui, painted);
      }
      painted.add(layerId);
    },
  };
};

export { createReplayGate, registerFaceReplay, replayFace };
