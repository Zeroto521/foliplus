// test/js/ui/panelHost.fixture — shared DOM setup for the panelHost suites.
//
// setup.js provides L.DomEvent mocks (disableClickPropagation, etc.), but
// panel.js also needs on/off/stop. The stub delegates to real DOM
// addEventListener so click handlers actually fire, and the per-test DOM reset
// keeps every suite's document body empty between cases.
import { vi } from "vitest";

/** The shared L.DomEvent stub instance every suite's assertions look at. */
export const domEvent = window.L.DomEvent;

/** Install the L.DomEvent on/off/stop stubs for one test file. */
export const installDomEventStub = (): void => {
  const stub = domEvent as unknown as {
    on: (el: HTMLElement, event: string, fn: EventListener) => void;
    off: (el: HTMLElement, event: string, fn: EventListener) => void;
    stop: (event: Event) => void;
  };
  stub.on = vi.fn((el, event, fn) => el.addEventListener(event, fn));
  stub.off = vi.fn((el, event, fn) => el.removeEventListener(event, fn));
  stub.stop = vi.fn();
};

/** Empty the document body after a case so panels cannot leak between tests. */
export const resetDom = (): void => {
  document.body.innerHTML = "";
};

/** Drop focus before a case tears down its DOM (a11y focus-return suites). */
export const blurActive = (): void => {
  (document.activeElement as HTMLElement | null)?.blur?.();
};
