# Custom geocode providers

`SearchControl(provider=<dict>)` describes a custom geocode API with plain
data: endpoint templates, optional headers and an optional `normalize` mapping.
The normalizer turns a raw API response into the shape foliplus expects. It is
**declarative data, not JavaScript source**: the map author writes one
expression tree per operation, Python validates the tree while the map is being
built, and the browser interprets the compiled tree without evaluating strings.

This is a v0.5 **Breaking** contract change. Earlier versions accepted an
arrow-function source string in `normalize.suggest` / `search` / `reverse` and
evaluated it in the browser. Those strings are now rejected at construction with
a `ValueError`, and there is no migration path or compatibility read: rewrite
the normalizer as data using the operators below.

## Trust boundary

The expression tree is never code. The runtime compiler accepts only JSON
literals and single-key `$op` objects from the closed set below; unknown
operators or keys, functions, bare arrays, prototype names and oversized trees
are rejected. Evaluation is a bounded recursive walk with own-property reads
only. There is no `eval`, no `new Function`, no dynamic import and no string
timer in the geocode extension surface, so declared normalizers work under a
strict Content-Security-Policy that forbids `unsafe-eval`. The same evaluation
layer is the one future extension registration (`#1776`) must reuse; it must
not grow a second normalizer or accept source strings.

## Schema

`normalize` is a mapping with any of the three optional slots `suggest`,
`search` and `reverse`. An absent slot keeps the provider's default (no
mapping). Each slot is one **expression**:

- a JSON literal: string, finite number, boolean or `null` (a string literal is
  valid inside an expression tree, but a bare string at the slot root is
  rejected as legacy source);
- or an object with exactly one `$op` key:

| Operator    | Operand                          | Result over the response value                                                  |
| ----------- | -------------------------------- | ------------------------------------------------------------------------------- |
| `$get`      | path string, e.g. `$.a.b[0].c`   | own-property read; missing or non-container hops answer `undefined`             |
| `$index`    | `[expression, non-negative int]` | the element at that array index, else `undefined`                               |
| `$first`    | expression                       | first element of an array, else `undefined`                                     |
| `$last`     | expression                       | last element of an array, else `undefined`                                      |
| `$map`      | `{from, to}`                     | maps each element of an array through `to`; a non-array `from` answers `[]`     |
| `$coalesce` | array of expressions             | first value that is neither `null` nor `undefined`                              |
| `$default`  | `[expression, fallback]`         | `expression` unless it is nullish, then `fallback`                              |
| `$concat`   | array of expressions             | concatenates primitive string forms; objects and nullish values contribute `""` |
| `$toString` | expression                       | string form of a string/number/boolean, else `undefined`                        |
| `$toNumber` | expression                       | finite number or numeric string as a number, else `undefined`                   |
| `$object`   | `{key: expression, ...}`         | a plain object built from the evaluated fields                                  |
| `$array`    | array of expressions             | an array of the evaluated items                                                 |

Paths start with `$` for the whole response. Only own properties are read, so a
path cannot reach inherited members. `$get` path segments and `$object` keys may
not be `__proto__`, `constructor` or `prototype`. A declared key such as
`toString` reads the response's own value. It never reads the inherited
`Object.prototype` member.

### Limits

| Limit              | Value                                   |
| ------------------ | --------------------------------------- |
| Expression depth   | 32 levels                               |
| Expression nodes   | 256 per spec (all slots)                |
| `$get` path length | 512 characters                          |
| Forbidden names    | `__proto__`, `constructor`, `prototype` |

Expressions must be nested through operators: a bare array is not an
expression (use `$array`) and a function value is rejected. Numbers must be
finite.

### Example

```python
import folium
from foliplus import SearchControl

m = folium.Map()
SearchControl(
    provider={
        "id": "myapi",
        "base_url": "https://api.example.com",
        "search": {"url": "/search?q={q}", "params": {}},
        "normalize": {
            "suggest": {
                "$map": {
                    "from": {"$get": "$.features"},
                    "to": {
                        "$object": {
                            "lng": {"$index": [{"$get": "$.geometry.coordinates"}, 0]},
                            "lat": {"$index": [{"$get": "$.geometry.coordinates"}, 1]},
                            "display_name": {
                                "$coalesce": [
                                    {"$get": "$.properties.display_name"},
                                    {"$get": "$.properties.name"},
                                    "",
                                ]
                            },
                        }
                    },
                }
            },
            "search": {"$first": {"$get": "$.results"}},
            "reverse": {"$default": [{"$get": "$.display_name"}, ""]},
        },
    }
).add_to(m)
```

The Python `normalize` shape is generated into the TypeScript `ProviderConfig`
type from the same schema as the other CONFIG fields: `ProviderConfig.normalize`
is typed as `NormalizerSpec` from `core/geocode/normalizer.ts`. Python and the
TypeScript compiler validate the same cases, pinned by the shared fixtures in
`test/data/core/geocode/normalizer_cases.json`.

## Error policy

- **Invalid configuration fails loudly at initialization.** Python raises
  `ValueError` from `SearchControl(...)` naming the provider and path
  (`[foliplus] invalid normalizer spec for provider "<id>": ...`). A payload
  that reaches the browser without Python's gate, such as hand-edited CONFIG,
  fails in `compileNormalizer` with the same shape of message. A legacy arrow
  source reports `normalize.<slot> must be a declarative expression, not
source`.
- **Bad remote responses degrade quietly in data but warn once.** The
  evaluator is total over JSON: missing paths and wrong value kinds answer
  `undefined`/`[]`, and the existing output filters still decide what becomes a
  result (`toItems` requires numeric coordinates and a display name, `search`
  takes the first item, `reverse` keeps only strings). Only a hostile value
  whose property read throws fails evaluation; that slot logs one warning per
  provider and slot and returns the documented empty value (`suggest: []`,
  `search: null`, `reverse: ""`) without flooding the console.
- **Invalid provider specs warned once and fall back.** Both the shared runtime
  geocoder and `SearchControl` keep their existing fallback to the built-in
  Nominatim provider when a provider spec cannot be resolved; the fallback logs
  one warning per invalid spec with the provider id and reason.
- **Output is still validated.** The interpreter's value is not trusted
  further than any provider's response: `toItems` / first-item / string checks
  run after every evaluation.

## Caching and cost

`compileNormalizer` validates and compiles a `NormalizerSpec` into three pure
slot walkers once per CONFIG object; `providerFromConfig` caches the built
provider in a `WeakMap` keyed by the `ProviderConfig` object identity (the
compiled normalizer lives inside that provider). Repeated suggestions, searches and reverse lookups reuse the
same provider and never re-parse or rebuild an expression tree. A discarded
CONFIG is collectable. Per-response cost is one bounded tree walk (at most 256
nodes) over the response, O(items × expression size) for `$map`; no layer or
point geometry passes through the normalizer.

## Runtime scope

Geocoding is **one page/Figure-level instance**, not one per map:

- every map on the page shares one provider registry, one suggestion cache
  (bounded: 24 h TTL, 500 entries) and one throttle queue per provider identity;
- `map.foliplus.geocodeProvider` only selects that map's default provider; it
  does not create a per-map cache, queue or registry (see {doc}`public-api`).

Third-party provider registration is not part of this version's public surface;
that extension question is deferred to #1776. The declarative `NormalizerSpec`
above is the only custom-provider configuration surface, and no code is executed
from it.
