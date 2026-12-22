// SPDX-License-Identifier: Apache-2.0
// A long suggest candidate wraps instead of widening the page (fess#4200, ported from the bundled theme).
//
// A candidate with no space in it (a long additional word, an address) has no break opportunity, so in the
// list under the home and advanced search boxes it ran past the right edge of a phone: the row was cut off and
// the page scrolled sideways while the list was open. `overflow-wrap: anywhere` lets it break. The header list
// is left as it is, as in the bundled theme: it is narrow on a phone and fixed with the header, so wrapped rows
// could end up below the screen. Only the lists with the `suggest-dropdown` class (home, advanced search) wrap;
// the header list is `ul#suggest-dropdown` without it.
//
// jsdom has no layout, so what is read back is the computed `overflow-wrap` of a candidate in the theme's own
// styles.css; that the text really breaks was checked in a browser at 390px.

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { themes, modulePath } from "./helpers/themes.js";

// codesearch has its own lists (ul.suggest-list, li.suggest-item) and wrapped them from the start.
const [CODESEARCH, OTHERS] = [themes.filter((t) => t === "codesearch"), themes.filter((t) => t !== "codesearch")];

function styled(theme, html) {
  document.body.innerHTML = html;
  const style = document.createElement("style");
  style.textContent = readFileSync(modulePath(theme, "styles.css"), "utf8");
  document.head.appendChild(style);
  return style;
}

describe.each(OTHERS)("%s: a long suggest candidate", (theme) => {
  let style;
  afterEach(() => {
    style?.remove();
    document.body.innerHTML = "";
  });
  const wrap = (selector) => getComputedStyle(document.querySelector(selector)).overflowWrap;

  beforeEach(() => {
    style = styled(theme, `
      <ul class="list-group suggest-dropdown" id="home-suggest-dropdown"><li class="list-group-item" id="home-item">x</li></ul>
      <ul class="list-group" id="suggest-dropdown"><li class="list-group-item" id="header-item">x</li></ul>`);
  });

  it("wraps in the list under the home and advanced search boxes", () => {
    expect(wrap("#home-item")).toBe("anywhere");
  });

  it("is left alone in the header list", () => {
    expect(wrap("#header-item")).not.toBe("anywhere");
  });
});

describe.each(CODESEARCH)("%s: a long suggest candidate", (theme) => {
  it("wraps in its own lists", () => {
    const style = styled(theme, `<ul class="suggest-list" id="home-suggest-dropdown"><li class="suggest-item" id="item">x</li></ul>`);
    try {
      expect(getComputedStyle(document.querySelector("#item")).overflowWrap).toBe("anywhere");
    } finally {
      style.remove();
      document.body.innerHTML = "";
    }
  });
});
