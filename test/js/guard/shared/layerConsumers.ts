// test/js/guard/shared/layerConsumers - the one list of first-party controls
// that read layer state.
//
// A row is a name and a repo-relative directory. The consumer boundary guard
// scans the directory; the public-surface guard names the same controls when it
// injects a violation. Keeping the list here means a new consumer is one row,
// not a second copy in each guard. Paths stay repo-relative: each guard resolves
// them against its own root, so the list carries data, not an absolute checkout.

/** One first-party control that reads layer state through the public face. */
interface LayerConsumer {
  readonly name: string;
  readonly dir: string;
}

const LAYER_CONSUMERS: readonly LayerConsumer[] = [
  { name: "SearchControl", dir: "foliplus/js/control/SearchControl" },
  { name: "HeatmapControl", dir: "foliplus/js/control/HeatmapControl" },
  { name: "MeasureControl", dir: "foliplus/js/control/MeasureControl" },
  { name: "ExportControl", dir: "foliplus/js/control/ExportControl" },
];

/** The directory of one named consumer; a name outside the list is a caller
 *  bug, so it throws instead of silently scanning the wrong tree. */
const consumerDirOf = (name: string): string => {
  const row = LAYER_CONSUMERS.find(consumer => consumer.name === name);
  if (!row) throw new Error(`unknown layer consumer: ${name}`);
  return row.dir;
};

export { LAYER_CONSUMERS, consumerDirOf };
export type { LayerConsumer };
