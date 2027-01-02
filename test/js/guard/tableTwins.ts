// test/js/guard/tableTwins — cross-language table twin subjects kept out of
// the main twin-literal-sync table so that file stays under the test-size cap.
import { type TwinSubject, assertCrossLangLiteral } from "./crossLangLiteral.js";
import { jsObjectValues, pyLiteralWords } from "./normalizerTwins.js";
import { expect } from "vitest";

const JS_MEASURE_CONST = "foliplus/js/control/MeasureControl/const.ts";
const JS_PROVIDER_KIND = "foliplus/js/core/geocode/kind.ts";
const PY_SEARCH = "foliplus/control/SearchControl.py";

export const TABLE_TWIN_SUBJECTS: readonly TwinSubject[] = [
  {
    name: "measure export data formats",
    reason:
      "the Python Measure ExportDataFormat literal and the JS EXPORT_FORMAT table name the same data formats",
    py: {
      file: "foliplus/control/MeasureControl.py",
      locator: /ExportDataFormat\s*=\s*Literal\[([^\]]+)\]/,
    },
    js: {
      file: JS_MEASURE_CONST,
      locator: /const EXPORT_FORMAT = \{([^}]+)\} as const;/,
    },
    compare: (py, js) => {
      assertCrossLangLiteral(
        JSON.stringify(pyLiteralWords(py)),
        JSON.stringify(jsObjectValues(js)),
        "measure export data formats",
      );
    },
    extras: [
      {
        name: "keeps the two data formats the measure export offers",
        run: py => {
          expect(pyLiteralWords(py)).toEqual(["geojson", "csv"]);
        },
      },
    ],
  },
  {
    name: "geocode provider ids",
    reason:
      "the Python Search ProviderId literal and the JS PROVIDER_KIND table name the same built-in providers",
    py: {
      file: PY_SEARCH,
      locator: /ProviderId\s*=\s*Literal\[([^\]]+)\]/,
    },
    js: {
      file: JS_PROVIDER_KIND,
      locator: /const PROVIDER_KIND = \{([^}]+)\} as const;/,
    },
    compare: (py, js) => {
      assertCrossLangLiteral(
        JSON.stringify(pyLiteralWords(py)),
        JSON.stringify(jsObjectValues(js)),
        "geocode provider ids",
      );
    },
    extras: [
      {
        name: "keeps the three built-in providers the geocoder offers",
        run: py => {
          expect(pyLiteralWords(py)).toEqual(["nominatim", "photon", "pelias"]);
        },
      },
    ],
  },
];
