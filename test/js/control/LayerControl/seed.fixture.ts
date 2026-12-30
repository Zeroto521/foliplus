// test/js/control/LayerControl/seed.fixture - the one typed seed boundary for LayerControl tests.
import { asDouble } from "#test/fixture.js";
import type { LayerRecord } from "#core/layer/index.js";
import { LayerController } from "#control/LayerControl/controller.js";

/** A test layer seed: only the fields a case cares about. The fixture
 *  boundary fills the rest; call sites never write a bare `as any`. An index
 *  signature keeps fixture-only fields such as `filter` from failing the excess
 *  property check, and the cast lives only at the seed()/seeds() boundary. */
export type LayerSeed = { id: string; [field: string]: unknown };

export const seed = (row: LayerSeed): LayerRecord => asDouble<LayerRecord>(row);

export const seeds = (rows: readonly (LayerSeed | LayerRecord)[]): LayerRecord[] =>
  rows as LayerRecord[];

/** The one controller constructor for tests: seeds go through the typed
 *  boundary above instead of a partial object cast at every call site. */
export const createController = (
  map: any,
  data: readonly (LayerSeed | LayerRecord)[] = [],
  opts?: any,
  filterFrame?: any,
): LayerController => new LayerController(map, seeds(data), opts, filterFrame);
