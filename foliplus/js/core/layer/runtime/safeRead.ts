// core/layer/runtime/safeRead — one guarded read for hostile third-party objects.
//
// A layer or carrier from another realm can expose getters that throw. Every
// capability query is a question over unknown objects, so one throwing read
// must answer "absent", never abort the walk. Shared so a third caller reuses
// this instead of growing a third try/catch copy.
const safeRead = <T>(read: () => T | undefined): T | undefined => {
  try {
    return read();
  } catch {
    return undefined;
  }
};

export { safeRead };
