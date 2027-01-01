// core/value/string — the core-facing name of the one string gate.
//
// The single implementation lives in platform/string.ts: the persistence kernel
// may import only relative kernel modules or #platform/*, so the shared
// predicates sit in the platform tier (they have no DOM, Leaflet or config
// dependency). This module is a thin re-export that keeps the core value
// barrel's export surface and every existing consumer unchanged; no predicate
// is spelled here.
import { isNonBlankString, isNonEmptyString, isString } from "#platform/string.js";

export { isNonBlankString, isNonEmptyString, isString };
