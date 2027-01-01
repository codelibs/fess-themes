// SPDX-License-Identifier: Apache-2.0
// wikisearch: the contrast of the palette, read back from the real styles.css (jsdom draws nothing).
//
// Every pair that carries text is 4.5:1 or more (WCAG 2.1 AA); what only marks a state - the rail
// and the bars of the freshness meter, which "Updated 3 days ago" says in words as well - is 3:1 or
// more against the card. The six space colour pairs of the chips and the tiles are checked one by one.
// The theme has a light palette only: nothing here is switched by prefers-color-scheme.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { modulePath } from "./helpers/themes.js";

const css = readFileSync(modulePath("wikisearch", "styles.css"), "utf8");

/** The custom properties of the first :root block, as name -> #hex. */
function tokens() {
  const root = css.slice(css.indexOf(":root {"), css.indexOf("\n}\n", css.indexOf(":root {")));
  const map = {};
  for (const m of root.matchAll(/--wk-([a-z0-9-]+):\s*(#[0-9A-Fa-f]{6})\b/g)) map[m[1]] = m[2];
  return map;
}
const T = tokens();

function luminance(hex) {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
function ratio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
const hex = (v) => (v.startsWith("#") ? v : T[v]);

describe("the palette is read from the stylesheet", () => {
  it("has the tokens the pairs below name", () => {
    for (const n of ["primary", "bg", "surface", "zinc-600", "ink", "warning", "fresh", "stale"]) expect(T[n], n).toMatch(/^#[0-9A-F]{6}$/i);
  });
});

describe("text on its surface: 4.5:1 or more", () => {
  const PAIRS = [
    // body, muted and faint text on the paper, the card, the inset and the active entry
    ["zinc-800", "bg"], ["zinc-800", "surface"],
    ["zinc-700", "surface"], ["zinc-700", "bg"], ["zinc-700", "zinc-100"],
    ["zinc-600", "surface"], ["zinc-600", "bg"], ["zinc-600", "zinc-100"], ["zinc-600", "primary-subtle"],
    ["zinc-500", "surface"], ["zinc-500", "bg"],
    // links, the active entry, buttons
    ["primary", "surface"], ["primary", "bg"], ["primary", "primary-subtle"], ["primary-hover", "surface"],
    ["#FFFFFF", "primary"], ["#FFFFFF", "primary-hover"],
    ["secondary", "surface"], ["secondary", "bg"],
    // badges and callouts
    ["#FFFFFF", "zinc-500"], ["#FFFFFF", "success"], ["#FFFFFF", "warning"], ["#FFFFFF", "error"], ["#FFFFFF", "info"],
    ["warning", "warning-subtle"], ["#0A4F3B", "info-subtle"], ["#166534", "success-subtle"], ["#854D0E", "warning-subtle"], ["#991B1B", "error-subtle"],
    // the bar on top, its buttons and the drawer
    ["ink-text", "ink"], ["ink-text", "ink-2"], ["#FFFFFF", "ink-2"], ["#A9C2B8", "ink-2"], ["#F2C14E", "ink"], ["primary", "bg"], ["primary-hover", "#FFFFFF"],
  ];
  it.each(PAIRS)("%s on %s", (fg, bg) => {
    expect(ratio(hex(fg), hex(bg)), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
  });
});

describe("the six space colour pairs of the chips and the tiles: 4.5:1 or more", () => {
  const pairs = [...css.matchAll(/\.wk-tone-(\d)\s*\{\s*background:\s*(#[0-9A-Fa-f]{6});\s*color:\s*(#[0-9A-Fa-f]{6});\s*\}/g)];
  it("are six", () => {
    expect(pairs.map((m) => m[1])).toEqual(["0", "1", "2", "3", "4", "5"]);
  });
  it.each([0, 1, 2, 3, 4, 5])("tone %i", (i) => {
    const m = pairs[i];
    expect(ratio(m[3], m[2])).toBeGreaterThanOrEqual(4.5);
  });
});

describe("what marks the age of a page: 3:1 or more against the card", () => {
  it.each(["fresh", "recent", "aging", "stale"])("%s", (band) => {
    expect(ratio(T[band], T.surface), band).toBeGreaterThanOrEqual(3);
  });

  it("is drawn by a rail and by bars whose number tells the band, and the card says it in words", () => {
    for (const band of ["fresh", "recent", "aging", "stale"]) expect(css).toContain(`.wk-fresh-${band} { --rail: var(--wk-${band}); }`);
    for (const level of [4, 3, 2, 1]) expect(css).toContain(`.wk-meter[data-level="${level}"]`);
  });
});

describe("the page is not marked as loading over the login dialog", () => {
  it("leaves #login-modal out of what is hidden while data-fess-loading is on <html>", () => {
    expect(css).toContain("html[data-fess-loading] body > :not(header):not(#login-modal) { visibility: hidden; }");
  });
});

describe("a logo of your own keeps its shape", () => {
  it("limits the size of the home logo without fixing a dimension, on wide and narrow screens", () => {
    const rules = [...css.matchAll(/#home-view \.home-logo\s*\{([^}]*)\}/g)].map((m) => m[1]);
    expect(rules).toHaveLength(2);
    // A fixed height beside a max-width draws a wide image squashed.
    for (const rule of rules) expect(rule).not.toMatch(/(?:^|;)\s*(?:height|width)\s*:/);
    expect(rules[0]).toMatch(/max-width:\s*240px/);
    expect(rules.map((rule) => /max-height:\s*(\d+px)/.exec(rule)?.[1])).toEqual(["30px", "22px"]);
  });
});

describe("reduced motion", () => {
  it("stops every transition (a shortened one keeps visibility reported as hidden for a moment in Firefox and Safari)", () => {
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\*, \*::before, \*::after \{ transition: none !important; \}\s*\}/);
    expect(css).not.toMatch(/transition-duration:\s*\.?0*1ms/);
  });
});

describe("no palette switch, no external font", () => {
  it("does not read prefers-color-scheme and has no @import or remote url()", () => {
    expect(css).not.toMatch(/prefers-color-scheme/);
    expect(css).not.toMatch(/@import|url\(\s*["']?(https?:)?\/\//);
  });
});

describe("the controls are 24px or more", () => {
  const rule = (selector) => {
    const i = css.indexOf(selector + " {");
    return i < 0 ? "" : css.slice(i, css.indexOf("}", i));
  };
  it("sort buttons, space chips and the copy button", () => {
    expect(rule(".wk-seg-btn")).toMatch(/min-height:\s*(2[89]|[3-9]\d)px/);
    expect(rule(".wk-chip")).toMatch(/min-height:\s*(2[4-9]|[3-9]\d)px/);
    expect(css).toMatch(/#result \.url-copy-btn \{[^}]*min-width:\s*24px;[^}]*min-height:\s*24px/);
  });
  it("popular words above the results and of the empty state (an inline-block, which the .d-none of a hidden word still beats)", () => {
    expect(css).toMatch(/#results-popular-words a, #popular-words a \{[^}]*display:\s*inline-block;[^}]*min-height:\s*24px/);
  });
});
