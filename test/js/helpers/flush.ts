// test/js/helpers/flush.ts — one macrotask yield for tests that wait on timer callbacks.
//
// A test that awaits this yields exactly one zero-delay timer: every callback
// queued before it (product timers, I/O continuations) runs, and the test
// resumes in a later macrotask. That is deliberately NOT Promise.resolve():
// a microtask hop would leave callbacks scheduled behind the current one
// pending and change what the test observes. Under fake timers advance the
// clock instead of awaiting this (the timer never fires otherwise).

/** Resolve after one macrotask (a zero-delay timer). */
const flushMacrotask = (): Promise<void> =>
  new Promise(resolve => setTimeout(resolve, 0));

export { flushMacrotask };
