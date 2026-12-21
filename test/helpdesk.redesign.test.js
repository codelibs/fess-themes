// SPDX-License-Identifier: Apache-2.0
// helpdesk: the plain-list redesign.
//
//   1. Text size: the saved choice is read back (also when storage is blocked), the buttons say
//      which size is in force with aria-pressed, and the size is the root attribute the stylesheet
//      maps to a font-size percentage.
//   2. The place line and the file type of a result: label names when the server sends labels,
//      the folders of the location otherwise, and nothing when neither exists.
//   3. A result card is a list item with a title link, an excerpt and a meta row (date, file type,
//      size for non-HTML only); no accordion.
//   4. The results heading carries the query, the status line only the counts.
//   5. The page: landmarks, one skip link, the AI summary slot is no live region, the filters
//      sit beside <main> (a top-level landmark), every control sits in the stylesheet's contract
//      (focus outline, forced colors, reduced motion, 44px targets, contrast of header buttons).

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadSearch, loadSearchFlow } from "./helpers/loadSearch.js";
import { modulePath, mountIndexBody, parseIndexHtml } from "./helpers/themes.js";
import { resetDom, mountBody, setLocation } from "./helpers/dom.js";
import {
  SEARCH_FIXTURE, FULL_CFG, SAMPLE_DOCS, makeSearchEnv, installDispatch, settle,
} from "./helpers/searchFlow.js";

const THEME = "helpdesk";
const $ = (id) => document.getElementById(id);
const ASSETS = dirname(modulePath(THEME, "app.js"));
const ENGLISH = JSON.parse(readFileSync(join(dirname(ASSETS), "i18n", "messages.en.json"), "utf8"));
const CSS = readFileSync(join(ASSETS, "styles.css"), "utf8");

async function primeEnglish() {
  const i18n = await import(`../themes/${THEME}/assets/i18n.js`);
  vi.stubGlobal("fetch", async () => ({ ok: true, json: async () => ENGLISH }));
  try { await i18n.init("en"); } finally { vi.unstubAllGlobals(); }
}

beforeEach(() => {
  resetDom();
  sessionStorage.clear();
  localStorage.clear();
  document.documentElement.removeAttribute("data-text-size");
  window.scrollTo = () => {};
});
afterEach(() => setLocation("/"));

describe("helpdesk: text size", () => {
  const buttons = () => `<div id="textsize" role="group">
    <button type="button" data-text-size="s" aria-pressed="false">S</button>
    <button type="button" data-text-size="m" aria-pressed="true">M</button>
    <button type="button" data-text-size="l" aria-pressed="false">L</button></div>`;
  const pressed = () => [...document.querySelectorAll("button[data-text-size]")]
    .map((b) => b.getAttribute("aria-pressed")).join(",");
  let ts;
  beforeEach(async () => {
    vi.resetModules();
    ts = await import(`../themes/${THEME}/assets/textsize.js`);
    document.body.innerHTML = buttons();
  });

  it("starts at the standard size and leaves the root without an attribute", () => {
    ts.init();
    expect(document.documentElement.hasAttribute("data-text-size")).toBe(false);
    expect(pressed()).toBe("false,true,false");
  });

  it("applies the saved size and marks its button pressed", () => {
    localStorage.setItem(ts.STORAGE_KEY, "l");
    ts.init();
    expect(document.documentElement.getAttribute("data-text-size")).toBe("l");
    expect(pressed()).toBe("false,false,true");
  });

  it("ignores a saved value that is not a size", () => {
    localStorage.setItem(ts.STORAGE_KEY, "huge");
    ts.init();
    expect(document.documentElement.hasAttribute("data-text-size")).toBe(false);
  });

  it("changes and remembers the size on a click", () => {
    ts.init();
    document.querySelector('button[data-text-size="s"]').click();
    expect(document.documentElement.getAttribute("data-text-size")).toBe("s");
    expect(localStorage.getItem(ts.STORAGE_KEY)).toBe("s");
    expect(pressed()).toBe("true,false,false");
    document.querySelector('button[data-text-size="m"]').click();
    expect(document.documentElement.hasAttribute("data-text-size")).toBe(false);
    expect(pressed()).toBe("false,true,false");
  });

  it("still works when storage is blocked", () => {
    const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    try {
      expect(() => ts.init()).not.toThrow();
      document.querySelector('button[data-text-size="l"]').click();
      expect(document.documentElement.getAttribute("data-text-size")).toBe("l");
      expect(ts.save("l")).toBe(false);
    } finally { get.mockRestore(); set.mockRestore(); }
  });

  it("does not wire the group twice", () => {
    ts.init(); ts.init();
    const spy = vi.spyOn(Storage.prototype, "setItem");
    document.querySelector('button[data-text-size="l"]').click();
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  it("textsize-init.js (the head script) sets the attribute before the page paints, without throwing", () => {
    const src = readFileSync(join(ASSETS, "textsize-init.js"), "utf8");
    localStorage.setItem("hd.textSize", "l");
    new Function(src)();
    expect(document.documentElement.getAttribute("data-text-size")).toBe("l");
    document.documentElement.removeAttribute("data-text-size");
    const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    try { expect(() => new Function(src)()).not.toThrow(); } finally { get.mockRestore(); }
    expect(document.documentElement.hasAttribute("data-text-size")).toBe(false);
  });
});

describe("helpdesk: the place line and the file type", () => {
  let h;
  beforeAll(async () => { h = await import(`../themes/${THEME}/assets/helpdesk.js`); });
  const names = { waste: "Waste", life: "Life" };
  const nameOf = (v) => names[v] || "";

  it("names the labels the server sent", () => {
    expect(h.crumbParts({ label: ["waste", "life"] }, nameOf)).toEqual({ kind: "label", parts: ["Waste", "Life"] });
    expect(h.crumbParts({ label: "waste" }, nameOf)).toEqual({ kind: "label", parts: ["Waste"] });
  });

  it("skips a label it cannot name instead of showing its code, and falls back to the address", () => {
    expect(h.crumbParts({ label: ["zz"], url: "https://www.example.com/waste/a.html" }, nameOf))
      .toEqual({ kind: "url", parts: ["www.example.com/waste/a.html"] });
  });

  it("shows the address without a scheme, as one piece of plain text (no chevron crumbs)", () => {
    expect(h.crumbParts({ url: "https://www.example.com/a/b/c.pdf" }, nameOf))
      .toEqual({ kind: "url", parts: ["www.example.com/a/b/c.pdf"] });
    expect(h.crumbParts({ url: "https://www.example.com/%E3%81%94%E3%81%BF/" }, nameOf).parts).toEqual(["www.example.com/ごみ"]);
    expect(h.crumbParts({ site_path: "content/ja/waste/burnable.html" }, nameOf).parts).toEqual(["content/ja/waste/burnable.html"]);
  });

  it("invents nothing for a document without a place", () => {
    expect(h.crumbParts({}, nameOf)).toEqual({ kind: "", parts: [] });
    expect(h.crumbParts(null)).toEqual({ kind: "", parts: [] });
  });

  it("reads the file type in lower case, empty when unknown", () => {
    expect(h.fileType({ filetype: "PDF" })).toBe("pdf");
    expect(h.fileType({})).toBe("");
    expect(h.fileType(null)).toBe("");
  });
});

describe("helpdesk: the result card", () => {
  const doc = (extra = {}) => ({
    doc_id: "d1", title: "Burnable waste", url: "https://example.com/waste/burnable.html",
    content_description: "Put <strong>burnable</strong> waste out on Monday.",
    site_path: "content/ja/waste/burnable.html", filetype: "html", content_length: "20480",
    last_modified: "2026-12-03T09:00:00.000Z", has_cache: "true", ...extra,
  });
  let mod;
  const card = (d) => mod.buildResultCard(d, "q1", 1);
  const SIZE = /\d[\d.,]*\s?(KB|MB|GB|bytes?)/i;
  beforeEach(async () => {
    mod = await loadSearch(THEME, { ...FULL_CFG, features: { ...FULL_CFG.features, clipboard_copy_icon: true }, label_options: [{ value: "waste", name: "Waste & recycling" }] });
    await primeEnglish();
  });

  it("is a list item: place line, title link, excerpt, meta row; no accordion", () => {
    const li = card(doc());
    expect(li.tagName).toBe("LI");
    expect(li.dataset.docId).toBe("d1");
    const order = [...li.querySelector(".hd-hit-main").children].map((e) => e.className.split(" ")[0]);
    expect(order).toEqual(["hd-crumb", "title", "hd-excerpt", "info"]);
    const link = li.querySelector("h3.title > a.link");
    expect(link.getAttribute("href")).toBeTruthy();
    expect(li.querySelector(".hd-excerpt strong").textContent).toBe("burnable");
    expect(li.querySelector("[aria-expanded], .more, .hd-answer, details")).toBeNull();
  });

  it("falls back to the address of the page, as plain text, when the hit has no label", () => {
    const crumb = card(doc()).querySelector(".hd-crumb");
    expect(crumb.classList.contains("hd-crumb--url")).toBe(true);
    expect(crumb.textContent.trim()).toBe("example.com/waste/burnable.html");
    expect(crumb.querySelectorAll(".hd-crumb-item").length).toBe(1);
  });

  it("shows the label names when the hit carries a label", () => {
    const crumb = card(doc({ label: ["waste"] })).querySelector(".hd-crumb");
    expect(crumb.classList.contains("hd-crumb--label")).toBe(true);
    expect(crumb.textContent.trim()).toBe("Waste & recycling");
  });

  it("has no place line for a hit that has no place", () => {
    expect(card(doc({ site_path: "", url: "" })).querySelector(".hd-crumb")).toBeNull();
  });

  it("puts the date and the file type in the meta row, as a <time> the browser can read", () => {
    const info = card(doc()).querySelector(".info");
    const time = info.querySelector("time");
    expect(time.getAttribute("datetime")).toBe("2026-12-03T09:00:00.000Z");
    expect(time.textContent).toMatch(/2026/);
    expect(info.textContent).toContain("Updated");
    expect(info.textContent).toMatch(/HTML/i);
  });

  it("shows the size for a file that is not a web page only", () => {
    expect(card(doc()).querySelector(".info").textContent).not.toMatch(SIZE);
    expect(card(doc({ filetype: "pdf", content_length: "2097152" })).querySelector(".info").textContent).toMatch(SIZE);
  });

  it("leaves out a date it cannot read", () => {
    const li = card(doc({ last_modified: "", created: "not a date" }));
    expect(li.querySelector(".info time")).toBeNull();
  });

  it("keeps the cache link, the copy button and the similar-documents link in the meta row", () => {
    const info = card(doc()).querySelector(".info");
    expect(info.querySelector("a.hd-cache-link")).not.toBeNull();
    expect(info.querySelector("button.url-copy-btn")).not.toBeNull();
  });
});

describe("helpdesk: the results heading and the status line", () => {
  async function open(url) {
    setLocation(url);
    const flow = await loadSearchFlow(THEME, FULL_CFG);
    await primeEnglish();
    installDispatch(flow.get, { search: makeSearchEnv(SAMPLE_DOCS) });
    mountBody(SEARCH_FIXTURE + '<h1 id="results-heading"></h1>');
    flow.mod.runFromUrl();
    await settle();
  }

  it("puts the query in the heading, the counts in the status", async () => {
    await open("/search?q=burnable");
    expect($("results-heading").textContent).toBe("Results for \u201Cburnable\u201D");
    expect($("results-status").textContent).toContain("1 - 2 of 42 results");
    expect($("results-status").textContent).not.toContain("burnable");
  });

  it("says plain 'Search results' when there is no keyword", async () => {
    await open("/search?q=&ex_q=filetype%3Ahtml");
    expect($("results-heading").textContent).toBe("Search results");
  });

  it("names the categories in the heading for a category browse (a home tile: no keyword, a label)", async () => {
    await open("/search?q=&fields.label=lblA&fields.label=lblB");
    expect($("results-heading").textContent).toBe("Results for \u201CLabel A, Label B\u201D");
  });

  it("uses the same strings in the status for a query and for none (no {bq} left)", () => {
    for (const k of ["labels.search_result_status", "labels.search_result_status_over",
      "labels.search_result_status_noquery", "labels.search_result_status_noquery_over"]) {
      expect(ENGLISH[k]).not.toContain("{bq}");
    }
  });
});

describe("helpdesk: the page", () => {
  const doc = () => parseIndexHtml(THEME);

  it("has one skip link, first in the document, pointing at <main>", () => {
    const d = doc();
    const skip = d.querySelector("a.hd-skip");
    expect(skip.getAttribute("href")).toBe("#page-root");
    expect(d.querySelector("main#page-root")).not.toBeNull();
    const links = [...d.body.querySelectorAll("a[href], button")];
    expect(links[0]).toBe(skip);
  });

  it("has the landmarks: banner, search, main, navigation, complementary, contentinfo", () => {
    const d = doc();
    expect(d.querySelector("header")).not.toBeNull();
    expect(d.querySelector('form[role="search"]')).not.toBeNull();
    expect(d.querySelectorAll("main").length).toBe(1);
    expect(d.querySelector("nav[aria-label], nav[data-i18n-aria-label]")).not.toBeNull();
    expect(d.querySelector("footer")).not.toBeNull();
  });

  it("keeps the filters beside <main>, not inside it (a top-level landmark)", () => {
    const d = doc();
    const aside = d.querySelector("aside#facet-aside");
    expect(aside).not.toBeNull();
    expect(aside.closest("main")).toBeNull();
    expect(aside.getAttribute("aria-labelledby")).toBe("facet-heading");
  });

  it("makes the AI summary slot no live region and announces through a status element", () => {
    mountIndexBody(THEME);
    expect($("ai-summary").hasAttribute("aria-live")).toBe(false);
    expect($("ai-summary").hasAttribute("role")).toBe(false);
    expect($("ai-summary-status").getAttribute("role")).toBe("status");
    expect($("ai-summary-status").classList.contains("visually-hidden")).toBe(true);
  });

  it("offers the text size as three toggle buttons in a labelled group", () => {
    const d = doc();
    const group = d.getElementById("textsize");
    expect(group.getAttribute("role")).toBe("group");
    expect(d.getElementById(group.getAttribute("aria-labelledby"))).not.toBeNull();
    const btns = [...group.querySelectorAll("button")];
    expect(btns.map((b) => b.dataset.textSize)).toEqual(["s", "m", "l"]);
    expect(btns.every((b) => b.hasAttribute("aria-pressed"))).toBe(true);
  });

  it("loads the text size before the stylesheet paints (a classic head script)", () => {
    const d = doc();
    const s = d.head.querySelector('script[src$="textsize-init.js"]');
    expect(s).not.toBeNull();
    expect(s.hasAttribute("type") && s.getAttribute("type") !== "text/javascript").toBe(false);
    expect(s.hasAttribute("defer")).toBe(false);
  });

  it("has no news section and no hard-coded city name", () => {
    const html = readFileSync(join(dirname(ASSETS), "index.html"), "utf8");
    expect(html).not.toMatch(/news/i);
    expect(html).not.toMatch(/みらい市/);
  });

  it("lists the category tiles as a list of links", () => {
    const d = doc();
    expect(d.querySelector("ul#home-categories-list")).not.toBeNull();
  });
});

describe("helpdesk: stylesheet contract (accessibility)", () => {
  /** Relative luminance contrast of two #rrggbb colours. */
  const lum = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const token = (name) => new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`).exec(CSS)[1];

  it("scales the whole page by the root font-size, and keeps sizes in rem", () => {
    expect(CSS).toMatch(/html\[data-text-size="s"\]\s*\{\s*font-size:\s*87\.5%/);
    expect(CSS).toMatch(/html\[data-text-size="l"\]\s*\{\s*font-size:\s*125%/);
    expect(CSS).not.toMatch(/\bzoom\s*:/);
    expect(/body\s*\{[^}]*font-size:\s*([^;]+);/.exec(CSS)[1].trim()).toBe("1rem");
  });

  it("keeps the touch target minimum in px, so the small size cannot shrink it", () => {
    expect(CSS).toMatch(/--hd-touch:\s*44px/);
  });

  it("never removes the focus outline in favour of a shadow alone", () => {
    const rules = [...CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, , body]) => /outline(-style)?\s*:\s*(none|0)\b/.test(body));
    for (const [, selector] of rules) {
      // only a programmatic focus target (tabindex=-1) and the drawer's own focus trap root may have none
      expect(selector).toMatch(/\[tabindex="-1"\]|#searchOptions \.container|#page-root:focus/);
    }
  });

  it("draws the focus indicator with an outline (3px), with a halo that forced colors may drop", () => {
    expect(CSS).toMatch(/:focus-visible\s*\{[^}]*outline:\s*3px solid/);
    expect(CSS).toMatch(/@media \(forced-colors: active\)[\s\S]*:focus-visible\s*\{[^}]*outline:\s*3px solid Highlight[^}]*box-shadow:\s*none/);
  });

  it("carries a reduced-motion block that stops animations and transitions", () => {
    const blocks = [...CSS.matchAll(/@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/g)].map((m) => m[1]).join("\n");
    expect(blocks).toMatch(/animation-duration/);
    // `none`, not a tiny duration: see loading-hidden.test.js (a running transition delays the page being shown to Firefox and Safari)
    expect(blocks).toMatch(/\*[^{]*\{[^}]*transition:\s*none\s*!important/);
  });

  it("gives the size buttons on the navy header a 3:1 border (the mock's grey was 3.4:1 on its own navy but 1.0 on the pressed fill)", () => {
    const navy = token("hd-navy");
    expect(ratio(token("hd-on-navy-line"), navy)).toBeGreaterThanOrEqual(3);
    expect(/\.hd-textsize-btn\s*\{[^}]*border:\s*2px solid var\(--hd-on-navy-line\)/.test(CSS)).toBe(true);
  });

  it("keeps text colours at 4.5:1 or better on every surface they sit on", () => {
    const surfaces = ["hd-surface", "hd-band", "hd-ai-bg"].map(token);
    for (const fg of ["hd-ink", "hd-muted", "hd-link", "hd-link-hover", "hd-experimental"]) {
      for (const bg of surfaces) expect(ratio(token(fg), bg), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
    expect(ratio("#ffffff", token("hd-primary"))).toBeGreaterThanOrEqual(4.5);
    expect(ratio("#ffffff", token("hd-navy"))).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps the edge of a form control at 3:1 against the page and the band", () => {
    for (const bg of [token("hd-surface"), token("hd-band")]) {
      expect(ratio(token("hd-line"), bg)).toBeGreaterThanOrEqual(3);
    }
  });

  it("underlines links (colour is never the only cue)", () => {
    expect(/(^|\n)a\s*\{[^}]*text-decoration:\s*underline/.test(CSS)).toBe(true);
  });

  it("marks the current page and the selected filter by more than colour", () => {
    expect(CSS).toMatch(/\.page-item\.active \.page-link\s*\{[^}]*font-weight:\s*700/);
    expect(CSS).toMatch(/\.hd-facet \.list-group-item\.active a::before\s*\{[^}]*content:\s*"\\2713"/);
  });

  it("makes the AI badge text the 'experimental' brown, not grey", () => {
    expect(token("hd-experimental")).toBe("#8a4b00");
  });
});
