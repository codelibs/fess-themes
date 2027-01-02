// SPDX-License-Identifier: Apache-2.0
// The docuforge family (docuforge, filesearch, mosaic, nomadkit, rawblock, semanticlens, storefront, voicebox):
// what a pointer or a screen reader finds on the results page, the advanced search and the header.
//
//  - the results list has a heading of its own (h2): the page was h1, then h3 for each result title (or no heading at all
//    for the tiles), so a visitor who moves by headings could not find the list. index.html carries a visually hidden
//    h2 "Search results" (search.results, in the 16 bundles).
//  - the controls that were smaller than 24 x 24 CSS px (WCAG 2.5.8): the badges of the options bar, the popular words
//    above the results and on the home page, the copy button of a result, the checkboxes of the advanced search, and in
//    filesearch the brand link, the breadcrumb buttons and the file names (in mosaic the brand link below 576px).
//  - rawblock: the focus ring of the page is black, and the header and the options drawer are black: the search box showed no
//    focus (its black border grew from 3px to 5px on black), and the brand, the buttons and the nav links drew a black ring on black.
//
// jsdom has no layout, so the sizes are read back from the shipped stylesheet: the last value declared for a selector.

import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { modulePath, parseIndexHtml } from "./helpers/themes.js";

const FAMILY = ["docuforge", "filesearch", "mosaic", "nomadkit", "rawblock", "semanticlens", "storefront", "voicebox"];
const WITH_RESULTS_HEADING = FAMILY.filter((t) => t !== "filesearch"); // filesearch labels its results region and grid, and its h2s are the panes
const WITH_COPY_BUTTON = ["docuforge", "mosaic", "nomadkit", "rawblock", "semanticlens", "voicebox"]; // mosaic: in its list view
const WITH_OPTIONS_BAR = FAMILY.filter((t) => t !== "filesearch");
// mosaic, semanticlens and storefront do not show the words on their home page, and filesearch has its own case below
const WITH_HOME_WORDS = ["docuforge", "nomadkit", "rawblock", "voicebox"];

const sheet = (theme) => readFileSync(modulePath(theme, "styles.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** The value a property ends up with for `selector`: the last declaration among the rules whose selector list holds it. */
function declared(css, selector, prop) {
  let value = null;
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!m[1].split(",").map((s) => s.trim()).includes(selector)) continue;
    for (const d of m[2].split(";")) {
      const i = d.indexOf(":");
      if (i > 0 && d.slice(0, i).trim() === prop) value = d.slice(i + 1).trim();
    }
  }
  return value;
}
const px = (v) => (v && /^\d+(\.\d+)?px$/.test(v) ? parseFloat(v) : null);

describe.each(WITH_RESULTS_HEADING)("%s: the results list has a heading", (theme) => {
  const doc = parseIndexHtml(theme);
  const results = doc.getElementById("content-results");

  it("opens #content-results with a visually hidden h2 named by search.results", () => {
    const h2 = results.querySelector("h2#results-heading");
    expect(h2, "h2#results-heading").not.toBeNull();
    expect(h2.classList.contains("visually-hidden")).toBe(true);
    expect(h2.getAttribute("data-i18n")).toBe("search.results");
    expect(h2.textContent.trim()).toBe("Search results");
    // it comes before the list it names, and before any deeper heading of the results view
    expect(h2.compareDocumentPosition(results.querySelector("#results")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const deeper = results.querySelector("h3, h4, h5, h6");
    if (deeper) expect(h2.compareDocumentPosition(deeper) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("has search.results in every locale bundle", () => {
    const dir = join(modulePath(theme, "styles.css"), "..", "..", "i18n");
    const files = readdirSync(dir).filter((f) => /^messages\..+\.json$/.test(f));
    expect(files.length).toBe(16);
    for (const f of files) {
      const text = JSON.parse(readFileSync(join(dir, f), "utf8"))["search.results"];
      expect(typeof text === "string" && text.trim().length > 0, f).toBe(true);
    }
  });
});

describe.each(FAMILY)("%s: the controls are 24 x 24 CSS px or larger", (theme) => {
  const css = sheet(theme);

  it("makes the checkboxes of the advanced search 24px", () => {
    expect(px(declared(css, ".form-check-input", "width"))).toBeGreaterThanOrEqual(24);
    expect(px(declared(css, ".form-check-input", "height"))).toBeGreaterThanOrEqual(24);
  });

  if (WITH_OPTIONS_BAR.includes(theme)) {
    it("makes the badges of the options bar at least 24px high", () => {
      expect(px(declared(css, "#options-bar .badge", "min-height"))).toBeGreaterThanOrEqual(24);
    });

    it("makes the popular words above the results a 24px box (an inline-block, which the .d-none of a hidden word still beats)", () => {
      expect(declared(css, "#results-popular-words a", "display")).toBe("inline-block");
      expect(px(declared(css, "#results-popular-words a", "min-height"))).toBeGreaterThanOrEqual(24);
      expect(declared(css, "#popular-words a", "display")).toBe("inline-block");
      expect(px(declared(css, "#popular-words a", "min-height"))).toBeGreaterThanOrEqual(24);
    });
  }

  if (WITH_HOME_WORDS.includes(theme)) {
    it("makes the popular words of the home page a 24px box", () => {
      expect(declared(css, "#home-popular-words a", "display")).toBe("inline-block");
      expect(px(declared(css, "#home-popular-words a", "min-height"))).toBeGreaterThanOrEqual(24);
    });

    it("keeps room for the focus ring of those words inside the paragraph, which .text-truncate clips", () => {
      expect(px(declared(css, "#home-popular-words", "padding-block"))).toBeGreaterThanOrEqual(5);
    });
  }

  if (WITH_COPY_BUTTON.includes(theme)) {
    it("makes the copy button of a result 24 x 24", () => {
      expect(px(declared(css, "#result .url-copy-btn", "min-width"))).toBeGreaterThanOrEqual(24);
      expect(px(declared(css, "#result .url-copy-btn", "min-height"))).toBeGreaterThanOrEqual(24);
    });
  }
});

describe("filesearch: the brand link, the breadcrumb buttons, the file names and the popular words are 24px high", () => {
  const css = sheet("filesearch");
  it.each([".navbar-brand", ".fs-crumb-btn", ".fs-name"])("%s", (selector) => {
    expect(px(declared(css, selector, "min-height"))).toBeGreaterThanOrEqual(24);
  });
  it.each(["#home-popular-words a", "#popular-words a"])("%s is a 24px box", (selector) => {
    expect(declared(css, selector, "display")).toBe("inline-block");
    expect(px(declared(css, selector, "min-height"))).toBeGreaterThanOrEqual(24);
  });
});

describe("mosaic: the brand link is 24px high below 576px, where only its glyph is left", () => {
  it("has min-height 24px", () => {
    expect(px(declared(sheet("mosaic"), ".navbar-brand", "min-height"))).toBeGreaterThanOrEqual(24);
  });
});

describe("rawblock: a check mark and a focus ring that fit the larger box", () => {
  const css = sheet("rawblock");
  it("draws the check mark for the 24px box (it was drawn for 20px: 5 x 10 at 5px, 1px)", () => {
    const mark = '.form-check-input[type="checkbox"]:checked::after';
    expect([declared(css, mark, "left"), declared(css, mark, "top"), declared(css, mark, "width"), declared(css, mark, "height")]).toEqual(["6px", "2px", "6px", "12px"]);
  });
  it("draws a white ring round the search box of the black header and of the black options drawer when it takes the focus", () => {
    expect(declared(css, ".df-header .form-control:focus-visible", "outline")).toMatch(/solid #FFFFFF$/i);
    expect(declared(css, "#searchOptions .form-control:focus-visible", "outline")).toMatch(/solid #FFFFFF$/i);
  });
  it("turns the ring of every other control of the black header and drawer white, and keeps the white user menu's black", () => {
    // the page's own ring is black (:focus-visible): on the black header it was invisible for the brand, the buttons and the nav links
    expect(declared(css, ":focus-visible", "outline")).toMatch(/solid #000000$/i);
    expect(declared(css, ".df-header :focus-visible", "outline-color")).toBe("#FFFFFF");
    expect(declared(css, "#searchOptions :focus-visible", "outline-color")).toBe("#FFFFFF");
    expect(declared(css, ".df-header .dropdown-menu :focus-visible", "outline-color")).toBe("#000000");
    expect(declared(css, ".dropdown-menu", "background")).toBe("#FFFFFF");
    expect(declared(css, ".df-header", "background")).toBe("#000000");
  });
});
