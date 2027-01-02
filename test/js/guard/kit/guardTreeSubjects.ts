// test/js/guard/kit/guardTreeSubjects - the guard-tree registration table.
//
// One entry per repo-wide guard under test/js/guard: the guard stem and what it
// protects. It lives here (not in the toolchain guard) so every meta-guard asks
// "is this guard registered" against one table; the toolchain guard owns the
// layout rules that consume it.

const GUARD_TREE_SUBJECTS: Record<string, string> = {
  "component-identity-stem":
    "each control declares one identity stem; the derived namespace, id prefix and storage suffix stay one set and no override goes stale",
  "control-logger-name":
    "control loggers take their prefix from CONFIG.name and shared ui loggers never claim a component name; no hardcoded control name or generic foliplus literal, with a live allowlist",
  "control-multiplicity":
    "one first-party control instance per map: every defineControl caller is a roster entry inheriting one owner policy, multi is an exact empty allowlist, and the first-party default stays single while public registerOwner stays multi",
  "css-token-reference":
    "every var(--foliplus-*) in foliplus/css resolves to a token.css declaration or a fallback/allowlisted dangling hook; a typo'd or retired token degrades the theme silently otherwise; every z-index declaration reads a --foliplus-z-index-* token or an exact counted local allowlist entry, so bare global values cannot slip past the token.css local-vs-global policy",
  "event-producer-boundary":
    "component-owned and custom wire events only leave through the owner capability; raw bus imports stay an exact, shrinking migration debt list",
  "codecov-config-single-source":
    "the codecov thresholds have one source; a fallback constant would be a second place that can disagree",
  "budget-single-source":
    "bundle/test-size/module-size/perf budgets have one table (script/budget.json); every entry has a consumer that still reads it and compares through the budget reference rather than a threshold literal, and a stale entry or stale literal allowance fails",
  "visibility-aggregate-single-call":
    "the role table has one filler (refreshAggregates) and one predicate call site",
  "layerapi-sunset":
    "the G5 DOM allowance, its horizons and the reason policy; split by aspect from the contract guard",
  "asbuilt-claims":
    "the design's as-built claims are executable: retired symbols stay zero-hit in production code, one row per claim with a teeth sample and no allowlist",
  "geocode-no-dynamic-code":
    "the geocode extension surface executes no strings: eval/new Function/string timers are banned with one reviewed legacy exception and a stale check",
  "whitespace-table":
    "the host-union whitespace table has one JSON source; the generated JS table and both readers stay in step with it",
  "content-change-subscription":
    "the content funnel has one terminal event, one narrow View-reading subscriber, and no count -> content edge",
  "content-kind-vocabulary":
    "layers/canvas/color/custom live in CONTENT_KIND and every SurfaceContent/SurfaceContentOptions tag derives from it; no bare literal kind tag reaches the factory unions",
  "filter-write-frame":
    "panel filter writes are coalesced per source per frame; public setFilter and teardown flush, dispose drops",
  "filter-predicate-cache":
    "compiled filter predicates and the leaf-set memo key by filter content, never layer identity, with one invalidation funnel",
  "layer-kind-vocabulary":
    "tile/vector/canvas/solid/cluster/custom live in LAYER_KIND and LayerKind derives from it; no bare KIND token reaches core or tests",
  "layer-kind-descriptor":
    "the layer-kind facts table has one source: LAYER_KIND_DESCRIPTOR owns each kind's hasFeatureTree fact and NO_FEATURE_TREE_KINDS derives from it, so the no-feature-tree exclusion set cannot drift from the descriptor",
  "model-type-face":
    "the model type face is used or it is not a face: every type exported from model/type.ts has two production consumers, is referenced inside type.ts, or carries a reviewed allowlist reason, and runtime/type.ts never re-exports a model type",
  "layer-children-order-param":
    "childrenOf's dormant explicit-order arm has no production caller; a new one must be a reviewed decision",
  "role-vocabulary":
    "the role vocabulary is one ROLE table with exactly overlay/base; a third value or a renamed key fails instead of drifting through persisted order documents",
  "filter-kind-vocabulary":
    "filter AST/dimension kinds come from FILTER_KIND; no raw enum/range/atom literal reaches a consumer",
  "filter-op-vocabulary":
    "filter atom ops come from FILTER_OP; its union type and runtime validator derive from the one table",
  "dimension-registry":
    "dimensions and their intent keys live in one core DIMENSION_REGISTRY; control-side LIVE/STYLE_KEYS/PARSE_OVERRIDE derive from it",
  "capability-profile":
    "every LayerCapabilities slot is answered by CAPABILITY_PROFILE or a reasoned non-profile allowlist (label / isRelocatable / hasBounds), with no stale entry",
  "filter-host-registration":
    "every filter host registers through the declared set of call sites with exact counts, and the filter sub-contract documents the entry",
  "filter-source-unique":
    "a filter source is one layer-level channel: first-party registrations use a reviewed layer-unique name, never a raw or another control's reserved source",
  "locale-injection":
    "one translator construction per control: createTranslator is called only by defineControl, once, and translate only prefixes its base",
  "provider-kind-vocab":
    "built-in geocode provider kinds come from PROVIDER_KIND; registry keys, factory kinds and identity keys never spell a raw literal",
  "command-type-vocabulary":
    "command types come from the dispatcher vocabulary; controller and command modules never spell a raw type literal",
  "type-import-query":
    'foliplus/js has no type-position import("...").translate; a module\'s dependency contract is its top-level import type, counted by AST never by grep',
  "type-import-style":
    "a declaration whose named specifiers are all type-only is `import type { ... }`; mixed imports stay one inline declaration, counted by AST never by grep",
  "core-control-boundary":
    "the eight core/control concerns have one declared owner each; production scans keep core free of control imports and pin the recorded timer, overlay, bus and DOM sites",
  "view-change-hint":
    "LAYER_VIEW_CHANGED hints come from the one hint-kind table, and internal event names never reach public docs or snippets",
  "event-payload-contract":
    "the event dictionary, the typed payload map and the policy table name exactly the same events; an event added to one without the others is RED",
  "state-derived-event-emitter":
    "each state-derived layer event has exactly one declared emitter per file (a shrinking migration debt list), so a control cannot keep a raw bus write beside the core owner",
  "skip-todo-allowlist":
    "every skipped or todo test is a reviewed baseline entry; a new skip or a removed one must update the baseline",
  "presence-command":
    "registration, retirement and delete docs are built by core presence commands; the controller only sends runtime facts through one apply funnel",
  "platform-teardown":
    "platform teardown runs through finalize instead of a hand-written cleanup loop, so one throwing step cannot leave the rest bound",
  "option-row-a11y":
    "option role/tabindex/aria-selected paint has one owner; consumers never write the contract by hand",
  "duplicate-word":
    "prose never repeats a word; legitimate collisions are allowlisted one by one with a reason",
  "heatmap-starting-selection":
    "Heatmap Reset never reopens the one-shot starting selection; the empty-source hint is decided in one module",
  "aggregate-funnel-writes":
    "visibility-input writes stay in the funnels that bump panelVersion; folds never invalidate aggregates",
  "panel-row-sequence":
    "panel DOM row order is a projection of the resolved View, never a second registry walk",
  "revision-funnel":
    "revision bumps only at declared content/visibility funnels; legacy sites are a burn-down admission list",
  "decision-record":
    "the design note's open-question rows have one machine copy with a status and a pointer",
  "reveal-consumer":
    "the reveal UI intent borrows the shared scroll, highlight-class and duration primitives; uiIntent words are UI_INTENT members with one REVEAL write in public reveal()",
  "label-read-funnel":
    "the label merge and delegated provider-key translation live only in core/layer/resolve/dimension/label; no second table or hand-written label field list",
  "label-write-funnel":
    "every user label write goes through the label owner and the core intent seam; only the controller write and the load-time seed touch the config manager",
  "fold-store-accessor":
    "fold opinions live on ListPanel; consumers read and write them only through its accessor methods, never the raw maps",
  "layerapi-contract":
    "the LayerApi capability table is one frozen object referenced by both implementations; an advertised register bit stays false until its implementation lands",
  "layerapi-contract.deferred-card":
    "a deferred v1 slot is tracked by its own workstream card, never a card already spent on a G3 admission",
  "layerapi-facts-producer":
    "the export-facts producer resolves a layer by key (registry.get), never by scanning the layers array",
  "module-strong-map":
    "module-level strong maps never key on runtime objects; the object-key vocabulary is the tree's own weak keys plus host seeds, and each allowance is exact with a stale check",
  "module-top-declarations":
    "module-level data constants (non-function const/let/var) stay before the first top-level function/class; function-valued consts are exempt, and the exact late class-bootstrap and eager-container cases are a reasoned, stale-checked allowlist",
  "layerapi-privileged-face":
    "the public LayerApi is classified slot by slot (read/write/register/factory/action) with no privileged exception, every read slot's recursive type closure is plain data (Leaflet, DOM, LayerRecord and functions are failures), no slot is optional, and the public type module exports only contract types",
  "layer-public-surface":
    "first-party controls import only the public LayerApi surface from core/layer; internal named imports need a carded, non-stale admission",
  "layerdoc-single-record":
    "the aggregated LayerDoc record keeps one key, one timer and one debounce value; no production code reads a pre-aggregation key outside the one-shot cleanup",
  "persistence-kernel-ownership":
    "the generic kernel names no component or record key and imports only the platform tier; each durable record is registered from exactly its owner module and controls never import each other",
  "hidden-filter-read-source":
    "the leaf hidden mask has one read facade; no direct hiddenIndex reads or compatibility set views elsewhere",
  "row-order-invariance":
    "DOM rows item-by-item equal View.rows per role; DOM is an id read face, not an order or ownership oracle",
  "dom-state-readback":
    "the domain layer reads no persisted UI intent back from the DOM; physical HIDDEN reads are allowlisted with reasons and stale entries fail",
  "face-dim-vocabulary":
    "every paint-face word is a dimension word or the one documented stroke/border alias; no silent face/dimension drift",
  "drag-row-source":
    "the drag path resolves row identity, ownership and order from the committed row frame; drag.ts reads no DOM attribute and scans no DOM rows",
  "resolve-once":
    "the order resolve facade is called once per apply; no second projection or control-side resolve call",
  "invariant-registry":
    "the section 8 invariant registry names one owner guard per invariant, declares only live probes, and derives the #5 priority-chain scan",
  "controller-size":
    "controller.ts raw lines only ratchet down; every controller split batch lowers the pin and regrowth fails",
  "underscore-prefix":
    "own JS identifiers do not use a leading underscore reserved for Leaflet private APIs",
  "async-liveness":
    "async continuations must not outlive the component that mounted them",
  "author-name-single-write":
    "the captured layer author name has exactly one write site at registry creation",
  "declared-present-option":
    "presentDeclared takes named registryRole/base options; the core command run step is its only direct caller",
  "filter-doc-boundary":
    "filter intents live in LayerDoc.layers[id].filter[source] with one shape; no second mirror, raw namespace or revision write",
  "filter-condition-ownership":
    "condition slots have one writer and explicit ownership; no raw helper, owned:false or control-layer model access",
  "bare-timer":
    "delayed work goes through the timer owner, not a bare setTimeout/setInterval/rAF",
  "bare-dom-write-budget":
    "bare DOM writes stay at or below the reviewed per-file budget and carry a dom-exempt reason",
  "body-mount-guard":
    "statically recognizable direct/optional/parent-prop document.body mounts carry a body-mount-exempt reason; variable aliases remain review-only",
  "bool-naming":
    "boolean declaration names carry a boolean prefix: a bare adjective or participle bool (active, focused, destroyed) is renamed to isX/hasX/canX in the whole production tree and in test/js, against exact burn-down allowlists (production: external Leaflet option; tests: production getter/record fields the shapes mirror)",
  "comparison-string-literal":
    "string literals in ===/!==/case comparison positions cannot repeat across production unless an as const vocabulary table owns the value or the exact reasoned allowlist names it (host protocol, compile-time union tags); the allowlist is stale-checked and an injected repeated literal is RED",
  "browser-snippet":
    "every browser probe is cited by a consumer and no two probes share a body",
  "config-contract-key":
    "the CONFIG payload keeps one snake_case key spelling across Python and JS",
  "map-api-mount-registry":
    "every map.foliplus field mount is declared in the single owner registry and goes through its helpers",
  "config-default-fallback":
    "no JS-side \`??\` default on a required CONFIG field once a control is migrated",
  "config-default-parity":
    "live JS default constants stay equal to the generated Python schema fixture",
  "style-provenance-literal":
    "StyleProvenance is one STYLE_PROVENANCE vocabulary; only its two emit blocks are pinned, not the generic word none",
  "captier-literal":
    "capability tiers are one CAP_TIER vocabulary; capability slots name CapTier/NativeOrNoneTier/PaneOrNoneTier and never re-spell the union",
  "export-phase-vocabulary":
    "ExportPhase is one EXPORT_PHASE table in ExportControl/type.ts and its ModeManager claim one EXPORT_MODE_CLAIM table in ExportControl/manager.ts, the transparent-color pair lives only in ExportControl/util.ts isTransparentColor, StyleWriteStatus is one STYLE_WRITE_STATUS table, placement SIDE is one SIDE table, and the folder drop zone is one DROP_ZONE table; no consumer file re-spells any of them",
  "provenance-vocabulary":
    "provenance names and values use author/declared/intent; no retired user/declaration spelling in production modules",
  "config-entry-contract":
    "control entries bind only their own registered Config<Name>; no foreign/unknown config type or ComponentConfig leak in the control layer",
  "config-narrowing":
    "every control narrows CONFIG to its own generated Config<Name> schema",
  "data-attribute-contract":
    "data-* contract attribute names are spelled only at their single owner constant",
  "declared-key-sync":
    "the declared-key vocabulary is one set across Python key.py, JS declared/const.ts and the runtime accepted FOLIPLUS_KEYS set, and no bare declaration-key literal reaches a reader",
  "deep-relative-path":
    "no source or test file reaches outside its own subtree with two or more ../ segments in an import/export/require/dynamic-import specifier — the #test/#core/#control/… aliases are the single source for where a shared module lives",
  "geometry-read-points":
    "listed layout-read functions keep a fixed number of geometry reads independent of row/label/chip count",
  "geometry-predicate-single-source":
    "point/path geometry-family membership has one home in core/layer/geometry; other instanceof L.* (direct, window/globalThis-qualified or direct-alias) classifications must be reasoned carrier boundaries or fail, with stale/reason-length allowlist checks and injected RED",
  "order-vocabulary":
    "the order-domain kind/key-prefix vocabulary is single-sourced in model/kind.ts + const.ts ROLE, not spelled as bare layer/folder/group/overlay/base literals",
  "rail-vocabulary":
    "rail row kinds, interaction/fold/occupant/event values, and data-foliplus-* attributes stay in railVocabulary.ts rather than drifting as bare literals",
  "rail-css-channel":
    "rail painting reads only vocabulary data attributes and the one sanctioned JS class; a bare :hover or panel selector cannot become a second state path",
  "rail-listener-scope":
    "rail pointer wakeups use the one delegated container listener; a row-bound listener becomes a second wake path",
  "derived-barrier":
    "derived-state projections run only through the invalidateDerived barrier",
  "derived-caches":
    "the six declared derived caches keep every write in its declared funnel and exactly one invalidation source; a terminal event channel keeps a consumer",
  "derived-field-write-points":
    "the LayerRecord filter/type mirrors are written only in their controller funnel functions",
  "kind-dictionary-drift":
    "the write-kind tables are pinned key-by-key, every union discriminant with a matching as const table derives from the table instead of a bare literal copy, and every main union discriminant is named kind",
  "multi-write-storage":
    "every persistent storage two functions can write is declared with one commit funnel, a revision gate or a precise exemption; a new second writer cannot go unaudited",
  "export-decoupling": "ExportControl must not reference LayerControl internals",
  "control-note-vocabulary":
    "control docstrings, row section titles and value assertions stay pinned",
  "aria-contract-single-source":
    "ARIA state contracts have one writer; consumers cannot set their own",
  "effect-handler-table":
    "the apply side-effect handlers stay in one static, ordered table; apply.ts never calls a port directly or resolves twice",
  "clamp-single-source":
    "the clamp composite (Math.max/min wrapping the opposite Math.min/max) has one home in platform/math clamp; any raw composite anywhere in foliplus/js is RED except the exact allowlist (core/layer/resolve/dimension/zoomRange.ts dynamic bounds, PR #2690 write-scope originalColor)",
  "finite-predicate-single-source":
    "the finite-number gate (typeof number && Number.isFinite) has one definition in core/value/finite; no second copy or local binding anywhere in foliplus/js except the exact tier-blocked allowlist (ui/slider/index.ts), every consumer imports it",
  "file-header":
    "the canonical file header stays on every registered module, every script/ tool and every control/ module",
  "crs-conversion-boundary":
    "toWgs84/fromWgs84 calls stay in registered CRS boundary modules; new boundaries need a reason",
  "crs-type-literal":
    "BD09 / GCJ02 / WGS84 is one CRS_TYPE vocabulary in core/geo/coord.ts, never a bare quoted literal elsewhere",
  "file-name-case":
    "TS module filenames stay lower-camelCase; test/fixture stems use the same case rule and legacy PascalCase files are burn-down only",
  "file-name-singular":
    "test module file names are singular: every word segment of a test file stem is singular, with an exact stale-checked legacy-plural burn-down table and injected RED names",
  "fold-arrow": "how far a row is opened is one state, not a per-arrow copy",
  "jinja-inert":
    "production TypeScript stays inert inside the Jinja template that inlines it: no ES # private identifier (minified into {#) and no literal {# in raw text, comments and strings included",
  "generated-id-vocabulary":
    "generated DOM id prefixes stay pinned to their class-name owners",
  "trigger-a11y":
    "the combobox-trigger ARIA identity attributes are spelled only in applyTriggerA11y; adapters route through it",
  "glyph-prefix-guard":
    "the panel glyph prefix is single-sourced while the author prefix stays free-form",
  "panel-rank-single-source":
    "every panel priority derives from the one rank table; no hand-filled rank or rank-dropping port",
  "overlay-registration":
    "injected overlay registrars reach the shared registry instead of being no-ops",
  "placement-read-write":
    "placement geometry is measured before any style write, and full DOM rebuilds are justified",
  "keyboard-ownership":
    "Arrow/Escape handling goes through the shared keyboard primitive",
  "layer-view-facade":
    "the public layer view derives from one facade resolve and is never re-resolved or re-sorted",
  "leading-underscore-boundary":
    "the `_` identifier prefix is Python-only (NV-13): foliplus/js keeps no own-code leading-underscore name, only the external-contract names (Leaflet private members, build-injected __FOLIPLUS_* constants, the __folium_color data key) in the exact files that legitimately read them, against a precise stale-checked allowlist",
  "lifecycle-verb-vocabulary":
    "remove/delete/destroy/dispose/retire are the only lifecycle verbs, each production name is pinned, legacy synonyms cannot grow, and no bare release/teardown/cleanup/unmount identifier exists in production, tests or scripts (empty allowlist by contract; stale or short injected entries are RED)",
  "listener-guard":
    "raw listener registrations carry an adjacent // listener-exempt: comment",
  "layer-consumer-boundary":
    "first-party layer consumers read only public LayerApi/event projections, never panel DOM, core internals, registry read-back or raw map walks",
  "marker-color-preset":
    "MARKER_COLOR_PRESET_HEX stays self-consistent in both directions",
  "marker-icon-set-icon-guard":
    "marker icon writes flow only through the whitelisted setLeafIcon call site",
  "mock-specifier": "every vi.mock/vi.doMock specifier resolves to a real file",
  "mode-blocking-declaration":
    "every registered component declares a mode role and the blocking matrix is derived, never hand-written",
  "nested-depth-clamp":
    "an over-deep order document is clamped to the render depth cap without dropping its leaves",
  "naming-convention":
    "the core naming rules: pure camelCase with abbreviations as words, first-letter propriety per identifier kind, no snake_case JS identifiers, and UPPER_SNAKE for module/class-level static-data constants and plain object-literal tables, against a burn-down baseline",
  "script-naming":
    "the script/ toolchain naming shape: regex constants end _RE, module-level constant tables are UPPER_SNAKE, UPPER_SNAKE never holds a function, mutable caches stay camelCase, repo-relative path constants end _FILE/_PATH/_REL, and no local parseArgs shadows the shared arg-parser, against a stale-checked allowlist",
  "script-check-registration":
    "every script/check module is registered on a real gate surface (package.json, .pre-commit-config.yaml, a workflow, the Makefile, script/README.md), imported as a shared helper, or allowlisted with a reason and a live reference; a guard wired nowhere fails",
  "no-underscore-param":
    "named _x parameters never reappear in foliplus/js; bare positional _ and __ are legal",
  "query-api-facade":
    "the query read facade stays read-only and the controller keeps one applyCommand write funnel",
  "order-write-funnel":
    "order document writes stay in the apply funnel; direct doc/node mutation and registry reorder bypasses are rejected",
  "assignment-schema":
    "placement provenance is the closed declared/intent vocabulary with intent as the legacy default and invalid values repaired to intent",
  "placement-provenance":
    "placement provenance words come only from PLACEMENT_SOURCE; no bare legacy user/restored/declaration source in core/layer code",
  "prototype-assembly":
    "no Object.assign prototype build in foliplus/js outside the controlled defineControl assembly",
  "order-source":
    "the layer_doc order domain is the single source of panel order / map z / panel blocks; legacy order representations and registry reorder mutations are gone",
  "order-row-shape":
    "nested row facts stay declared and emitted by the real rail projection, not hand-copied into consumers",
  "twin-literal-sync":
    "every cross-language twin literal is pinned from one subjects table with its extras",
  "typeof-object-single-source":
    'the typeof-object check has one home in platform/object (isObjectLike for a non-null object, asObject for a plain record); a raw `typeof x === "object"` anywhere in foliplus/js is a second answer and is RED, except the exact PR #2690 write-scope allowlist (core/persistence/record.ts, core/persistence/kernel.ts, core/layer/runtime/filterRuntime.ts)',
  "typeof-string-single-source":
    'the typeof-string gate has one implementation in platform/string (isString / isNonEmptyString / isNonBlankString), which every consumer imports directly (the value barrel does not re-export it); a raw `typeof x === "string"` anywhere in foliplus/js is a second answer and is RED, with a zero allowlist',
  "selected-class-guard": "the selected-class spelling has one owner per widget",
  "select-write-single-source":
    "programmatic select writes and change dispatch go through one ui helper, never a hand-rolled copy in a control",
  "single-source-primitives":
    "every registered single-source primitive (the #1407 trio plus the per-map lifecycle and the prototype-safe key vocabulary) keeps exactly one definition and one copy of every driftable shape in foliplus/js",
  "slider-inset": "the slider half-thumb offset is one token, not a repeated calc",
  "row-frame-commit":
    "panel row creation, clearing and movement go through commitRowFrame; no second structural writer",
  "row-identity":
    "every row builder emits the shared .foliplus-row identity class, and role-header rows are first-class in it",
  "state-class-vocabulary":
    "bare state class tokens (is-on/loading/visible/open) are written only through their single-source owner",
  "storage-key-scope":
    "every persisted record key derives from the per-map storage scope",
  "ui-state-not-in-doc":
    "UI-local state stays out of both persisted records; fold opinions live only in the control-local record",
  "storage-key-vocabulary":
    "every storage-key suffix is a module-local STORAGE_SUFFIX constant, never an inline literal",
  "persisted-state-ownership":
    "every storage suffix has an owner and a state classification; an unclassified key or a stale row fails",
  "style-dimension-cycle":
    "the border and fill style dimensions do not form a module cycle",
  "task-number-drift":
    "internal task identifiers never leak into source, tests or comments",
  "teardown-step-name":
    "every semantic event derives one unique, greppable teardown step name",
  "test-path-mirror": "the test tree mirrors the production tree in both directions",
  "test-write-isolation":
    "tests write only under temp roots; no test injects a fixture into the live checkout",
  "tracked-ignored-file":
    "no tracked file matches an ignore rule; a failed scan is a problem, not an empty pass",
  "v8-ignore": "v8-ignore comments stay on the lines they claim",
  vocabulary:
    "LayerRole is the single word for the overlay/base grouping, with no middle-layer vocabulary",
  "not-to-throw-ban":
    "not.toThrow alone is not a coverage claim: new occurrences are banned, exemptions need a reason and a real assertion, and the always-true resolves/rejects form is forbidden",
  "throw-prefix":
    "every production Error throw carries its module's [name] prefix via log.msg or an already-prefixed message; pure model/resolve invariants are an exact, stale-checked allowlist",
  "silent-catch-attribution":
    "every catch in core/layer that neither rethrows, reports through the module logger nor hands the error on is a reviewed, stale-checked entry; a new silent catch is RED",
  "no-direct-console":
    "console output exists only in platform/log.ts; every other production module reports through a Logger",
  "no-generic-logger-name":
    "a logger names its producer: the library-wide foliplus name is allowed only by an exact, stale-checked cross-stack allowlist",
  "no-test-only-seam":
    "production code carries no test-only member or TEST-ONLY marker; zero allowlist, so an existing seam is debt to remove rather than an exemption",
  "menu-state-css":
    "the shared menu item state (hover/press/disabled/selected) is declared only in common/menu.css; other common stylesheets cannot redeclare its selectors or menu-row token bodies",
  "listener-tracking":
    "tracked listener registrations in foliplus/js stay accounted: no untracked listener land outside the reviewed surfaces",
  "toolchain-guard":
    "the toolchain layout contract: script module surface, the #script alias, eslint scoping and script naming stay as registered",
  "import-boundary":
    "the JS layer import-boundary rules (foliplus/js): a layer imports only itself and layers below it, the test/js barrel stays shallow, and core/layer runtime never reaches resolve",
  "platform-vocabulary":
    "the platform tier keeps no product or cross-control vocabulary in its content: control class names, the layer API, the lifecycle/registry API and the event vocabulary never appear in a host primitive (comments masked)",
  "index-word":
    "the array-subscript index word is index, never idx: whole-word idx is banned across foliplus/js, foliplus/**/*.py and script/** (comments masked), with orderCommand.ts as the one reviewed, stale-checked exception",
  "filter-store-single-source":
    "the generic filter has one source on the layer record and one shared store seam; the controller keeps no layerFilters mirror and filter persistence never bypasses the shared store",
  "intent-axis-typed-read":
    "string/number intent axes narrow through the store's typed readers only (getString/getNumber on LayerIntentStore); explicit 0 and empty string stay live, wrong-typed stored values read undefined",
  "host-double-cast":
    "the whole test/js tree is scanned by AST for two host double assertions - `as unknown as typeof fetch` and `as unknown as CanvasRenderingContext2D` - with zero allowlist; both doubles come from the typed factories in test/js/hostDouble.fixture.ts",
  "layer-api-member-prefix":
    "every LayerApi member is a read (get*/view), a predicate (is*/has*/can*), an allowed action verb, or a data property; a resolve* member is banned because resolve functions are pure projections, not a public surface member",
  "type-name-verb-prefix":
    "an operation-verb-prefixed type name ends with a product suffix (Options/Result/Context/Outcome/Failure/Ports/Pane/Spec); a noun object type never takes an operation verb prefix, with a reviewed, stale-checked allowlist",
  "version-matrix":
    "the Python floor, the CI python matrix boundary pair, setup-node's package.json pin source, and the engines.node / @types/node / .nvmrc majors keep one relation each, failing closed when a field cannot be parsed",
  "global-surface-contract":
    "the flat window.foliplus surface is one source of truth (script/build/global-surface.mjs) pinned against the runtime Object.assign keys, scan-registry public modules, the Foliplus interface members, the public-api page table and the setup mock — a member added or removed in only one of the five places is RED",
  "abbreviated-type-name":
    "type and interface names never end in the abbreviated Opts/Ctx suffixes (Fn is exempt), and exported fields named opts/ctx/mgr/el/fn are an exact (name, file) allowlist whose three mgr entries are the non-null manager accessors paired with the nullable manager backing slot, with a reason, a stale check and injected RED probes",
};

export { GUARD_TREE_SUBJECTS };
