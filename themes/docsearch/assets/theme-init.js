/* theme-init.js — classic, synchronous, same-origin (CSP script-src 'self').
   Runs in <head> BEFORE styles.css: sets the colour scheme so dark users get no flash (first block),
   and hides the page until app.js has set it up (second block). */
(function () {
  try {
    var t = localStorage.getItem("ds-theme");
    if (t !== "light" && t !== "dark") {
      t = (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) ? "dark" : "light";
    }
    document.documentElement.dataset.theme = t;
  } catch (e) {}
})();

/* Keeps the page out of sight until app.js has set it up. index.html has the layout of the
   results view in English, which would otherwise show for a moment on every page before the
   config, the messages and the route are applied. styles.css hides the contents while
   data-fess-loading is on <html>; main() in app.js removes it. The timer only makes the page
   visible again when app.js does not get that far (it failed to load, or a request hangs). */
(function () {
  const MAX_INITIAL_HIDE_MS = 5000;
  const root = document.documentElement;
  root.setAttribute("data-fess-loading", "");
  window.setTimeout(function () {
    root.removeAttribute("data-fess-loading");
  }, MAX_INITIAL_HIDE_MS);
})();
