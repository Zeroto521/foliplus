// Seed one layer_doc record into localStorage before the page's own scripts
// run. Playwright Python's `add_init_script` takes only a script string (no
// `arg` parameter), so the two placeholders are baked in via `str.replace`
// at the call site.
//
// The seed placeholder stands alone (no surrounding quotes) because the
// replacement is `json.dumps(json.dumps(seed))` — a JS string literal that
// already carries its own `"` delimiters and JSON escapes. The seed is the
// full record shape: { version: 1, order?, intent?, ui? }.
localStorage.setItem("foliplus_layer_doc___KEY__", __SEED__);
