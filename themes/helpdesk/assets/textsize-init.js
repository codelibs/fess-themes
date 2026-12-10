// SPDX-License-Identifier: Apache-2.0
// Applies the saved text size before the page is painted. A classic script in <head> (the CSP
// allows no inline script), kept apart from textsize.js, which is an ES module that loads late.
// The size is a data attribute on <html>; styles.css turns it into the root font-size.
(function () {
  try {
    var size = localStorage.getItem("hd.textSize");
    if (size === "s" || size === "l") document.documentElement.setAttribute("data-text-size", size);
  } catch (e) { /* storage blocked: the standard size */ }
})();
