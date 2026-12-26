// test/js/hostDouble.fixture.ts — one declaration of the two host stand-ins the
// suites drive: a fetch response and a 2D canvas context.
//
// Both were previously faked per file as a partial object behind a
// `as unknown as` double assertion. A double assertion says "this object is not
// checked against the type at all", so a fixture could drift away from the host
// contract (an `ok`-only response, a context missing the member production
// reads) with tsc still green. These factories keep the narrowing in one place:
// a real `Response` for fetch, and one declared subset object for the context.
import { type Mock, vi } from "vitest";

/** A JSON response. Production reads `ok`/`status`/`json()` off a suggestion or
 *  geocode fetch, so the double is a genuine `Response` (Node's own class) and
 *  none of those reads need a stand-in shape. */
const jsonResponse = (body: unknown): Response =>
  new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
  });

/** The context members a canvas suite spies on. Each is a plain `vi.fn()`, so a
 *  call site keeps reading `ctx.fillText.mock.calls` without a cast of its own. */
const CANVAS_SPY_MEMBERS = [
  "beginPath",
  "clearRect",
  "closePath",
  "drawImage",
  "fill",
  "fillRect",
  "fillText",
  "lineTo",
  "measureText",
  "moveTo",
  "restore",
  "roundRect",
  "save",
  "setTransform",
  "stroke",
  "strokeRect",
  "strokeText",
] as const;

type CanvasSpyMember = (typeof CANVAS_SPY_MEMBERS)[number];

/** The 2D context double: the real context, with the spied members narrowed to
 *  their mock so a suite can inspect the calls it made. */
type CanvasContextDouble = CanvasRenderingContext2D & {
  [K in CanvasSpyMember]: Mock;
};

/** A call site's own members: any real context member with the value it wants
 *  (a spy, a plain function, a scalar, or a stand-in canvas). Keys are checked
 *  against the context, so a typo cannot quietly add a member the double lacks;
 *  values stay loose because a suite overrides a method with a narrower stub. */
type CanvasContextOverrides = Partial<Record<keyof CanvasRenderingContext2D, unknown>>;

/** The context state every canvas suite starts from: the property values a
 *  freshly created context reports, so an override only names what it changes. */
const CANVAS_CONTEXT_DEFAULTS = {
  fillStyle: "",
  strokeStyle: "",
  globalAlpha: 1,
  lineWidth: 0,
  lineJoin: "",
  font: "",
  textAlign: "",
  textBaseline: "",
  globalCompositeOperation: "",
};

const canvasSpies = (): Record<CanvasSpyMember, Mock> => ({
  beginPath: vi.fn(),
  clearRect: vi.fn(),
  closePath: vi.fn(),
  drawImage: vi.fn(),
  fill: vi.fn(),
  fillRect: vi.fn(),
  fillText: vi.fn(),
  lineTo: vi.fn(),
  measureText: vi.fn(),
  moveTo: vi.fn(),
  restore: vi.fn(),
  roundRect: vi.fn(),
  save: vi.fn(),
  setTransform: vi.fn(),
  stroke: vi.fn(),
  strokeRect: vi.fn(),
  strokeText: vi.fn(),
});

/** A 2D context double. The one assertion is the test boundary itself: the DOM
 *  cannot hand out a real 2D context headlessly, so the assembled subset object
 *  is declared to be the context it stands in for. It is a single assertion
 *  (`as CanvasContextDouble`) rather than a `as unknown as` pair, so the object
 *  still has to overlap the context it claims to be. */
const canvasContextDouble = (
  overrides: CanvasContextOverrides = {},
): CanvasContextDouble => {
  const spies = canvasSpies();
  // The label suites read a 10px advance from measureText; set it once here so
  // no call site repeats the number, and a suite that needs another width
  // overrides it like any other member.
  spies.measureText.mockReturnValue({ width: 10 });
  return {
    canvas: document.createElement("canvas"),
    ...CANVAS_CONTEXT_DEFAULTS,
    ...spies,
    ...overrides,
  } as CanvasContextDouble;
};

export { canvasContextDouble, jsonResponse };
export type { CanvasContextDouble };
