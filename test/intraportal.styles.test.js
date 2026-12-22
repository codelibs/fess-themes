// SPDX-License-Identifier: Apache-2.0
// IntraPortal's page and stylesheet contract: the colour pairs the stylesheet uses (WCAG 2.1 AA, computed from the
// tokens in styles.css itself - the file is the only place they are written down), the structure of the home view,
// and the rules of the stylesheet that jsdom cannot lay out but that the design depends on.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { modulePath, parseIndexHtml, readIndexHtml } from "./helpers/themes.js";

const THEME = "intraportal";
const css = readFileSync(modulePath(THEME, "styles.css"), "utf8");
const root = css.slice(css.indexOf(":root {"), css.indexOf("}", css.indexOf(":root {")));
const token = (name) => {
  const m = new RegExp(`--ip-${name}:\\s*(#[0-9A-Fa-f]{6})`).exec(root);
  if (!m) throw new Error(`token --ip-${name} is not a #rrggbb in :root`);
  return m[1];
};

function luminance(hex) {
  const c = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
const ratio = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const WHITE = "#FFFFFF";

describe("colour pairs (WCAG 2.1 AA: 4.5:1 for text, 3:1 for the edge of a control)", () => {
  const surfaces = ["surface", "bg", "band"];
  it.each(surfaces)("the text colours read on the %s", (s) => {
    expect(ratio(token("zinc-800"), token(s))).toBeGreaterThanOrEqual(7);
    expect(ratio(token("zinc-700"), token(s))).toBeGreaterThanOrEqual(4.5);
    expect(ratio(token("zinc-600"), token(s))).toBeGreaterThanOrEqual(4.5);
    expect(ratio(token("zinc-500"), token(s))).toBeGreaterThanOrEqual(4.5);
    expect(ratio(token("primary"), token(s))).toBeGreaterThanOrEqual(4.5);
    expect(ratio(token("primary-hover"), token(s))).toBeGreaterThanOrEqual(4.5);
    expect(ratio(token("secondary"), token(s))).toBeGreaterThanOrEqual(4.5);
  });
  it("the label tag (green on its tint), the type badge and the neutral chips", () => {
    expect(ratio(token("primary-hover"), token("primary-subtle"))).toBeGreaterThanOrEqual(4.5);
    expect(ratio(token("primary"), token("primary-subtle"))).toBeGreaterThanOrEqual(4.5);
    expect(ratio(token("zinc-800"), token("zinc-200"))).toBeGreaterThanOrEqual(4.5);
    expect(ratio(token("zinc-700"), token("zinc-100"))).toBeGreaterThanOrEqual(4.5);
    expect(ratio(token("zinc-600"), token("zinc-100"))).toBeGreaterThanOrEqual(4.5);
  });
  it("white on the buttons and on the important badge", () => {
    expect(ratio(WHITE, token("primary"))).toBeGreaterThanOrEqual(4.5);
    expect(ratio(WHITE, token("primary-hover"))).toBeGreaterThanOrEqual(4.5);
    expect(ratio(WHITE, token("error"))).toBeGreaterThanOrEqual(4.5);
  });
  it("the amber of a pressed star and of the warning alert", () => {
    expect(ratio(token("warning"), WHITE)).toBeGreaterThanOrEqual(4.5);
    expect(ratio(token("warning"), token("warning-subtle"))).toBeGreaterThanOrEqual(4.5);
  });
  it("the header: light text on the deep green, and the warning icons the layer lightens", () => {
    expect(ratio(token("zinc-300"), token("zinc-900"))).toBeGreaterThanOrEqual(4.5);
    expect(ratio(WHITE, token("zinc-900"))).toBeGreaterThanOrEqual(4.5);
    expect(ratio("#F7C25B", token("zinc-900"))).toBeGreaterThanOrEqual(4.5);
    expect(ratio("#FFB4AB", token("zinc-900"))).toBeGreaterThanOrEqual(4.5);
  });
  it.each(["surface", "band"])("the edge of a control reads on the %s (3:1)", (s) => {
    expect(ratio(token("edge"), token(s))).toBeGreaterThanOrEqual(3);
  });
  it("the drawer: the form fields and their labels on the green", () => {
    expect(ratio("#D4E6DD", token("zinc-900"))).toBeGreaterThanOrEqual(4.5);
    expect(ratio("#A9C2B7", "#0A2C22")).toBeGreaterThanOrEqual(4.5);
    expect(ratio("#5F8A78", "#0A2C22")).toBeGreaterThanOrEqual(3);
  });
});

describe("the stylesheet", () => {
  it("hides the page while it is being set up, but not the bar of the header or the login dialog", () => {
    expect(css).toMatch(/html\[data-fess-loading\] body > :not\(header\):not\(#login-modal\)\s*\{\s*visibility:\s*hidden/);
  });
  it("loads no font from outside and imports nothing", () => {
    expect(css).not.toMatch(/@import|url\(\s*["']?(https?:)?\/\//);
    expect(css).not.toMatch(/@font-face/);
  });
  it("gives a control that is only an icon a target of at least 24px", () => {
    const rule = (sel) => new RegExp(`${sel.replace(/[.#]/g, "\\$&")}\\s*\\{([^}]*)\\}`).exec(css)[1];
    expect(rule(".ip-favorite-remove")).toMatch(/width:\s*1\.75rem/);
    expect(rule(".ip-favorite-remove")).toMatch(/height:\s*1\.75rem/);
    expect(rule(".ip-searchinput")).toMatch(/height:\s*3rem/);
    expect(css).toMatch(/\.form-check-input \{ width: 1\.5rem; height: 1\.5rem; \}/);
    expect(css).toMatch(/#options-bar \.badge \{ min-height: 1\.5rem;/);
  });
  it("keeps a long word from widening a tile, a notice, a favorite or a result on a phone", () => {
    for (const sel of [".ip-tile-title", ".ip-tile-desc", ".ip-notice-title", ".ip-notice-body", ".ip-favorite-link", ".ip-title", ".ip-tag"]) {
      const re = new RegExp(`${sel.replace(/\./g, "\\.")}\\b[^{}]*\\{[^}]*overflow-wrap:\\s*(anywhere|break-word)`);
      expect(css, sel).toMatch(re);
    }
    expect(css).toMatch(/#result \.description\s*\{[^}]*overflow-wrap:\s*anywhere/);
  });
  it("lays the home grid out in one column on a phone", () => {
    expect(css).toMatch(/@media \(max-width: 767\.98px\)\s*\{[^@]*\.ip-grid\s*\{\s*grid-template-columns:\s*1fr/);
  });
});

describe("the page", () => {
  const doc = parseIndexHtml(THEME);
  const html = readIndexHtml(THEME);

  it("has one h1 in the home view, the portal's title, and an h2 for every panel", () => {
    const home = doc.getElementById("home-view");
    expect([...home.querySelectorAll("h1")].map(h => h.id)).toEqual(["home-title"]);
    expect([...home.querySelectorAll("h2")].map(h => h.id)).toEqual(["portal-notices-title", "home-popular-title", "favorites-title"]);
  });
  it("names the results in the outline: an h2 ahead of the result titles, which are h3", () => {
    const view = doc.getElementById("content-results");
    expect(view.querySelector("h2#results-heading").classList.contains("visually-hidden")).toBe(true);
    expect(view.querySelector("h2#results-heading").getAttribute("data-i18n")).toBe("search.results");
    expect(doc.getElementById("results-heading").compareDocumentPosition(doc.getElementById("results")) & 4).toBeTruthy();
  });
  it("puts the search first on the home view: the band comes before the portal, and the header box is the one of the other views", () => {
    const home = doc.getElementById("home-view");
    const order = [...home.querySelectorAll("#home-search-form, #portal-grid")].map(e => e.id);
    expect(order).toEqual(["home-search-form", "portal-grid"]);
    expect(doc.getElementById("search-form")).not.toBeNull();
    expect(doc.getElementById("contentQuery").getAttribute("aria-controls")).toBe("home-suggest-dropdown");
    expect(doc.getElementById("query").getAttribute("aria-controls")).toBe("suggest-dropdown");
  });
  it("starts with the portal's panels hidden, so that nothing of the English template shows before the file is read", () => {
    for (const id of ["portal-main", "portal-notices-card", "home-popular-card", "favorites"]) expect(doc.getElementById(id).hasAttribute("hidden"), id).toBe(true);
    expect(doc.getElementById("portal-links").children).toHaveLength(0);
    expect(doc.getElementById("portal-notices").children).toHaveLength(0);
  });
  it("names the search boxes and links the favorites from the header", () => {
    expect(doc.querySelector('label[for="contentQuery"]')).not.toBeNull();
    const link = doc.getElementById("favorites-nav-link");
    expect(link.getAttribute("href")).toBe("./#favorites");
    expect(link.hasAttribute("data-spa")).toBe(true);
    expect(doc.getElementById("favorites-nav-item").classList.contains("d-none")).toBe(true);
  });
  it("runs no inline script and loads the setup script before the stylesheet", () => {
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
    expect(html.indexOf("theme-init.js")).toBeGreaterThan(-1);
    expect(html.indexOf("assets/theme-init.js")).toBeLessThan(html.indexOf('assets/styles.css"'));
    expect(html).not.toMatch(/docuforge|DocuForge/i);
  });
  it("declares its own thumbnail and the sixteen locales", () => {
    const manifest = readFileSync(modulePath(THEME, "../theme.yml"), "utf8");
    expect(manifest).toMatch(/^name: intraportal$/m);
    expect(manifest).toMatch(/^version: "15\.11\.\d+"$/m);
    expect(manifest).toMatch(/^thumbnail: thumbnail\.png$/m);
    expect(manifest.match(/^ {2}- [a-zA-Z-]+$/gm)).toHaveLength(16);
  });
});
