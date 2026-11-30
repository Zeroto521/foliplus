// control/LayerControl/ui/listPanel/railSurfaceSync — dependency-free bridge from the surface state machine to the rail adapter.

type SurfaceSync = () => void;

const listeners = new WeakMap<object, SurfaceSync>();

const setRailSurfaceSync = (owner: object, sync: SurfaceSync | null): void => {
  if (sync) listeners.set(owner, sync);
  else listeners.delete(owner);
};

const notifyRailSurfaceSync = (owner: object): void => {
  listeners.get(owner)?.();
};

export { notifyRailSurfaceSync, setRailSurfaceSync };
