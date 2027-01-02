// SPDX-License-Identifier: Apache-2.0
// codesearch: the search-match highlight reaches 4.5:1 in the light AND the dark palette.
//
// The highlight (mark, .match, and the <strong>/<em> tags of a snippet) is --match text on a
// translucent --match-bg tint. In the light palette --match was #b8730a, 3.19:1 on that tint over a
// result card. The ratios are computed here from the tokens in the real styles.css, compositing the
// tint over each surface the highlight can sit on.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { modulePath } from "./helpers/themes.js";

const css = readFileSync(modulePath("codesearch", "styles.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const luminance = (c) => {
  const [r, g, b] = c.map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

/** The custom properties declared in the first `selector { ... }` block. */
function tokens(selector) {
  const m = css.match(new RegExp(`${selector.replace(/[[\]"]/g, "\\$&")}\\s*\\{([^}]*)\\}`));
  if (!m) throw new Error(`no ${selector} block`);
  return Object.fromEntries([...m[1].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((d) => [d[1], d[2].trim()]));
}

/** The highlight text colour against its tint composited over `surface`. */
function highlightRatio(palette, surface) {
  const [, r, g, b, a] = palette["--match-bg"].match(/rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)/);
  const tint = [r, g, b].map((v, i) => Number(v) * Number(a) + rgb(surface)[i] * (1 - Number(a)));
  return ratio(rgb(palette["--match"]), tint);
}

const light = { ...tokens(":root"), ...tokens('[data-theme="light"]') };
const dark = tokens(":root");

describe("codesearch: search-match highlight contrast", () => {
  for (const [name, palette] of [["light", light], ["dark", dark]]) {
    for (const token of ["--surface", "--bg", "--raised"]) {
      it(`${name}: --match on --match-bg over ${token} is at least 4.5:1`, () => {
        expect(highlightRatio(palette, palette[token])).toBeGreaterThanOrEqual(4.5);
      });
    }
  }

  it("mark, .match and the snippet tags all use the --match pair", () => {
    for (const selector of ["mark, .match", ".result-card .code-text strong,\\s*.result-card .code-text em", ".result-generic .result-snippet strong,\\s*.result-generic .result-snippet em"]) {
      const m = css.match(new RegExp(`${selector}\\s*\\{([^}]*)\\}`));
      expect(m, selector).not.toBeNull();
      expect(m[1]).toContain("background: var(--match-bg)");
      expect(m[1]).toContain("color: var(--match)");
    }
  });
});

// --muted and --faint are the two quieter text colours (the prompt, the section titles, the line numbers, the
// execution time, the separators of a result's footer, the label of the popular words, the empty states). In the dark
// palette --faint was #5c6678: 3.31:1 on --bg and 3.08:1 on --surface, the two surfaces it is painted on (the light
// palette is checked at the end of this file).
describe("codesearch: the quiet text colours reach 4.5:1 in the dark palette", () => {
  for (const token of ["--bg", "--surface"]) {
    for (const quiet of ["--muted", "--faint"]) {
      it(`${quiet} on ${token} is at least 4.5:1`, () => {
        expect(ratio(rgb(dark[quiet]), rgb(dark[token]))).toBeGreaterThanOrEqual(4.5);
      });
    }
  }

  it("keeps --faint quieter than --muted, and --muted quieter than --text", () => {
    expect(luminance(rgb(dark["--faint"]))).toBeLessThan(luminance(rgb(dark["--muted"])));
    expect(luminance(rgb(dark["--muted"]))).toBeLessThan(luminance(rgb(dark["--text"])));
  });
});

describe("codesearch: the popular words of the home page wrap", () => {
  it("draws each popular word as an inline block (renderPopularWords() puts no space between the links)", () => {
    // as plain inline boxes with no white space between them, seven words were one 567 px line in a 390 px window
    const rule = css.match(/\.home \.home-popular \.popular-word\s*\{([^}]*)\}/);
    expect(rule).not.toBeNull();
    expect(rule[1]).toMatch(/display:\s*inline-block/);
  });
  it("makes each popular word a 24px box (WCAG 2.5.8)", () => {
    expect(declarations(".home .home-popular .popular-word")).toMatch(/min-height:\s*24px/);
  });
});

describe("codesearch: the cached copy", () => {
  it("fills the width of the page and most of its height, not the 300x150 an iframe has by itself", () => {
    const rule = css.match(/(?:^|\})\s*\.cache-frame\s*\{([^}]*)\}/);
    expect(rule).not.toBeNull();
    expect(rule[1]).toMatch(/width:\s*100%/);
    expect(rule[1]).toMatch(/height:\s*70vh/);
  });
});

// The light palette's --faint was #8b97a8: 2.7:1 to 3:1 on the three surfaces.
describe("codesearch: the quiet text colours reach 4.5:1 in the light palette", () => {
  for (const token of ["--bg", "--surface", "--raised"]) {
    for (const quiet of ["--muted", "--faint"]) {
      it(`${quiet} on ${token} is at least 4.5:1`, () => {
        expect(ratio(rgb(light[quiet]), rgb(light[token]))).toBeGreaterThanOrEqual(4.5);
      });
    }
  }

  it("keeps --faint quieter than --muted", () => {
    expect(luminance(rgb(light["--faint"]))).toBeGreaterThan(luminance(rgb(light["--muted"])));
  });
});

/** The declarations of the first rule whose whole selector is `selector`. */
function declarations(selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = css.match(new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`));
  expect(m, selector).not.toBeNull();
  return m[1];
}

describe("codesearch: what the scripts build is styled", () => {
  // Every class here is set by search.js on the facet rail and the chips; none of them had a rule.
  it.each([
    ".facet-group", ".facet-group-label", ".facet-list", ".facet-label", ".facet-check", ".facet-value",
    ".facet-count", ".active-chips", ".active-chip", ".chip-remove",
  ])("has a rule for %s", (selector) => {
    declarations(selector);
  });

  it("wraps the path of a result instead of cutting off its file name", () => {
    const rule = declarations(".result-card .result-crumb");
    expect(rule).toMatch(/overflow-wrap:\s*anywhere/);
    expect(rule).not.toMatch(/nowrap|ellipsis|hidden/);
  });

  it("breaks a popular word with no space in it", () => {
    expect(declarations(".home .home-popular .popular-word")).toMatch(/overflow-wrap:\s*anywhere/);
  });

  it("draws no ring around a whole view that a route has focused", () => {
    expect(declarations('.view-pane[tabindex="-1"]:focus')).toMatch(/outline:\s*none/);
  });

  it("shows the labels of the profile's password fields, which profile.js hides", () => {
    expect(declarations("#profile-view form label.visually-hidden")).toMatch(/position:\s*static\s*!important/);
  });
});
