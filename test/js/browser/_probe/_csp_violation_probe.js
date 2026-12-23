// Record CSP violations in a data attribute; the test reads it back with a
// Playwright attribute call, so no inline evaluate string is needed.
document.addEventListener("securitypolicyviolation", e => {
  const el = document.documentElement;
  el.dataset.cspViolations =
    (el.dataset.cspViolations || "") + e.violatedDirective + ";";
});
