// Inject or replace the guard's style element with the given CSS.
css => {
  let style = document.getElementById("injected");
  if (!style) {
    style = document.createElement("style");
    style.id = "injected";
    document.head.appendChild(style);
  }
  style.textContent = css;
};
