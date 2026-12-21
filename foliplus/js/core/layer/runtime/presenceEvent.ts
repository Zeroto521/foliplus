// core/layer/runtime/presenceEvent — the one REMOVED/DELETED announcement funnel.
//
// Registry retirement and component-owned delete are two different facts and
// keep two entry points, but both events leave through here so a control can
// never publish them beside the core owner. The caller keeps its own ordering
// and gate: REMOVED is announced after the view/derived/CHANGE sequence and
// only when a replacement did not re-register the id; DELETED is announced
// before the component wipe handlers run.
import {
  EVENTS,
  ORIGIN_KIND,
  SYSTEM_VIA,
  type SettledOperation,
} from "#core/event/index.js";

/** Announce a retired registry entry. The caller must not call this when the
 *  id was re-registered or a replacement owns it. */
const announceLayerRemoved = (id: string, operation: SettledOperation): void => {
  operation.emit(
    EVENTS.LAYER_RETIRED,
    { id },
    { kind: ORIGIN_KIND.SYSTEM, via: SYSTEM_VIA.TEARDOWN },
  );
};

/** Announce a component-owned delete BEFORE its wipe handlers run: the
 *  component clears its canvas/config from the event, LayerControl prunes
 *  after it. */
const announceLayerDeleted = (id: string, operation: SettledOperation): void => {
  operation.emit(
    EVENTS.LAYER_DELETED,
    { id },
    { kind: ORIGIN_KIND.SYSTEM, via: SYSTEM_VIA.TEARDOWN },
  );
};

export { announceLayerDeleted, announceLayerRemoved };
