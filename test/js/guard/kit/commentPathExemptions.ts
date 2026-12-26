// test/js/guard/kit/commentPathExemptions - generated/external comment-path exemption rows.
//
// Data only: the predicate and the aggregate stale check live in
// test-path-mirror.test.ts. Every row carries a reason; the guard fails
// when a row matches no live scanned reference (except rows marked
// liveOk, which defend the external Jinja2/folium protocol surface).

export type ExemptionRule =
  | { kind: "prefix"; value: string; reason: string; liveOk?: boolean }
  | { kind: "substring"; value: string; reason: string; liveOk?: boolean }
  | { kind: "exact"; value: string; reason: string; liveOk?: boolean }
  | {
      kind: "fileToken";
      file: string;
      token: string;
      reason: string;
      liveOk?: boolean;
    };

const GENERIC_ROWS: ReadonlyArray<readonly [string, string, string?]> = [
  ["p", "foliplus/.build/", "generated build output"],
  ["p", "foliplus/dist", "generated dist output"],
  ["p", "foliplus/css", "CSS tree, not a TS/Python source"],
  ["p", "foliplus/_whitespace.json", "generated data table named as emit input"],
  ["p", "test/data/", "test data fixtures, not source"],
  [
    "s",
    "jinja2/",
    "external Jinja2 protocol path (defensive; zero live hits by design)",
  ],
  [
    "s",
    "folium/",
    "external folium protocol path (defensive; zero live hits by design)",
  ],
  ["s", "Fake.ts", "fictional fixture path quoted by a guard"],
  ["s", "does-not-exist", "fictional fixture path quoted by a guard"],
  ["s", "core/x.js", "fictional fixture path quoted by a guard"],
  ["s", "platform/x.js", "fictional fixture path quoted by a guard"],
  ["s", "foliplus/x.js", "fictional fixture path quoted by a guard"],
  ["s", "probe.test.ts", "fictional fixture path quoted by a guard"],
  ["p", "script/README.md", "smoke-wheel doc names generated sibling scripts"],
  [
    "p",
    "script/check/smoke-wheel.py",
    "smoke-wheel doc names generated sibling scripts",
  ],
  ["p", "script/foliplus.py", "smoke-wheel doc names generated sibling scripts"],
  ["p", "script/folium.py", "smoke-wheel doc names generated sibling scripts"],
  ["p", "test_smoke_wheel.py", "smoke-wheel doc names its own test module"],
  ["p", "test_arg_alias", "style-check doc names its alias test modules"],
  ["p", "script/stylesheet", "generic template placeholder"],
  ["p", "script/CSS", "generic template placeholder"],
  ["p", "script/link", "generic template placeholder"],
  ["e", "mojibake_check.py", "bare sibling module name in a guard test"],
  ["e", "test_smoke_wheel.py", "bare test module name in guard prose"],
  ["e", "test_asset.py", "bare test module name in guard prose"],
  ["e", "_assets.py", "bare module name in guard prose"],
  ["e", "keys.py", "bare module name in guard prose"],
  ["e", "warnings.py", "bare module name in guard prose"],
];

const FILE_TOKEN_ROWS: ReadonlyArray<readonly [string, string]> = [
  ["test/js/guard/file-name-case.test.ts", "test/fixture"],
  ["test/js/script/build/import-scan.test.ts", "core/solo2.js"],
  ["test/js/script/build/import-scan.test.ts", "core/solo3.js"],
  ["foliplus/js/platform/iconClassName.ts", "platform/icon.ts"],
  ["test/js/script/build/import-scan.test.ts", "platform/ico.js"],
  ["test/js/script/build/import-scan.test.ts", "platform/store2.js"],
  ["test/js/script/build/import-scan.test.ts", "platform/fromjs.js"],
  ["test/js/script/build/import-scan.test.ts", "platform/hidden.js"],
  ["test/js/script/build/import-scan.test.ts", "platform/unused.js"],
  ["test/js/script/build/import-scan.test.ts", "core/typed.js"],
  ["test/js/script/build/import-scan.test.ts", "core/geo.js"],
  ["test/js/script/build/import-scan.test.ts", "platform/geo2.js"],
  ["test/js/script/import-boundary.test.ts", "core/gone.js"],
  ["test/js/script/import-boundary.test.ts", "core/kept.js"],
  ["test/js/script/build/global-namespace-plugin.test.ts", "core/index.js"],
  ["test/js/script/build/scan-registry.test.ts", "core/index.js"],
  ["test/js/script/import-boundary.test.ts", "core/index.js"],
  ["test/js/script/build/global-namespace-plugin.test.ts", "platform/index.js"],
  ["test/js/script/import-boundary.test.ts", "core/nope/comment.js"],
  ["test/js/script/import-boundary.test.ts", "core/layer/model/other.js"],
  ["test/js/script/build/registry-assert.test.ts", "ui/index/index.js"],
  ["test/js/script/check/class-owner.test.ts", "foliplus/js/test/x.ts"],
  ["test/js/script/import-boundary.test.ts", "foliplus/js/core/geo/pin.ts"],
  ["test/js/script/check/test-size.test.ts", "test/js-relative"],
  ["test/js/guard/layerdoc-single-record.test.ts", "foliplus/js-relative"],
  [
    "test/js/ui/listbox/dropdown.test.ts",
    "test/python/HeatmapControl/test_dropdown_panel.py",
  ],
  ["test/python/guard/test_component_registry.py", "control/a/b/index.ts"],
  ["foliplus/js/ui/className/schemePickerClassName.ts", "ui/rampForm.ts"],
  ["script/check/dropdown-overlay-guard.mjs", "ui/rampForm.ts"],
  ["script/check/duplicate-class-def.mjs", "ui/panelClassName.ts"],
  ["script/check/form-class-literal.mjs", "ui/formClassName.ts"],
  ["script/check/form-class-literal.mjs", "foliplus/js/ui/formClassName.ts"],
  ["foliplus/js/control/HeatmapControl/ui/panel.ts", "ui/dropdown.ts"],
  ["foliplus/js/control/LayerControl/ui/style/index.ts", "ui/style.ts"],
  ["test/python/guard/test_hint.py", "core/hint.ts"],
  ["foliplus/js/core/overlay/overlayRegistry.ts", "core/overlay.ts"],
  ["foliplus/js/control/LayerControl/const.ts", "core/layer/z"],
  ["foliplus/js/control/MeasureControl/mode/marker.ts", "core/geo/locationMarker.ts"],
  ["test/js/guard/filter-host-registration.test.ts", "core/layer/internal.ts"],
  ["foliplus/js/ui/className/panelClassName.ts", "platform/ui/core"],
  [
    "test/python/control/LayerControl/shell/test_lifecycle.py",
    "layer/paneName/iconSvg/name/role",
  ],
  ["test/js/guard/single-source-primitives.test.ts", "layer/folder/role"],
  [
    "foliplus/js/control/LayerControl/ui/listPanel/railVocabulary.ts",
    "layer/folder/group",
  ],
  ["test/python/guard/test_locale.py", "ui/noun.ts"],
  ["script/check/style_check.py", "ui/focus.ts"],
  ["test/python/script/check/test_style_check.py", "ui/focus.ts"],
  ["script/check/style_check.py", "ui/dismiss.ts"],
  ["test/js/guard/heatmap-starting-selection.test.ts", "ui/scan.ts"],
  ["foliplus/js/core/layer/runtime/revisionStore.ts", "ui/state.ts"],
  ["test/js/guard/order-vocabulary.test.ts", "ui/panel.ts"],
  ["foliplus/js/core/layer/model/layer.ts", "ui/apply.ts"],
  ["test/js/control/LayerControl/ui/listPanel/rowView.test.ts", "ui/rowView.ts"],
  ["test/js/control/LayerControl/ui/listPanel/visibility.test.ts", "ui/visibility.ts"],
  ["foliplus/js/ui/listbox/dropdown.ts", "ui/form.css"],
  ["foliplus/js/ui/listbox/dropdown.ts", "ui/menu.css"],
  ["test/python/guard/test_locale.py", "ui/listPanel/drag.ts"],
  ["foliplus/js/core/layer/command/dimensionRegistry.ts", "ui/style/dimTable.ts"],
  ["test/js/guard/order-vocabulary.test.ts", "ui/style/declaredFace.ts"],
  ["foliplus/js/core/leaflet/glyphSource.ts", "control/LayerControl/ui/style/glyph.ts"],
  ["foliplus/js/core/layer/runtime/traverse.ts", "core/leafletAdapter.js"],
  ["test/js/fixture.ts", "core/leafletAdapter.test.ts"],
  ["script/build/codecov-bundle-upload.mjs", "script/codecov-bundle-upload.mjs"],
  ["script/build/global-namespace-plugin.mjs", "core/index.ts"],
  ["test/js/script/build/scan-registry.test.ts", "core/index.ts"],
  ["test/js/script/build/global-namespace-plugin.test.ts", "core/index.js"],
  ["test/js/script/build/scan-registry.test.ts", "core/index.js"],
  ["test/python/control/LayerControl/test__opacity.py", "_face.py"],
  ["test/python/control/LayerControl/test__opacity.py", "_layer.py"],
  ["foliplus/control/LayerControl/_opacity.py", "_layer.py"],
  ["foliplus/control/HeatmapControl/_spec.py", "control.py"],
  ["foliplus/control/LayerControl/_collect.py", "control.py"],
  ["foliplus/control/LayerControl/_spec.py", "control.py"],
  ["test/python/control/LayerControl/test__spec.py", "control.py"],
  ["script/tool/new-control.mjs", "test/python/guard/test_locale.py"],
  ["test/python/control/LayerControl/shell/test_shell.py", "test_locale.py"],
  ["test/js/script/import-boundary.test.ts", "platform/ui/core/root"],
  ["test/python/script/check/test_docstring_check.py", "control.py"],
  ["test/python/script/check/test_docstring_check.py", "Foo.py"],
  [
    "test/js/control/ExportControl/renderer/index.test.ts",
    "test/js/core/layer/carrier.test.ts",
  ],
  ["test/js/control/HeatmapControl/render/canvas.test.ts", "test/js/LayerControl/ui"],
  [
    "test/python/control/LayerControl/shell/test_panel_browser.py",
    "test/js/browser/LayerControl/panel_open_",
  ],
  [
    "test/js/script/build/scan-registry.public.test.ts",
    "test/js/script/build/public-runtime-surface",
  ],
  ["foliplus/js/core/value/ramp.ts", "ui/style/fillValue.ts"],
  [
    "test/js/control/ExportControl/session.geotiff.test.ts",
    "control/ExportControl/geotiff",
  ],
  [
    "test/js/control/HeatmapControl/ui/control.test.ts",
    "control/HeatmapControl/ui/clearSelection",
  ],
  [
    "test/js/control/LayerControl/controller.batch.test.ts",
    "test/js/control/LayerControl/controller.filter.batch",
  ],
  [
    "test/js/core/layer/command/dispatch.presence.test.ts",
    "test/js/core/layer/command/presence-command",
  ],
  ["test/js/guard/presence-command.test.ts", "test/js/guard/presence-command"],
  [
    "test/js/core/layer/command/present.test.ts",
    "test/js/core/layer/command/assignment",
  ],
  ["test/js/core/layer/model/filterIntent.test.ts", "core/layer/model/filters"],
  [
    "test/js/core/layer/runtime/viewChange.test.ts",
    "test/js/core/layer/command/viewChange",
  ],
  [
    "test/js/core/leaflet/markerIcon/index.apply.test.ts",
    "test/js/core/leaflet/markerIcon/markerIcon.apply.test.ts",
  ],
  [
    "test/js/core/leaflet/markerIcon/index.author.test.ts",
    "test/js/core/leaflet/markerIcon/markerIcon.author.test.ts",
  ],
  [
    "test/js/core/leaflet/markerIcon/index.build.test.ts",
    "test/js/core/leaflet/markerIcon/markerIcon.build.test.ts",
  ],
  [
    "test/js/core/persistence/record.ownership.test.ts",
    "test/js/core/persistence/pathOwnership",
  ],
  ["test/js/guard/test-path-mirror.test.ts", "test/js/guard/foo-bar"],
  ["test/js/guard/test-path-mirror.test.ts", "test/js/.../ui/style/apply"],
  ["test/js/guard/test-path-mirror.test.ts", "test/js/.../ui/apply.test.ts"],
  ["test/python/guard/test_path_mirror.py", "_x.py"],
  ["test/python/guard/test_path_mirror.py", "test__x.py"],
  ["test/python/guard/test_path_mirror.py", "test/python/_x"],
  [
    "test/js/control/LayerControl/ui/style/index.labels.test.ts",
    "core/labelField.test.ts",
  ],
  [
    "test/js/control/MeasureControl/manager/index.frame.test.ts",
    "test/js/control/MeasureControl/manager/filter.frame",
  ],
  ["test/js/control/LayerControl/ui/lifecycle.test.ts", "ui/lifecycle.ts"],
  ["foliplus/js/control/LayerControl/const.ts", "ui/lifecycle.ts"],
  ["test/js/control/LayerControl/ui/lifecycle.teardown.test.ts", "ui/lifecycle.ts"],
  ["test/js/guard/test-path-mirror.test.ts", "ui/lifecycle.ts"],
  [
    "test/js/guard/codecov-config-single-source.test.ts",
    "test/js/script/check/codecov-config.single-source",
  ],
  ["test/js/script/build/bundle-size-check.test.ts", "script/bundle-size-check.mjs"],
];

/** One row per live exemption class: generated outputs, external
 *  protocols (jinja2/folium are marked liveOk defensive rows), and
 *  deliberately fictional fixtures, plus one exact file+token pair
 *  per historical fixture reference. */
export const GENERATED_EXTERNAL_RULES: ReadonlyArray<ExemptionRule> = [
  ...GENERIC_ROWS.map(([k, value, reason]): ExemptionRule => ({
    kind: (k === "p" ? "prefix" : k === "s" ? "substring" : "exact") as
      "prefix" | "substring" | "exact",
    value,
    reason: reason ?? "class exemption",
    ...(value === "jinja2/" || value === "folium/" ? { liveOk: true } : {}),
  })),
  ...FILE_TOKEN_ROWS.map(([file, token]): ExemptionRule => ({
    kind: "fileToken",
    file,
    token,
    reason: "historical fixture reference",
  })),
];
