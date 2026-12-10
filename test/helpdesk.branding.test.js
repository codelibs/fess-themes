// SPDX-License-Identifier: Apache-2.0
// helpdesk: the round-2 contract - a neutral emblem and the site name, underlines only on text
// links, the excerpt that does not open with its own title, no popular words above the results,
// the address of a result with no label, and one "Score" entry in the sort select.

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { modulePath } from "./helpers/themes.js";
import { resetDom, setLocation } from "./helpers/dom.js";
import { bootApp, settle } from "./helpers/loadShell.js";
import { SAMPLE_DOCS, makeSearchEnv } from "./helpers/searchFlow.js";

const THEME = "helpdesk";
const $ = (id) => document.getElementById(id);
const ASSETS = dirname(modulePath(THEME, "app.js"));
const ROOT = dirname(ASSETS);
const CSS = readFileSync(join(ASSETS, "styles.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const HTML = readFileSync(join(ROOT, "index.html"), "utf8");
const ENGLISH = JSON.parse(readFileSync(join(ROOT, "i18n", "messages.en.json"), "utf8"));

/** The declarations of every rule whose selector list contains `selector` exactly. */
function rule(selector) {
  const found = [];
  for (const m of CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (m[1].replace(/^[^]*\}/, "").split(",").map((x) => x.trim()).includes(selector)) found.push(m[2]);
  }
  if (found.length === 0) throw new Error("no rule for " + selector);
  return found.join(";");
}

describe("helpdesk: the emblem", () => {
  it("is a replaceable SVG file, not the Fess logo, and the header has no other image", () => {
    expect(existsSync(join(ASSETS, "emblem.svg"))).toBe(true);
    const header = /<header[\s\S]*?<\/header>/.exec(HTML)[0];
    expect(header).toContain("themes/helpdesk/assets/emblem.svg");
    expect(header).not.toMatch(/logo(-head)?\.png/);
    expect([...header.matchAll(/<img\b[^>]*>/g)].length).toBe(1);
  });

  it("sits on a solid plate, so that it does not vanish in forced colors", () => {
    expect(readFileSync(join(ASSETS, "emblem.svg"), "utf8")).toMatch(/<circle[^>]*fill="#fff/i);
  });
});

describe("helpdesk: the site name", () => {
  let app;
  beforeAll(() => {
    window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  });
  afterEach(() => { if (app) app.detach(); app = undefined; vi.unstubAllGlobals(); vi.resetModules(); setLocation("/"); });

  async function boot(cfg) {
    resetDom();
    setLocation("/");
    vi.stubGlobal("fetch", async (url) => (String(url).includes("/i18n/")
      ? { ok: true, json: async () => ENGLISH }
      : { ok: true, json: async () => ({ sections: [] }) }));
    app = await bootApp(THEME, { features: {}, notifications: {}, ...cfg }, {
      get: async (path) => (path === "/auth/me" ? { authenticated: false } : {}),
      realI18n: true,
    });
    await settle();
  }

  it("shows the name the operator set (the theme's displayName), in the header and the footer", async () => {
    await boot({ site_name: "Mirai City" });
    expect($("brand-name").textContent).toBe("Mirai City");
    expect($("footer-copyright")?.textContent || document.body.textContent).toContain("Mirai City");
  });

  for (const own of ["HelpDesk", "Fess", "", "  helpdesk "]) {
    it(`keeps the generic label while site_name is ${JSON.stringify(own)} (the theme's own name)`, async () => {
      await boot({ site_name: own });
      expect($("brand-name").getAttribute("data-i18n")).toBe("brand.generic");
      expect($("brand-name").textContent).not.toMatch(/helpdesk|fess/i);
      expect(document.body.textContent).not.toMatch(/©\s*\d{4}\s*(HelpDesk|Fess)/i);
    });
  }
});

describe("helpdesk: links are underlined at rest only where they are text", () => {
  const none = (sel) => expect(rule(sel)).toMatch(/text-decoration:\s*none/);
  it("removes the resting underline from tiles, chips, facets, meta actions, the menu and the pager", () => {
    for (const sel of [".hd-category-tile", ".hd-chip", ".hd-facet a", ".hd-meta-action", ".hd-header .nav-link", ".page-item .page-link"]) none(sel);
  });
  it("brings it back on hover or focus", () => {
    expect(CSS).toMatch(/\.hd-category-tile:hover[^{]*\{[^}]*text-decoration:\s*underline/);
    expect(CSS).toMatch(/\.hd-chip:hover[^{]*\{[^}]*text-decoration:\s*underline/);
    expect(CSS).toMatch(/\.hd-meta-action:hover[^{]*\{[^}]*text-decoration:\s*underline/);
  });
  it("keeps it on running text and result titles", () => {
    expect(rule("a")).toMatch(/text-decoration:\s*underline/);
  });
  it("gives a chip a border, so that it survives forced colors, and a tile a chevron", () => {
    expect(rule(".hd-chip")).toMatch(/border:\s*1px solid/);
    expect(rule(".hd-category-tile::after")).toMatch(/content:/);
  });
  it("does not mark the selected facet by underline", () => {
    expect(rule(".hd-facet .list-group-item.active a")).not.toMatch(/underline/);
    expect(rule(".hd-facet .list-group-item.active a::before")).toMatch(/\\2713/);
  });
});

describe("helpdesk: the best answer and the AI summary look different", () => {
  it("is a white card with a navy rule, against the tinted AI card", () => {
    const bb = rule(".hd-best-bet");
    expect(bb).toMatch(/border-left:\s*6px solid var\(--hd-navy\)/);
    expect(bb).toMatch(/background:\s*var\(--hd-surface\)/);
    expect(bb).not.toMatch(/--hd-ai-bg/);
  });
});

describe("helpdesk: the page has no options drawer or popular words above the results", () => {
  it("has neither, and keeps the empty state's popular words", () => {
    for (const id of ["searchOptions", "searchOptionsButton", "home-options-toggle", "options-bar", "results-popular-words"]) {
      expect(HTML).not.toContain(`id="${id}"`);
    }
    expect(HTML).toContain('id="popular-words"');
    expect(HTML).toContain('id="home-popular-words"');
    expect(HTML).toContain('id="sortSearchOption"');
  });
  it("puts the advanced search link under both search boxes", () => {
    expect(HTML).toContain('id="advance-link"');
    expect(HTML).toContain('id="home-advance-link"');
  });
  it("has a result list heading, so that result titles are not h3 under an h1", () => {
    expect(HTML).toMatch(/<h2[^>]*id="results-list-heading"/);
  });
  it("moves the text size buttons into the menu list, which is the panel on a narrow screen", () => {
    expect(/<ul[^>]*id="header-nav"[\s\S]*?id="textsize"/.test(HTML)).toBe(true);
  });
  it("says what the placeholder is an example of", () => {
    expect(ENGLISH["search.placeholder"]).toMatch(/^e\.g\./);
  });
});

describe("helpdesk: stripLeadingTitle", () => {
  let h;
  beforeAll(async () => { h = await import(`../themes/${THEME}/assets/helpdesk.js`); });
  it("drops the title an excerpt opens with", () => {
    expect(h.stripLeadingTitle("Burnable waste Burnable waste is collected twice a week.", "Burnable waste"))
      .toBe("Burnable waste is collected twice a week.");
  });
  it("matches across highlight tags and a different amount of whitespace", () => {
    expect(h.stripLeadingTitle("<strong>Bulky</strong> waste  fees. Fees are listed below.", "Bulky waste fees."))
      .toBe("Fees are listed below.");
  });
  it("keeps a highlight that goes on after the title balanced", () => {
    expect(h.stripLeadingTitle("<strong>Bulky waste and fees</strong> apply.", "Bulky waste"))
      .toBe("<strong>and fees</strong> apply.");
  });
  it("closes with the title a highlight that ends exactly there", () => {
    expect(h.stripLeadingTitle("<strong>Bulky waste</strong> is collected.", "Bulky waste")).toBe("is collected.");
  });
  it("leaves an excerpt that does not open with the whole title alone", () => {
    expect(h.stripLeadingTitle("Bulky waste is collected.", "Bulky waste fees")).toBe("Bulky waste is collected.");
    expect(h.stripLeadingTitle("Fees apply to bulky waste.", "Bulky waste")).toBe("Fees apply to bulky waste.");
  });
  it("returns an empty excerpt when nothing but the title was there, and tolerates no title", () => {
    expect(h.stripLeadingTitle("Bulky waste", "Bulky waste")).toBe("");
    expect(h.stripLeadingTitle("text", "")).toBe("text");
    expect(h.stripLeadingTitle("", "x")).toBe("");
  });
  it("reads the entities the server escapes in a title", () => {
    expect(h.stripLeadingTitle("Q&amp;A &lt;faq&gt; Answers.", "Q&A <faq>")).toBe("Answers.");
  });
  it("is applied to the excerpt of a card", () => {
    const html = h.excerptHtml({ title: "Burnable waste", content_description: "Burnable waste Collected on Monday." });
    expect(html).toBe("Collected on Monday.");
  });
});

describe("helpdesk: the address shown for a result with no label", () => {
  let h;
  beforeAll(async () => { h = await import(`../themes/${THEME}/assets/helpdesk.js`); });
  it("has no scheme, fragment or trailing slash", () => {
    expect(h.displayUrl({ url: "https://www.example.com/a/b/#top" })).toBe("www.example.com/a/b");
    expect(h.displayUrl({ url_link: "http://content/ja/waste/x.html" })).toBe("content/ja/waste/x.html");
  });
  it("reads a percent-encoded path, and survives a malformed one", () => {
    expect(h.displayUrl({ url: "https://x.example/%E3%81%94" })).toBe("x.example/ご");
    expect(h.displayUrl({ url: "https://x.example/%E3%81" })).toBe("x.example/%E3%81");
  });
});
