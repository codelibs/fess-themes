// SPDX-License-Identifier: Apache-2.0
// scholarly: the stylesheet's contract that jsdom has no layout to show - the colours the theme asks a reader to read stay at
// WCAG AA (4.5:1 for text, 3:1 for the bars of the timeline), the touch targets of the controls of a record and of the rail are
// at least 24px, and the theme loads nothing from outside.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { modulePath } from "./helpers/themes.js";

const CSS = readFileSync(modulePath("scholarly", "styles.css"), "utf8");

const TOKENS = Object.fromEntries([...CSS.slice(0, CSS.indexOf("/* ----------------------------------------------------------------- reset */"))
  .matchAll(/--sc-([a-z0-9-]+):\s*(#[0-9A-Fa-f]{6})/g)].map((m) => [m[1], m[2]]));

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
/** The declarations of every rule that has `selector` as one of its comma-separated selectors, later rules over earlier ones. */
function rule(selector) {
  const out = {};
  for (const m of CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!m[1].replace(/\/\*[\s\S]*?\*\//g, "").split(",").some((sel) => sel.trim() === selector)) continue;
    for (const d of m[2].split(";")) { const i = d.indexOf(":"); if (i > 0) out[d.slice(0, i).trim()] = d.slice(i + 1).trim(); }
  }
  return out;
}

describe("scholarly: colours", () => {
  it("reads the tokens of the palette", () => {
    for (const name of ["primary", "bg", "surface", "zinc-900", "zinc-800", "zinc-700", "zinc-600", "header-bg", "gold", "secondary"]) {
      expect(TOKENS[name], name).toMatch(/^#[0-9A-Fa-f]{6}$/);
    }
  });

  it.each([
    ["body text on the page", "zinc-800", "bg"],
    ["body text on a panel", "zinc-800", "surface"],
    ["secondary text on the page", "zinc-600", "bg"],
    ["secondary text on a panel", "zinc-600", "surface"],
    ["a link on the page", "primary", "bg"],
    ["a link on a panel", "primary", "surface"],
    ["a visited link on the page", "secondary", "bg"],
    ["a selected value on its tint", "primary", "primary-subtle"],
    ["the primary button", "surface", "primary"],
    ["the search button on the masthead", "zinc-900", "gold"],
    ["the masthead's own text", "surface", "header-bg"],
  ])("%s is at least 4.5:1", (_, fg, bg) => {
    expect(contrast(TOKENS[fg], TOKENS[bg])).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps the type badges legible on the page and on a panel", () => {
    const badge = [...CSS.matchAll(/\.sc-type-([a-z]+)\s*\{\s*color:\s*(#[0-9A-Fa-f]{6})/g)];
    expect(badge.map((m) => m[1]).sort()).toEqual(["article", "book", "chapter", "conference", "dataset", "preprint", "report", "thesis", "web"]);
    for (const [, kind, color] of badge) {
      expect(contrast(color, TOKENS.bg), kind).toBeGreaterThanOrEqual(4.5);
      expect(contrast(color, TOKENS.surface), kind).toBeGreaterThanOrEqual(4.5);
    }
    // the neutral badge of a file format
    expect(contrast(TOKENS["zinc-600"], TOKENS.bg)).toBeGreaterThanOrEqual(4.5);
  });

  it("draws the bars of the timeline at 3:1 against the page, and the selected bar against its tint", () => {
    const fill = CSS.match(/\.sc-bar-fill\s*\{[^}]*background:\s*(#[0-9A-Fa-f]{6})/)[1];
    expect(contrast(fill, TOKENS.bg)).toBeGreaterThanOrEqual(3);
    expect(contrast(TOKENS.primary, TOKENS["primary-subtle"])).toBeGreaterThanOrEqual(3);
  });
});

describe("scholarly: the size of what can be pressed", () => {
  const px = (v) => parseFloat(v);

  it("gives the actions of a record at least 24px of height", () => {
    expect(px(rule(".sc-action")["min-height"])).toBeGreaterThanOrEqual(24);
  });
  it("gives a bar of the timeline at least 24px of width (and there are never more than ten)", () => {
    const decl = rule("#facet-body .sc-bars button.sc-bar");
    expect(px(decl["min-width"])).toBeGreaterThanOrEqual(24);
  });
  it("gives a facet value and the remove button of a chip at least 24px", () => {
    expect(px(rule("#facet-body .list-group-item a")["min-height"])).toBeGreaterThanOrEqual(24);
    expect(px(rule(".active-chip .active-chip-remove")["min-width"])).toBeGreaterThanOrEqual(24);
    expect(px(rule(".active-chip .active-chip-remove")["min-height"])).toBeGreaterThanOrEqual(24);
  });
  it("makes the popular words above the results a 24px box (an inline-block, which the .d-none of a hidden word still beats)", () => {
    for (const selector of ["#results-popular-words a", "#popular-words a"]) {
      expect(rule(selector).display, selector).toBe("inline-block");
      expect(px(rule(selector)["min-height"]), selector).toBeGreaterThanOrEqual(24);
    }
  });
  it("gives the format radio of the citation panel at least 24px of height", () => {
    expect(px(rule(".sc-cite-format")["min-height"])).toBeGreaterThanOrEqual(24);
  });
});

describe("scholarly: nothing from outside", () => {
  it("names no remote url, no @import and no web font in the stylesheet", () => {
    expect(CSS).not.toMatch(/https?:\/\//);
    expect(CSS).not.toMatch(/@import/);
    expect(CSS).not.toMatch(/@font-face/);
  });
});
