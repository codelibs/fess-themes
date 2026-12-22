// SPDX-License-Identifier: Apache-2.0
// scholarly: what runSearch() and the record card leave on the page, with the theme's real English bundle.
//
//   1. A record: the type badge, the title link (through go/), the authors (first three and "et al."), the publisher and
//      year, the DOI link, the Cite button; a stock Fess hit has the same card without them, and never an empty label.
//   2. Nothing of the catalogue fields is HTML: an author or a publisher that looks like markup is text.
//   3. The title: the highlighted content_title, or the whole title when the server cut content_title short.
//   4. The citation panel: opens on Cite with the focus in the box, text or BibTeX, Copy writes what the box holds,
//      a refusal says so, Escape and Close give the focus back to Cite.
//   5. The refine rail: the year timeline, type, author and subject groups; a click is an ex_q clause (quoted when it needs to be)
//      and a search; the clause is read back from the URL; the chip above the results removes it; a long list opens in full.
//   6. Sort: the select of the toolbar, newest first by pub_year when the server lists it, and its change is a navigation.
//   7. A search the server rejects with HTTP 400 leaves no record, status, pager or rail of the previous one.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadSearchFlow } from "./helpers/loadSearch.js";
import { modulePath } from "./helpers/themes.js";
import { resetDom, mountBody, setLocation } from "./helpers/dom.js";
import { SEARCH_FIXTURE, SAMPLE_DOCS, makeSearchEnv, installDispatch, settle } from "./helpers/searchFlow.js";

const THEME = "scholarly";
const ENGLISH = JSON.parse(readFileSync(join(dirname(dirname(modulePath(THEME, "app.js"))), "i18n", "messages.en.json"), "utf8"));

const CFG = {
  features: { clipboard_copy_icon: true, search_log_enabled: true },
  facet_fields: ["label", "doc_type", "author", "pub_year"],
  sort_options: [
    { value: "", label_key: "labels.search_result_sort_score_desc" },
    { value: "last_modified.desc", label_key: "labels.search_result_sort_last_modified_desc" },
  ],
  label_options: [{ value: "lblA", name: "Label A" }, { value: "lblB", name: "Label B" }],
  facet_views: [],
  num_options: [10, 20, 50],
  lang_options: [],
};

async function loadFlow(cfg = CFG) {
  const flow = await loadSearchFlow(THEME, cfg);
  const i18n = await import(`../themes/${THEME}/assets/i18n.js`);
  vi.stubGlobal("fetch", async () => ({ ok: true, json: async () => ENGLISH }));
  try { await i18n.init("en"); } finally { vi.unstubAllGlobals(); }
  return flow;
}

const FULL = {
  doc_id: "p1", title: "Notes on the Analytical Engine", content_title: "Notes on the <strong>Analytical</strong> Engine",
  url: "https://repo.example.org/notes.pdf", url_link: "https://repo.example.org/notes.pdf", site_path: "repo.example.org/notes.pdf",
  filetype: "pdf", content_description: "a <strong>translation</strong> with notes", last_modified: "2023-05-02T00:00:00Z",
  author: ["Lovelace, Ada", "Babbage, Charles", "Menabrea, Luigi", "Somerville, Mary"], publisher: "Taylor's Scientific Memoirs",
  pub_year: "1843", doc_type: "article", doi: "10.5555/memoirs.1843.3", has_cache: "true", content_length: 2048, click_count: 12,
};
const STOCK = {
  doc_id: "p2", title: "Opening hours", content_title: "Opening hours", url: "https://repo.example.org/hours.html",
  url_link: "https://repo.example.org/hours.html", site_path: "repo.example.org/hours.html", filetype: "html",
  content_description: "when the reading room is open", last_modified: "2024-05-02T00:00:00Z",
};

const $ = (id) => document.getElementById(id);
const text = (node) => node.textContent.replace(/\s+/g, " ").trim();

beforeEach(() => {
  resetDom();
  window.scrollTo = () => {};
  setLocation("/search?q=engine");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("scholarly: the record card", () => {
  it("shows a record: badge, title, authors with et al., publisher and year, abstract, DOI and Cite", async () => {
    const { mod } = await loadFlow();
    mod._state.requestedTime = 1700000000000;
    const li = mod.buildResultCard(FULL, "qid", 1);
    expect(text(li.querySelector(".sc-badge"))).toBe("Article");
    expect(li.querySelector(".sc-badge").classList.contains("sc-type-article")).toBe(true);
    const a = li.querySelector("h3.title a.link");
    expect(a.getAttribute("href")).toMatch(/^go\/\?rt=1700000000000&docId=p1&queryId=qid&order=0$/);
    expect(a.getAttribute("data-uri")).toBe(FULL.url);
    expect(a.innerHTML).toBe("Notes on the <strong>Analytical</strong> Engine");
    expect(text(li.querySelector(".sc-authors"))).toBe("Lovelace, Ada; Babbage, Charles; Menabrea, Luigi et al.");
    expect(text(li.querySelector(".sc-source"))).toBe("Taylor's Scientific Memoirs · 1843");
    expect(li.querySelector(".description").innerHTML).toBe("a <strong>translation</strong> with notes");
    const doi = li.querySelector("a.sc-doi");
    expect(doi.getAttribute("href")).toBe("https://doi.org/10.5555/memoirs.1843.3");
    expect(doi.getAttribute("target")).toBe("_blank");
    expect(doi.getAttribute("rel")).toBe("noopener noreferrer");
    expect(doi.getAttribute("aria-label")).toContain("DOI");
    expect(li.querySelector(".sc-cite-btn").getAttribute("aria-expanded")).toBe("false");
    expect(text(li.querySelector(".sc-facts"))).toBe("2.0 kB · 12 views");
    expect(li.querySelector("a.cache").getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("shows a stock Fess hit without the catalogue fields: the file format as the badge, the last change, no empty line, no DOI", async () => {
    const { mod } = await loadFlow();
    const li = mod.buildResultCard(STOCK, "qid", 2);
    expect(text(li.querySelector(".sc-badge"))).toBe("HTML");
    expect(li.querySelector(".sc-badge").classList.contains("sc-type-format")).toBe(true);
    expect(li.querySelector(".sc-authors")).toBeNull();
    expect(text(li.querySelector(".sc-source"))).toMatch(/^Updated 2024-05-02/);
    expect(li.querySelector("a.sc-doi")).toBeNull();
    expect(li.querySelector(".sc-cite-btn")).not.toBeNull();
    expect(li.querySelector("a.cache")).toBeNull();
    expect(li.getAttribute("id")).toBe("result1");
  });

  it("draws no badge, no byline and no source line for a hit that says nothing", async () => {
    const { mod } = await loadFlow();
    const li = mod.buildResultCard({ doc_id: "p3", title: "Bare", url: "https://x.example/" }, "qid", 1);
    expect(li.querySelector(".sc-kicker")).toBeNull();
    expect(li.querySelector(".sc-authors")).toBeNull();
    expect(li.querySelector(".sc-source")).toBeNull();
    expect(text(li.querySelector("h3.title a"))).toBe("Bare");
  });

  it("names a doc_type the theme does not know as it was written, and a known one in the language of the bundle", async () => {
    const { mod } = await loadFlow();
    expect(text(mod.buildResultCard({ ...FULL, doc_type: "Poster session" }, "q", 1).querySelector(".sc-badge"))).toBe("Poster session");
    expect(text(mod.buildResultCard({ ...FULL, doc_type: "journal-article" }, "q", 1).querySelector(".sc-badge"))).toBe("Article");
    expect(text(mod.buildResultCard({ ...FULL, doc_type: "inproceedings" }, "q", 1).querySelector(".sc-badge"))).toBe("Conference paper");
  });

  it("writes every catalogue field as text, never as markup", async () => {
    const { mod } = await loadFlow();
    const hostile = '<img src=x onerror="window.__pwned=1">';
    const li = mod.buildResultCard({
      ...FULL, author: [hostile], publisher: hostile, doc_type: hostile, doi: "10.5555/" + hostile, pub_year: "1999",
    }, "q", 1);
    document.body.appendChild(li);
    expect(li.querySelector("img")).toBeNull();
    expect(text(li.querySelector(".sc-authors"))).toBe(hostile);
    expect(text(li.querySelector(".sc-source"))).toBe(hostile + " · 1999");
    expect(text(li.querySelector(".sc-badge"))).toBe(hostile);
    expect(window.__pwned).toBeUndefined();
  });

  it("shows the whole title when the server cut content_title short, and the highlighted one when it did not", async () => {
    const { mod } = await loadFlow();
    const long = "Anonymised search sessions of a university library, 2017-2019";
    const cut = mod.buildResultCard({ ...FULL, title: long, content_title: "Anonymised search sessions of a university libr..." }, "q", 1);
    expect(cut.querySelector("h3 a").textContent).toBe(long);
    expect(cut.querySelector("h3 a strong")).toBeNull();
    const whole = mod.buildResultCard({ ...FULL, title: "Short <b> title", content_title: "<strong>Short</strong> &lt;b&gt; title" }, "q", 1);
    expect(whole.querySelector("h3 a strong").textContent).toBe("Short");
    // a title that really ends with "..." is not "cut": nothing longer exists
    const dots = mod.buildResultCard({ ...FULL, title: "To be continued...", content_title: "To be continued..." }, "q", 1);
    expect(dots.querySelector("h3 a").textContent).toBe("To be continued...");
  });
});

describe("scholarly: the citation panel", () => {
  function openPanel(flow, hit = FULL) {
    const li = flow.mod.buildResultCard(hit, "qid", 1);
    document.body.appendChild(li);
    const btn = li.querySelector(".sc-cite-btn");
    const panel = li.querySelector(".sc-cite");
    return { li, btn, panel, box: panel.querySelector("textarea"), status: panel.querySelector(".sc-cite-status") };
  }

  it("is closed, labelled and tied to its button until Cite is pressed", async () => {
    const { btn, panel } = openPanel(await loadFlow());
    expect(panel.hidden).toBe(true);
    expect(btn.getAttribute("aria-controls")).toBe(panel.id);
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    expect(panel.getAttribute("aria-label")).toBe("Cite this record");
  });

  it("can take the focus itself, so that Escape reaches it in Safari, which does not focus a radio button a mouse presses", async () => {
    const { panel } = openPanel(await loadFlow());
    expect(panel.getAttribute("tabindex")).toBe("-1");
  });

  it("opens with the reference as text and the focus in the box", async () => {
    const { btn, panel, box } = openPanel(await loadFlow());
    btn.click();
    expect(panel.hidden).toBe(false);
    expect(btn.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(box);
    expect(box.readOnly).toBe(true);
    expect(box.value).toBe("Lovelace, Ada; Babbage, Charles; Menabrea, Luigi; Somerville, Mary (1843). Notes on the Analytical Engine. Taylor's Scientific Memoirs. https://doi.org/10.5555/memoirs.1843.3");
  });

  it("takes the title from the index field, not from the highlighted content_title", async () => {
    const { btn, box } = openPanel(await loadFlow());
    btn.click();
    expect(box.value).toContain("Notes on the Analytical Engine.");
    expect(box.value).not.toContain("<strong>");
  });

  it("switches to BibTeX and back", async () => {
    const { btn, panel, box } = openPanel(await loadFlow());
    btn.click();
    const [textRadio, bibRadio] = panel.querySelectorAll("input[type=radio]");
    expect(textRadio.checked).toBe(true);
    bibRadio.checked = true;
    bibRadio.dispatchEvent(new Event("change", { bubbles: true }));
    expect(box.value.startsWith("@article{lovelace1843notes,")).toBe(true);
    expect(box.value).toContain("author = {Lovelace, Ada and Babbage, Charles and Menabrea, Luigi and Somerville, Mary}");
    textRadio.checked = true;
    textRadio.dispatchEvent(new Event("change", { bubbles: true }));
    expect(box.value.startsWith("Lovelace, Ada;")).toBe(true);
  });

  it("keeps the radio groups of two records apart", async () => {
    const flow = await loadFlow();
    const a = openPanel(flow).panel.querySelector("input[type=radio]").name;
    const b = openPanel(flow).panel.querySelector("input[type=radio]").name;
    expect(a).not.toBe(b);
  });

  it("cites a stock hit by title and link with the retrieval date", async () => {
    const { btn, box } = openPanel(await loadFlow(), STOCK);
    btn.click();
    expect(box.value).toMatch(/^Opening hours\. \(n\.d\.\)\. Retrieved \d{4}-\d{2}-\d{2}, from https:\/\/repo\.example\.org\/hours\.html$/);
  });

  it("copies what the box holds and says so", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const { btn, panel, box, status } = openPanel(await loadFlow());
    btn.click();
    panel.querySelector("button.btn-primary").click();
    await settle();
    expect(writeText).toHaveBeenCalledWith(box.value);
    expect(status.textContent).toBe("Citation copied");
    expect(status.getAttribute("role")).toBe("status");
  });

  it("says when the browser refuses, and leaves the text selected", async () => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: vi.fn(async () => { throw new Error("denied"); }) }, configurable: true });
    const { btn, panel, box, status } = openPanel(await loadFlow());
    btn.click();
    panel.querySelector("button.btn-primary").click();
    await settle();
    expect(status.textContent).toBe("Could not copy. Select the text and copy it yourself.");
    expect(document.activeElement).toBe(box);
  });

  it("closes on Close and on Escape, with the focus back on Cite", async () => {
    const { btn, panel, box } = openPanel(await loadFlow());
    btn.click();
    panel.querySelector("button.btn-light").click();
    expect(panel.hidden).toBe(true);
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(btn);
    btn.click();
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(panel.hidden).toBe(true);
    expect(document.activeElement).toBe(btn);
    // Cite again while open closes it
    btn.click();
    btn.click();
    expect(panel.hidden).toBe(true);
  });
});

describe("scholarly: the refine rail", () => {
  const FACETS = [
    { name: "pub_year", result: [{ value: "2019", count: 3 }, { value: "2021", count: 5 }, { value: "x", count: 9 }] },
    { name: "doc_type", result: [{ value: "article", count: 6 }, { value: "Poster session", count: 2 }] },
    { name: "author", result: [{ value: "Lovelace, Ada", count: 4 }, { value: "Babbage, Charles", count: 2 }] },
    { name: "label", result: [{ value: "lblA", count: 5 }, { value: "lblB", count: 0 }] },
    { name: "publisher", result: [{ value: "Linden Academic Press", count: 2 }] },
  ];

  async function searched(extra = {}, cfg = CFG) {
    const flow = await loadFlow(cfg);
    installDispatch(flow.get, { search: makeSearchEnv([FULL, STOCK], { facet_field: FACETS, ...extra }) });
    mountBody(SEARCH_FIXTURE);
    flow.mod._state.q = "engine";
    await flow.mod.runSearch();
    await settle();
    return flow;
  }
  const lastSearch = (flow) => flow.get.mock.calls.filter((c) => c[0] === "/search").at(-1)[1];
  const groupTitles = (root) => [...root.querySelectorAll("ul.list-group > li:first-child")].map(text);

  it("asks for the facet fields the server lists, label first", async () => {
    const flow = await searched();
    expect(lastSearch(flow)["facet.field"]).toEqual(["label", "doc_type", "author", "pub_year"]);
  });

  it("asks for label alone from a server that lists none", async () => {
    const flow = await searched({}, { ...CFG, facet_fields: undefined });
    expect(lastSearch(flow)["facet.field"]).toEqual(["label"]);
  });

  it("draws the rail: year, type, author, subject, then the other fields, under a heading", async () => {
    await searched();
    const body = $("facet-body");
    expect(text(body.querySelector("h2.sc-rail-title"))).toBe("Refine results");
    expect(groupTitles(body)).toEqual(["Year", "Type", "Author", "Subject", "Publisher"]);
    expect([...body.querySelectorAll(".sc-facet[data-field=doc_type] a")].map((a) => text(a))).toEqual(["Article 6", "Poster session 2"]);
    // the subject of a label with no record is not offered, and it is named as the administrator named it
    expect([...body.querySelectorAll(".sc-facet[data-field=label] a")].map((a) => text(a))).toEqual(["Label A 5"]);
  });

  it("copies the whole rail, the timeline included, to the mobile panel", async () => {
    const flow = await searched();
    expect(groupTitles($("facet-body-mobile"))).toEqual(["Year", "Type", "Author", "Subject", "Publisher"]);
    expect($("facet-body-mobile").querySelectorAll(".sc-bars button.sc-bar").length).toBe(2);
    // a press on the copy in the mobile panel is a press on the bar of the rail
    $("facet-body-mobile").querySelector(".sc-bars button.sc-bar").click();
    await settle();
    expect(lastSearch(flow).ex_q).toEqual(["pub_year:2019"]);
  });

  it("draws the year timeline: a control per year with records, an empty slot for the year without, an accessible name each", async () => {
    await searched();
    const chart = $("facet-body").querySelector(".sc-bars");
    expect(chart.getAttribute("aria-label")).toBe("Publication year");
    const bars = [...chart.children];
    expect(bars.map((b) => b.tagName + (b.classList.contains("sc-bar-empty") ? ".empty" : ""))).toEqual(["BUTTON", "SPAN.empty", "BUTTON"]);
    expect(bars[0].getAttribute("aria-label")).toBe("Records in 2019: 3");
    expect(bars[2].getAttribute("aria-label")).toBe("Records in 2021: 5");
    expect(bars[0].type).toBe("button");
    expect(bars[0].getAttribute("aria-pressed")).toBe("false");
    expect(bars[2].querySelector(".sc-bar-fill").style.height).toBe("100%");
    expect(bars[0].querySelector(".sc-bar-fill").style.height).toBe("60%");
    expect([...$("facet-body").querySelector(".sc-axis").children].map(text)).toEqual(["2019", "2021"]);
  });

  it("narrows to a year on a click: ex_q pub_year:2019, a chip, and the bar pressed; a second click clears it", async () => {
    const flow = await searched();
    $("facet-body").querySelector(".sc-bars button.sc-bar").click();
    await settle();
    expect(lastSearch(flow).ex_q).toEqual(["pub_year:2019"]);
    expect(flow.mod._state.year).toEqual({ from: 2019, to: 2019 });
    expect(text($("active-chips"))).toContain("Year: 2019");
    expect($("facet-body").querySelector(".sc-bars button.sc-bar.active").getAttribute("aria-pressed")).toBe("true");
    $("facet-body").querySelector(".sc-bars button.sc-bar.active").click();
    await settle();
    expect(lastSearch(flow).ex_q).toBeUndefined();
    expect(flow.mod._state.year).toBeNull();
  });

  it("narrows to a range of years for a wide bucket, and the chip says from-to", async () => {
    const wide = [{ name: "pub_year", result: [{ value: "1965", count: 1 }, { value: "2021", count: 5 }] }];
    const flow = await searched({ facet_field: wide });
    $("facet-body").querySelector(".sc-bars button.sc-bar").click();
    await settle();
    expect(lastSearch(flow).ex_q).toEqual(["pub_year:[1960 TO 1969]"]);
    expect(text($("active-chips"))).toContain("Year: 1960\u20131969");
  });

  it("removes the year with the chip", async () => {
    const flow = await searched();
    $("facet-body").querySelector(".sc-bars button.sc-bar").click();
    await settle();
    $("active-chips").querySelector("button.active-chip-remove").click();
    await settle();
    expect(flow.mod._state.year).toBeNull();
    expect(lastSearch(flow).ex_q).toBeUndefined();
  });

  it("sends an author with a comma as a quoted clause, and lets several authors narrow together", async () => {
    const flow = await searched();
    const link = (name) => [...$("facet-body").querySelectorAll(".sc-facet[data-field=author] a")].find((a) => text(a).startsWith(name));
    link("Lovelace").click();
    await settle();
    expect(lastSearch(flow).ex_q).toEqual(['author:"Lovelace, Ada"']);
    expect(link("Lovelace").parentElement.classList.contains("active")).toBe(true);
    expect(link("Lovelace").getAttribute("aria-current")).toBe("true");
    link("Babbage").click();
    await settle();
    expect(lastSearch(flow).ex_q).toEqual(['author:"Lovelace, Ada"', 'author:"Babbage, Charles"']);
    expect(text($("active-chips"))).toContain("Author: Lovelace, Ada");
  });

  it("names the subject and the type in the chips", async () => {
    const flow = await searched();
    [...$("facet-body").querySelectorAll(".sc-facet[data-field=label] a")][0].click();
    await settle();
    [...$("facet-body").querySelectorAll(".sc-facet[data-field=doc_type] a")][0].click();
    await settle();
    expect(lastSearch(flow).ex_q).toEqual(["label:lblA", "doc_type:article"]);
    const chips = text($("active-chips"));
    expect(chips).toContain("Subject: Label A");
    expect(chips).toContain("Type: Article");
  });

  it("reads the clauses of the URL back into the rail and sends them again", async () => {
    setLocation("/search?q=engine&ex_q=pub_year:%5B2010%20TO%202019%5D&ex_q=author:%22Lovelace,%20Ada%22&ex_q=label:lblA&ex_q=filetype:pdf");
    const flow = await loadFlow();
    installDispatch(flow.get, { search: makeSearchEnv([FULL], { facet_field: FACETS }) });
    mountBody(SEARCH_FIXTURE);
    flow.mod.runFromUrl();
    await settle();
    const s = flow.mod._state;
    expect(s.year).toEqual({ from: 2010, to: 2019 });
    expect(s.facets).toEqual({ author: ["Lovelace, Ada"], label: ["lblA"] });
    expect(s.exQ).toEqual(["filetype:pdf"]);
    expect(lastSearch(flow).ex_q).toEqual(['author:"Lovelace, Ada"', "label:lblA", "pub_year:[2010 TO 2019]", "filetype:pdf"]);
  });

  it("shows the first eight values of a long list, and the rest on Show more", async () => {
    const many = { name: "author", result: Array.from({ length: 11 }, (_, i) => ({ value: "Author " + (i + 1), count: 20 - i })) };
    await searched({ facet_field: [many] });
    const group = () => $("facet-body").querySelector(".sc-facet[data-field=author]");
    expect(group().querySelectorAll("li:not(.sc-facet-more):not(:first-child)").length).toBe(8);
    const more = group().querySelector("a[data-facet-toggle=author]");
    expect(text(more)).toBe("Show more");
    more.click();
    expect(group().querySelectorAll("li:not(.sc-facet-more):not(:first-child)").length).toBe(11);
    expect(text(group().querySelector("a[data-facet-toggle=author]"))).toBe("Show fewer");
    expect(document.activeElement.getAttribute("data-facet-toggle")).toBe("author");
    // the mobile copy is drawn again with it
    expect($("facet-body-mobile").querySelectorAll(".sc-facet[data-field=author] li:not(.sc-facet-more):not(:first-child)").length).toBe(11);
  });

  it("keeps a selected value of a long list on show even when it is not among the first eight", async () => {
    const many = { name: "author", result: Array.from({ length: 11 }, (_, i) => ({ value: "Author " + (i + 1), count: 20 - i })) };
    const flow = await searched({ facet_field: [many] });
    flow.mod._state.facets = { author: ["Author 11"] };
    await flow.mod.runSearch();
    await settle();
    const names = [...$("facet-body").querySelectorAll(".sc-facet[data-field=author] a:not([data-facet-toggle])")].map((a) => text(a));
    expect(names.length).toBe(9);
    expect(names.at(-1)).toMatch(/^Author 11/);
  });

  it("leaves out a server group that has nothing to choose, so no heading stands over nothing", async () => {
    const flow = await searched({ facet_query: [{ value: "filetype:html", count: 0 }, { value: "filetype:pdf", count: 0 }] }, {
      ...CFG,
      facet_views: [{ group_name: "labels.facet_filetype_title", queries: [{ value: "filetype:html", label_key: "labels.facet_filetype_html" }, { value: "filetype:pdf", label_key: "labels.facet_filetype_pdf" }] }],
    });
    expect(groupTitles($("facet-body"))).not.toContain("File Type");
    // while a group that has a value under it keeps its heading
    flow.get.mockClear();
    installDispatch(flow.get, { search: makeSearchEnv([FULL], { facet_field: FACETS, facet_query: [{ value: "filetype:html", count: 3 }, { value: "filetype:pdf", count: 0 }] }) });
    await flow.mod.runSearch();
    await settle();
    expect(groupTitles($("facet-body"))).toContain("File Type");
  });

  it("shows no rail group for a field the response has no value for, and none of the catalogue ones on a stock Fess", async () => {
    await searched({ facet_field: [{ name: "label", result: [{ value: "lblA", count: 5 }] }] });
    expect(groupTitles($("facet-body"))).toEqual(["Subject"]);
  });
});

describe("scholarly: one year in the address", () => {
  const YEARS = [{ name: "pub_year", result: [{ value: "2019", count: 3 }, { value: "2021", count: 5 }] }];

  async function fromUrl(url) {
    setLocation(url);
    const flow = await loadFlow();
    installDispatch(flow.get, { search: makeSearchEnv([FULL, STOCK], { facet_field: YEARS }) });
    mountBody(SEARCH_FIXTURE);
    flow.mod.runFromUrl();
    await settle();
    return flow;
  }
  const lastSearch = (flow) => flow.get.mock.calls.filter((c) => c[0] === "/search").at(-1)[1];
  const bars = () => [...$("facet-body").querySelectorAll(".sc-bars button.sc-bar")];

  it("is the selection of the timeline and not a value of the pub_year facet", async () => {
    // pub_year is in facet_fields of CFG, which is what used to make the clause read as a facet value
    const flow = await fromUrl("/search?q=engine&ex_q=pub_year:2019");
    expect(flow.mod._state.year).toEqual({ from: 2019, to: 2019 });
    expect(flow.mod._state.facets.pub_year).toBeUndefined();
    expect(lastSearch(flow).ex_q).toEqual(["pub_year:2019"]);
    expect(bars().map((b) => b.getAttribute("aria-pressed"))).toEqual(["true", "false"]);
    expect(text($("active-chips"))).toContain("Year: 2019");
    expect(new URLSearchParams(location.search).getAll("ex_q")).toEqual(["pub_year:2019"]);
  });

  it("does not take a hand-written year outside 1000 to 2999 for the selection of the timeline", async () => {
    const flow = await fromUrl("/search?q=engine&ex_q=pub_year:0999");
    expect(flow.mod._state.year).toBeNull();
    expect(lastSearch(flow).ex_q).toEqual(["pub_year:0999"]);
    expect(bars().map((b) => b.getAttribute("aria-pressed"))).toEqual(["false", "false"]);
  });

  it("is released by pressing its bar again, not doubled", async () => {
    const flow = await fromUrl("/search?q=engine&ex_q=pub_year:2019");
    bars()[0].click();
    await settle();
    expect(flow.mod._state.year).toBeNull();
    expect(lastSearch(flow).ex_q).toBeUndefined();
    expect(bars().map((b) => b.getAttribute("aria-pressed"))).toEqual(["false", "false"]);
    expect(location.search).not.toContain("pub_year");
  });

  it("is replaced by the year of another bar once released and pressed", async () => {
    const flow = await fromUrl("/search?q=engine&ex_q=pub_year:2019");
    bars()[0].click();
    await settle();
    bars()[1].click();
    await settle();
    expect(lastSearch(flow).ex_q).toEqual(["pub_year:2021"]);
  });

  it("is kept when the sort changes", async () => {
    const flow = await fromUrl("/search?q=engine&ex_q=pub_year:2019");
    $("sc-sort").value = "pub_year.desc";
    $("sc-sort").dispatchEvent(new Event("change", { bubbles: true }));
    const params = new URLSearchParams(flow.navigate.mock.calls.at(-1)[0].split("?")[1]);
    expect(params.getAll("ex_q")).toEqual(["pub_year:2019"]);
    expect(params.get("sort")).toBe("pub_year.desc");
  });

  it("is read the same when the server does not list pub_year as a facet field", async () => {
    setLocation("/search?q=engine&ex_q=pub_year:2019");
    const flow = await loadFlow({ ...CFG, facet_fields: ["label"] });
    installDispatch(flow.get, { search: makeSearchEnv([FULL], { facet_field: YEARS }) });
    mountBody(SEARCH_FIXTURE);
    flow.mod.runFromUrl();
    await settle();
    expect(flow.mod._state.year).toEqual({ from: 2019, to: 2019 });
    expect(flow.mod._state.facets.pub_year).toBeUndefined();
  });

  it("leaves a second year clause of the address as it is", async () => {
    const flow = await fromUrl("/search?q=engine&ex_q=pub_year:2019&ex_q=pub_year:2020");
    expect(flow.mod._state.year).toEqual({ from: 2019, to: 2019 });
    expect(flow.mod._state.exQ).toEqual(["pub_year:2020"]);
    expect(lastSearch(flow).ex_q).toEqual(["pub_year:2019", "pub_year:2020"]);
  });

  it("reads a range of years back as before", async () => {
    const flow = await fromUrl("/search?q=engine&ex_q=pub_year:%5B2010%20TO%202019%5D");
    expect(flow.mod._state.year).toEqual({ from: 2010, to: 2019 });
    expect(flow.mod._state.facets.pub_year).toBeUndefined();
  });
});

describe("scholarly: sort", () => {
  async function searched(cfg = CFG) {
    const flow = await loadFlow(cfg);
    installDispatch(flow.get, { search: makeSearchEnv([FULL, STOCK]) });
    mountBody(SEARCH_FIXTURE);
    flow.mod._state.q = "engine";
    await flow.mod.runSearch();
    await settle();
    return flow;
  }
  const options = (sel) => [...sel.options].map((o) => o.value + "=" + o.textContent);

  it("offers relevance, newest first and oldest first by publication year when the server lists pub_year", async () => {
    const flow = await searched();
    const sel = $("sc-sort");
    expect(text(document.querySelector("label[for=sc-sort]"))).toBe("Sort by");
    expect(options(sel).slice(0, 3)).toEqual(["=Relevance", "pub_year.desc=Newest first", "pub_year.asc=Oldest first"]);
    flow.mod.renderSearchOptions();
    expect(options($("sortSearchOption"))).toEqual(options(sel));
  });

  it("sorts by the last change of the document when pub_year is not declared", async () => {
    await searched({ ...CFG, facet_fields: ["label"] });
    expect(options($("sc-sort")).slice(0, 3)).toEqual(["=Relevance", "last_modified.desc=Newest first", "last_modified.asc=Oldest first"]);
    expect(options($("sc-sort")).filter((o) => o.startsWith("last_modified.desc")).length).toBe(1);
  });

  it("searches again on a change, with the query and the filters, from the first page", async () => {
    setLocation("/search?q=engine&start=20&offset=20&ex_q=label:lblA&num=20");
    const flow = await loadFlow();
    installDispatch(flow.get, { search: makeSearchEnv([FULL, STOCK]) });
    mountBody(SEARCH_FIXTURE);
    flow.mod.runFromUrl();
    await settle();
    $("sc-sort").value = "pub_year.desc";
    $("sc-sort").dispatchEvent(new Event("change", { bubbles: true }));
    const url = flow.navigate.mock.calls.at(-1)[0];
    const params = new URLSearchParams(url.split("?")[1]);
    expect(url.startsWith("search?")).toBe(true);
    expect(params.get("sort")).toBe("pub_year.desc");
    expect(params.get("q")).toBe("engine");
    expect(params.getAll("ex_q")).toEqual(["label:lblA"]);
    expect(params.get("num")).toBe("20");
    expect(params.has("start")).toBe(false);
    expect(params.has("offset")).toBe(false);
  });

  it("goes back to relevance by dropping the sort, or by score.desc while the server has a default sort of its own", async () => {
    setLocation("/search?q=engine&sort=pub_year.desc");
    let flow = await searched();
    $("sc-sort").value = "";
    $("sc-sort").dispatchEvent(new Event("change", { bubbles: true }));
    expect(new URLSearchParams(flow.navigate.mock.calls.at(-1)[0].split("?")[1]).has("sort")).toBe(false);
    flow = await searched({ ...CFG, default_sort: "last_modified.desc" });
    $("sc-sort").value = "";
    $("sc-sort").dispatchEvent(new Event("change", { bubbles: true }));
    expect(new URLSearchParams(flow.navigate.mock.calls.at(-1)[0].split("?")[1]).get("sort")).toBe("score.desc");
  });

  it("shows relevance as chosen for sort=score.desc", async () => {
    const flow = await loadFlow();
    installDispatch(flow.get, { search: makeSearchEnv([FULL]) });
    mountBody(SEARCH_FIXTURE);
    flow.mod._state.q = "engine";
    flow.mod._state.sort = "score.desc";
    await flow.mod.runSearch();
    await settle();
    expect($("sc-sort").value).toBe("");
  });

  it("sends the sort the select shows", async () => {
    const flow = await loadFlow();
    installDispatch(flow.get, { search: makeSearchEnv([FULL]) });
    mountBody(SEARCH_FIXTURE);
    flow.mod._state.q = "engine";
    flow.mod._state.sort = "pub_year.desc";
    await flow.mod.runSearch();
    await settle();
    expect(flow.get.mock.calls.filter((c) => c[0] === "/search").at(-1)[1].sort).toBe("pub_year.desc");
    expect($("sc-sort").value).toBe("pub_year.desc");
  });
});

describe("scholarly: a search the server rejects with HTTP 400", () => {
  it("replaces the previous records, status, pager and rail with the message", async () => {
    const flow = await loadFlow();
    installDispatch(flow.get, { search: makeSearchEnv(SAMPLE_DOCS, { facet_field: [{ name: "author", result: [{ value: "A", count: 1 }] }] }) });
    mountBody(SEARCH_FIXTURE);
    flow.mod._state.q = "coffee";
    await flow.mod.runSearch();
    await settle();
    expect($("results").children.length).toBe(2);
    expect($("facet-body").children.length).toBeGreaterThan(0);
    flow.get.mockRejectedValueOnce(Object.assign(new Error("The query is too long."), { code: "invalid_request", httpStatus: 400 }));
    flow.mod._state.q = "x".repeat(1001);
    await flow.mod.runSearch();
    await settle();
    expect($("search-error").textContent).toBe("The query is too long.");
    expect($("results").children.length).toBe(0);
    expect($("results-status").textContent).toBe("");
    expect($("facet-body").children.length).toBe(0);
    expect($("facet-body-mobile").children.length).toBe(0);
    expect($("pagination").children.length).toBe(0);
  });
});
