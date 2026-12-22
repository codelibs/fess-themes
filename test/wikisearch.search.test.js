// SPDX-License-Identifier: Apache-2.0
// wikisearch: what search.js draws for a wiki and what its controls do.
//   - the page card: the spaces of the page as chips, the trail read from its URL, the freshness
//     meter with "Updated ...", the flag of a stale page, who edited it, the file kind;
//   - the navigation: the spaces (labels) with counts, the Updated filters with the counts the same
//     request brings, and the controls that act through the address (navigate);
//   - the sort buttons;
//   - the shelves of the home view;
//   - what is left out when the server sends no label, no date, no editor.
// Rendered through runSearch() like search-flows.test.js; the router is a double, so a click is
// observed as the address it asks to navigate to.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { loadSearchFlow } from "./helpers/loadSearch.js";
import { resetDom, mountBody, setLocation } from "./helpers/dom.js";
import { SEARCH_FIXTURE, FULL_CFG, makeSearchEnv, installDispatch, settle } from "./helpers/searchFlow.js";
import { loadEnglishFlow } from "./helpers/resultsContract.js";
import { UPDATED_RANGES } from "../themes/wikisearch/assets/wikisearch.js";

const THEME = "wikisearch";
const DAY = 24 * 3600 * 1000;
const ago = (days) => new Date(Date.now() - days * DAY).toISOString();

const CFG = {
  ...FULL_CFG,
  features: { popular_word: true, display_label_type: true },
  label_options: [{ value: "eng", name: "Engineering" }, { value: "hr", name: "People" }, { value: "it", name: "IT" }],
  facet_views: [
    { group_name: "labels.facet_timestamp_title", queries: [{ value: "timestamp:[now/d-1d TO *]", label_key: "labels.facet_timestamp_1day" }] },
    { group_name: "labels.facet_filetype_title", queries: [{ value: "filetype:html", label_key: "labels.facet_filetype_html" }] },
  ],
};

const DOCS = [
  {
    doc_id: "d1", title: "Rollback runbook", content_title: "Rollback runbook",
    url: "https://wiki.example/eng/platform/deploy/rollback-runbook.html", url_link: "https://wiki.example/eng/platform/deploy/rollback-runbook.html",
    site_path: "wiki.example/eng/platform/deploy/rollback-runbook.html", filetype: "html",
    last_modified: ago(2), timestamp: ago(0), content_description: "roll back first", label: ["eng"], last_modifier: "Alice",
  },
  {
    doc_id: "d2", title: "Old restore guide", content_title: "Old restore guide",
    url: "https://wiki.example/it/databases/restore.pdf", url_link: "https://wiki.example/it/databases/restore.pdf",
    site_path: "wiki.example/it/databases/restore.pdf", filetype: "pdf",
    last_modified: ago(500), timestamp: ago(0), content_description: "restore", label: ["it", "eng"],
  },
];

const ENV = (extra = {}) => makeSearchEnv(DOCS, {
  record_count: 7,
  facet_field: [{ name: "label", result: [{ value: "eng", count: 4 }, { value: "hr", count: 0 }, { value: "it", count: 3 }] }],
  facet_query: [
    { value: UPDATED_RANGES[0].clause, count: 2 },
    { value: UPDATED_RANGES[1].clause, count: 5 },
    { value: UPDATED_RANGES[2].clause, count: 0 },
    { value: "filetype:html", count: 6 },
    { value: "timestamp:[now/d-1d TO *]", count: 7 },
  ],
  ...extra,
});

beforeEach(() => {
  resetDom();
  sessionStorage.clear();
  window.scrollTo = () => {};
  setLocation("/search?q=foo");
});
afterEach(() => { setLocation("/"); vi.unstubAllGlobals(); });

async function boot({ search = ENV(), cfg = CFG, url } = {}) {
  const flow = await loadSearchFlow(THEME, cfg);
  installDispatch(flow.get, { search });
  mountBody(SEARCH_FIXTURE);
  if (url) setLocation(url);
  flow.mod._state.q = "foo";
  await flow.mod.runSearch();
  await settle();
  return flow;
}

const cards = () => [...document.querySelectorAll("#results > li")];
const names = (root) => [...root.querySelectorAll("li.list-group-item a")].map((a) => a.querySelector(".wk-nav-name").textContent);
const navBlock = (titleKey) => [...document.querySelectorAll("#facet-body .wk-nav-block")].find((b) => b.querySelector(".wk-nav-title").textContent === titleKey);
const navTo = (flow) => flow.navigate.mock.calls.map((c) => c[0]);

describe("the page card", () => {
  it("shows the spaces as chips, the trail of the URL and the title, in that order", async () => {
    await boot();
    const [first] = cards();
    expect(first.classList.contains("wk-card")).toBe(true);
    const lead = first.querySelector(".wk-lead");
    expect(lead).not.toBeNull();
    expect([...lead.querySelectorAll(".wk-chip")].map((c) => c.textContent.trim())).toEqual(["Engineering"]);
    expect([...lead.querySelectorAll(".wk-trail li")].map((l) => l.textContent)).toEqual(["eng", "platform", "deploy"]);
    expect(first.querySelector(".wk-trail").getAttribute("title")).toBe("eng › platform › deploy");
    // the lead is above the title
    expect(lead.compareDocumentPosition(first.querySelector("h3.title")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("gives every space of a page a chip, with a colour pair of its own", async () => {
    await boot();
    const chips = [...cards()[1].querySelectorAll(".wk-chip")];
    expect(chips.map((c) => c.textContent.trim())).toEqual(["IT", "Engineering"]);
    expect(chips.every((c) => /wk-tone-[0-5]\b/.test(c.className))).toBe(true);
  });

  it("marks the card with the band of its age and draws the meter and 'Updated ...'", async () => {
    await boot();
    const [fresh, stale] = cards();
    expect(fresh.classList.contains("wk-fresh-fresh")).toBe(true);
    expect(fresh.querySelector(".wk-meter").dataset.level).toBe("4");
    expect(fresh.querySelectorAll(".wk-meter i").length).toBe(4);
    const time = fresh.querySelector(".wk-meta time");
    expect(time.textContent).toBe("wiki.updated"); // no bundle in this test: the key stands for the text
    expect(time.getAttribute("datetime")).toBe(new Date(Date.parse(DOCS[0].last_modified)).toISOString());
    expect(fresh.querySelector(".wk-flag")).toBeNull();
    expect(stale.classList.contains("wk-fresh-stale")).toBe(true);
    expect(stale.querySelector(".wk-meter").dataset.level).toBe("1");
  });

  it("flags a page nobody has edited for more than a year, and only that", async () => {
    await boot();
    const [fresh, stale] = cards();
    expect(stale.querySelector(".wk-flag").textContent).toBe("wiki.stale");
    expect(fresh.querySelector(".wk-flag")).toBeNull();
  });

  it("dates the page by last_modified, not by the crawl time (timestamp)", async () => {
    await boot({ search: ENV({ data: [{ ...DOCS[1], timestamp: ago(0), last_modified: undefined, created: undefined }] }) });
    const [card] = cards();
    expect(card.classList.contains("wk-fresh-unknown")).toBe(true);
    expect(card.querySelector(".wk-meter")).toBeNull();
    expect(card.querySelector(".wk-meta time")).toBeNull();
  });

  it("names who edited it, and the kind of file when it is not a web page", async () => {
    await boot();
    const [fresh, stale] = cards();
    expect(fresh.querySelector(".wk-by").textContent).toBe("wiki.by");
    expect(fresh.querySelector(".wk-kind")).toBeNull();
    expect(stale.querySelector(".wk-by")).toBeNull();
    expect(stale.querySelector(".wk-kind").textContent.trim()).toBe("wiki.kind_pdf");
  });

  it("leaves out what the server does not send: no label, no editor, no date", async () => {
    const bare = { doc_id: "d9", title: "Bare", url: "https://wiki.example/page.html", content_description: "x" };
    await boot({ search: ENV({ data: [bare] }) });
    const [card] = cards();
    expect(card.querySelector(".wk-chips")).toBeNull();
    expect(card.querySelector(".wk-trail")).toBeNull(); // a page at the root has no folders
    expect(card.querySelector(".wk-lead")).toBeNull();
    expect(card.querySelector(".wk-meta")).toBeNull();
    expect(card.querySelector("h3.title a").textContent).toBe("Bare");
  });

  it("shows the trail alone when the hit carries no label (the default Fess setting)", async () => {
    const { label, ...noLabel } = DOCS[0]; // eslint-disable-line no-unused-vars
    await boot({ search: ENV({ data: [noLabel] }) });
    const [card] = cards();
    expect(card.querySelector(".wk-chips")).toBeNull();
    expect(card.querySelectorAll(".wk-trail li").length).toBe(3);
  });

  it("starts the trail with the host only when the hits come from more than one host", async () => {
    await boot({ search: ENV({ data: [DOCS[0], { ...DOCS[1], url: "https://other.example/it/x/page.html", url_link: "https://other.example/it/x/page.html" }] }) });
    const trails = cards().map((c) => [...c.querySelectorAll(".wk-trail li")].map((l) => l.textContent));
    expect(trails[0][0]).toBe("wiki.example");
    expect(trails[1][0]).toBe("other.example");
    await boot();
    expect([...cards()[0].querySelectorAll(".wk-trail li")][0].textContent).toBe("eng");
  });

  it("filters to a space when its chip is pressed", async () => {
    const flow = await boot();
    setLocation("/search?q=foo&start=10");
    cards()[0].querySelector(".wk-chip").click();
    expect(navTo(flow)).toEqual(["search?q=foo&fields.label=eng"]);
  });

  it("keeps the card contract the shared suites rely on: title link, snippet, URL line, copy button, More..", async () => {
    await boot({ cfg: { ...CFG, features: { ...CFG.features, clipboard_copy_icon: true } } });
    const [card] = cards();
    expect(card.querySelector("h3.title").getAttribute("dir")).toBe("auto");
    expect(card.querySelector("h3.title a.link").getAttribute("href")).toMatch(/^go\//);
    expect(card.querySelector(".description").getAttribute("dir")).toBe("auto");
    expect(card.querySelector(".site cite").closest("[dir]")).toBeNull();
    expect(card.querySelector("button.url-copy-btn")).not.toBeNull();
    expect(card.querySelector(".more a")).not.toBeNull();
    expect(card.querySelector(".info")).not.toBeNull();
  });
});

describe("the space navigation", () => {
  it("lists All spaces and the spaces of the site with counts, and leaves out a space with no hit", async () => {
    await boot();
    const block = navBlock("wiki.spaces");
    expect(names(block)).toEqual(["wiki.all_spaces", "Engineering", "IT"]);
    expect([...block.querySelectorAll(".badge")].map((b) => b.textContent)).toEqual(["7", "4", "3"]);
    expect(block.querySelector("li.active a").getAttribute("aria-current")).toBe("true");
    expect(block.querySelector("li.active .wk-nav-name").textContent).toBe("wiki.all_spaces");
  });

  it("makes each entry a real link the router follows, so it opens in a new tab and survives a reload", async () => {
    await boot();
    const links = [...navBlock("wiki.spaces").querySelectorAll("a")];
    expect(links.map((a) => a.getAttribute("href"))).toEqual(["search?q=foo", "search?q=foo&fields.label=eng", "search?q=foo&fields.label=it"]);
    expect(links.every((a) => a.hasAttribute("data-spa"))).toBe(true);
  });

  it("marks the chosen space, keeps every other space in reach and leaves the choice by the same entry", async () => {
    await boot({
      url: "/search?q=foo&fields.label=eng",
      search: ENV({ record_count: 4, facet_field: [{ name: "label", result: [{ value: "eng", count: 4 }] }] }),
    });
    // runSearch reads the state, runFromUrl fills it from the address: do what the route does
    const flow = await (async () => {
      const f = await loadSearchFlow(THEME, CFG);
      installDispatch(f.get, { search: ENV({ record_count: 4, facet_field: [{ name: "label", result: [{ value: "eng", count: 4 }] }] }) });
      mountBody(SEARCH_FIXTURE);
      setLocation("/search?q=foo&fields.label=eng");
      f.mod._state.q = "foo";
      f.mod._state.fields = { label: ["eng"] };
      await f.mod.runSearch();
      await settle();
      return f;
    })();
    const block = navBlock("wiki.spaces");
    expect(names(block)).toEqual(["wiki.all_spaces", "Engineering", "People", "IT"]);
    const counts = [...block.querySelectorAll("li.list-group-item")].map((li) => li.querySelector(".badge")?.textContent ?? null);
    expect(counts).toEqual([null, "4", null, null]); // only the chosen space has a count: the others are not known
    expect(block.querySelector("li.active .wk-nav-name").textContent).toBe("Engineering");
    const hrefs = [...block.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(hrefs[0]).toBe("search?q=foo"); // All spaces: the label is gone
    expect(hrefs[1]).toBe("search?q=foo"); // the chosen space again leaves it
    expect(hrefs[2]).toBe("search?q=foo&fields.label=hr"); // another space replaces it
    expect(flow.navigate).not.toHaveBeenCalled();
  });

  it("clears the label with an empty value when the user has default labels, or they would apply again", async () => {
    setLocation("/search?q=foo&fields.label=eng");
    const f = await loadSearchFlow(THEME, { ...CFG, default_label_values: ["it"] });
    installDispatch(f.get, { search: ENV() });
    mountBody(SEARCH_FIXTURE);
    f.mod._state.q = "foo";
    f.mod._state.fields = { label: ["eng"] };
    await f.mod.runSearch();
    await settle();
    const all = navBlock("wiki.spaces").querySelector("a");
    expect(all.getAttribute("href")).toBe("search?q=foo&fields.label=");
  });

  it("is built from label_options alone, without counts, when the response carries no label facet", async () => {
    await boot({ search: ENV({ facet_field: [] }) });
    const block = navBlock("wiki.spaces");
    expect(names(block)).toEqual(["wiki.all_spaces", "Engineering", "People", "IT"]);
    expect([...block.querySelectorAll(".badge")].map((b) => b.textContent)).toEqual(["7"]);
  });

  it("has no spaces block when the site has no label", async () => {
    await boot({ cfg: { ...CFG, label_options: [] } });
    expect(navBlock("wiki.spaces")).toBeUndefined();
    expect(navBlock("wiki.updated_title")).toBeDefined();
  });

  it("mirrors the navigation into the mobile panel", async () => {
    await boot();
    const mobile = document.getElementById("facet-body-mobile");
    expect(mobile.querySelectorAll(".wk-nav-block").length).toBe(2);
    expect(names(mobile.querySelector(".wk-nav-block"))).toEqual(["wiki.all_spaces", "Engineering", "IT"]);
    expect(mobile.querySelector("a").getAttribute("href")).toBe("search?q=foo");
  });
});

describe("a space that came as ex_q=label:<value> (a JSP link, the facet of another theme)", () => {
  async function fromUrl(url) {
    setLocation(url);
    const f = await loadSearchFlow(THEME, CFG);
    installDispatch(f.get, { search: ENV({ record_count: 4, facet_field: [{ name: "label", result: [{ value: "eng", count: 4 }] }] }) });
    mountBody(SEARCH_FIXTURE);
    f.mod.runFromUrl();
    await settle();
    return f;
  }

  it("marks the space chosen and leaves All spaces unmarked, as for fields.label", async () => {
    await fromUrl("/search?q=foo&ex_q=label%3Aeng");
    const block = navBlock("wiki.spaces");
    expect(block.querySelector("li.active .wk-nav-name").textContent).toBe("Engineering");
    expect([...block.querySelectorAll("li.active")].length).toBe(1);
    const counts = [...block.querySelectorAll("li.list-group-item")].map((li) => li.querySelector(".badge")?.textContent ?? null);
    expect(counts).toEqual([null, "4", null, null]); // All spaces carries no count while a space is chosen
    expect(names(block)).toEqual(["wiki.all_spaces", "Engineering", "People", "IT"]);
  });

  it("drops the label clause when the choice changes, or it would be ANDed with the new space", async () => {
    await fromUrl("/search?q=foo&ex_q=label%3Aeng&ex_q=title%3Afoo");
    const hrefs = [...navBlock("wiki.spaces").querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(hrefs[0]).toBe("search?q=foo&ex_q=title%3Afoo"); // All spaces
    expect(hrefs[1]).toBe("search?q=foo&ex_q=title%3Afoo"); // the chosen one again
    expect(hrefs[2]).toBe("search?q=foo&ex_q=title%3Afoo&fields.label=hr"); // another space
  });

  it("shows the space in the active chips and in the reset, which clear it", async () => {
    const f = await fromUrl("/search?q=foo&ex_q=label%3Aeng");
    expect(document.querySelector("#active-chips .active-chip").textContent).toContain("wiki.space_chip");
    document.querySelector("#facet-body .facet-reset").click();
    expect(f.navigate).toHaveBeenCalledWith("search?q=foo");
  });
});

describe("the Updated filters", () => {
  it("ask for their counts with the search, ahead of the configured facet queries", async () => {
    const flow = await boot();
    const call = flow.get.mock.calls.find((c) => c[0] === "/search");
    expect(call[1]["facet.query"]).toEqual([...UPDATED_RANGES.map((r) => r.clause), "timestamp:[now/d-1d TO *]", "filetype:html"]);
  });

  it("list any time and the ranges that hold a page, with the counts of this search", async () => {
    await boot();
    const block = navBlock("wiki.updated_title");
    expect(names(block)).toEqual(["wiki.updated_any", "wiki.updated_week", "wiki.updated_month"]); // the year has none: left out
    expect([...block.querySelectorAll(".badge")].map((b) => b.textContent)).toEqual(["7", "2", "5"]);
    expect(block.querySelector("li.active .wk-nav-name").textContent).toBe("wiki.updated_any");
  });

  it("put the clause of a range in ex_q, replace one range by another and leave by 'any time'", async () => {
    setLocation("/search?q=foo&ex_q=" + encodeURIComponent(UPDATED_RANGES[1].clause) + "&ex_q=label%3Aeng");
    const f = await loadSearchFlow(THEME, CFG);
    installDispatch(f.get, { search: ENV() });
    mountBody(SEARCH_FIXTURE);
    f.mod._state.q = "foo";
    f.mod._state.exQ = [UPDATED_RANGES[1].clause, "label:eng"];
    await f.mod.runSearch();
    await settle();
    const block = navBlock("wiki.updated_title");
    expect(block.querySelector("li.active .wk-nav-name").textContent).toBe("wiki.updated_month");
    const q = (href) => new URLSearchParams(href.split("?")[1]).getAll("ex_q");
    const hrefs = [...block.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(q(hrefs[0])).toEqual(["label:eng"]); // any time: the range is gone, the other clause stays
    expect(q(hrefs[1])).toEqual(["label:eng", UPDATED_RANGES[0].clause]); // the week replaces the month
    expect(q(hrefs[2])).toEqual(["label:eng"]); // the active one again leaves it
  });

  it("leave out the group of the crawl time that the server configures (the same question, asked of the wrong date)", async () => {
    await boot();
    const body = document.getElementById("facet-body").textContent;
    expect(body).not.toContain("labels.facet_timestamp_title");
    expect(body).toContain("labels.facet_filetype_title");
  });

  it("show a chip for the active range and offer to remove it by the address", async () => {
    setLocation("/search?q=foo&ex_q=" + encodeURIComponent(UPDATED_RANGES[0].clause));
    const f = await loadSearchFlow(THEME, CFG);
    installDispatch(f.get, { search: ENV() });
    mountBody(SEARCH_FIXTURE);
    f.mod._state.q = "foo";
    f.mod._state.exQ = [UPDATED_RANGES[0].clause];
    await f.mod.runSearch();
    await settle();
    const chip = document.querySelector("#active-chips .active-chip");
    expect(chip.textContent).toContain("wiki.updated_chip");
    chip.querySelector("button").click();
    expect(f.navigate).toHaveBeenCalledWith("search?q=foo");
  });

  it("reset clears the space and the range together, and keeps what the filters do not own", async () => {
    setLocation("/search?q=foo&fields.label=eng&ex_q=" + encodeURIComponent(UPDATED_RANGES[0].clause) + "&ex_q=title%3Afoo");
    const f = await loadSearchFlow(THEME, CFG);
    installDispatch(f.get, { search: ENV() });
    mountBody(SEARCH_FIXTURE);
    f.mod._state.q = "foo";
    f.mod._state.fields = { label: ["eng"] };
    f.mod._state.exQ = [UPDATED_RANGES[0].clause, "title:foo"];
    await f.mod.runSearch();
    await settle();
    document.querySelector("#facet-body .facet-reset").click();
    expect(f.navigate).toHaveBeenCalledTimes(1);
    expect(f.navigate.mock.calls[0][0]).toBe("search?q=foo&ex_q=title%3Afoo");
  });
});

describe("the sort buttons", () => {
  const seg = () => [...document.querySelectorAll("#options-bar .wk-seg-btn")];

  it("offer best match and recently updated, best match pressed by default", async () => {
    await boot();
    expect(seg().map((b) => [b.textContent, b.getAttribute("aria-pressed")])).toEqual([["wiki.sort_relevance", "true"], ["wiki.sort_recent", "false"]]);
    expect(document.querySelector("#options-bar .wk-seg").getAttribute("role")).toBe("group");
  });

  it("press recently updated through the address, and go back by best match", async () => {
    const flow = await boot();
    seg()[1].click();
    expect(navTo(flow)).toEqual(["search?q=foo&sort=last_modified.desc"]);

    flow.navigate.mockClear();
    flow.mod._state.sort = "last_modified.desc";
    setLocation("/search?q=foo&sort=last_modified.desc&start=10");
    await flow.mod.runSearch();
    await settle();
    expect(seg().map((b) => b.getAttribute("aria-pressed"))).toEqual(["false", "true"]);
    seg()[0].click();
    expect(navTo(flow)).toEqual(["search?q=foo"]); // paging starts over
  });

  it("name the sort explicitly when the user has a default sort, or the default would apply again", async () => {
    const flow = await boot({ cfg: { ...CFG, default_sort: "last_modified.desc" } });
    flow.mod._state.sort = "last_modified.desc";
    setLocation("/search?q=foo");
    await flow.mod.runSearch();
    await settle();
    seg()[0].click();
    expect(navTo(flow)).toEqual(["search?q=foo&sort=score.desc"]);
  });

  it("show a sort the drawer chose that the two buttons do not name, pressed", async () => {
    const flow = await boot({ cfg: { ...CFG, sort_options: [...CFG.sort_options, { value: "filename.asc", label_key: "labels.search_result_sort_filename_asc" }] } });
    flow.mod._state.sort = "filename.asc";
    await flow.mod.runSearch();
    await settle();
    expect(seg().map((b) => [b.textContent, b.getAttribute("aria-pressed")])).toEqual([
      ["wiki.sort_relevance", "false"], ["wiki.sort_recent", "false"], ["labels.search_result_sort_filename_asc", "true"]]);
  });

  it("do not offer recently updated when the server does not offer that sort", async () => {
    await boot({ cfg: { ...CFG, sort_options: [{ value: "", label_key: "labels.search_result_sort_score_desc" }] } });
    expect(seg().map((b) => b.textContent)).toEqual(["wiki.sort_relevance"]);
  });
});

describe("the active chips name a space by its name", () => {
  it("shows the name of the space and leaves the space through the address", async () => {
    setLocation("/search?q=foo&fields.label=eng&fields.label=it");
    const f = await loadSearchFlow(THEME, CFG);
    installDispatch(f.get, { search: ENV() });
    mountBody(SEARCH_FIXTURE);
    f.mod._state.q = "foo";
    f.mod._state.fields = { label: ["eng", "it"] };
    await f.mod.runSearch();
    await settle();
    const chips = [...document.querySelectorAll("#active-chips .active-chip")];
    expect(chips.length).toBe(2);
    chips[0].querySelector("button").click();
    expect(f.navigate).toHaveBeenCalledWith("search?q=foo&fields.label=it");
  });
});

describe("the shelves of the home view", () => {
  const HOME = `
    <section id="home-spaces-section" class="d-none"><ul id="home-spaces"></ul></section>
    <section id="home-recent-section" class="d-none"><ol id="home-recent"></ol><a id="home-recent-more" href="search"></a></section>`;

  async function home(env, cfg = CFG) {
    const flow = await loadSearchFlow(THEME, cfg);
    installDispatch(flow.get, { search: env });
    mountBody(HOME);
    await flow.mod.renderHomeShelves();
    return flow;
  }

  it("asks for the pages edited last and the label facet of the whole index in one request", async () => {
    const flow = await home(ENV());
    const call = flow.get.mock.calls.find((c) => c[0] === "/search");
    expect(call[1]).toEqual({ q: "", num: 6, sort: "last_modified.desc", "facet.field": ["label"] });
  });

  it("draws a tile per space with its count, in the administrator's order, linking to that space", async () => {
    await home(ENV());
    const tiles = [...document.querySelectorAll("#home-spaces a.wk-tile")];
    expect(tiles.map((a) => [a.querySelector(".wk-tile-name").textContent, a.querySelector(".wk-tile-count")?.textContent])).toEqual([
      ["Engineering", "4"], ["IT", "3"]]);
    expect(tiles.map((a) => a.getAttribute("href"))).toEqual(["search?fields.label=eng", "search?fields.label=it"]);
    expect(tiles.every((a) => a.hasAttribute("data-spa"))).toBe(true);
    expect(document.getElementById("home-spaces-section").classList.contains("d-none")).toBe(false);
  });

  it("draws the recently updated pages with their trail and age, as links the server logs", async () => {
    await home(ENV());
    const rows = [...document.querySelectorAll("#home-recent > li")];
    expect(rows.length).toBe(2);
    expect(rows[0].classList.contains("wk-fresh-fresh")).toBe(true);
    expect(rows[0].querySelector("a.wk-recent-title").textContent).toBe("Rollback runbook");
    expect(rows[0].querySelector("a.wk-recent-title").getAttribute("href")).toMatch(/^go\/\?rt=\d+&docId=d1&queryId=qid-1&order=0$/);
    expect(rows[0].querySelector(".wk-recent-trail").textContent).toBe("eng › platform › deploy");
    expect(rows[0].querySelector("time").getAttribute("datetime")).toBe(new Date(Date.parse(DOCS[0].last_modified)).toISOString());
    expect(rows[1].classList.contains("wk-fresh-stale")).toBe(true);
    expect(document.getElementById("home-recent-section").classList.contains("d-none")).toBe(false);
  });

  it("points 'see all recent updates' at the pages of the last year, newest first", async () => {
    await home(ENV());
    const href = document.getElementById("home-recent-more").getAttribute("href");
    const params = new URLSearchParams(href.split("?")[1]);
    expect(params.get("sort")).toBe("last_modified.desc");
    expect(params.getAll("ex_q")).toEqual([UPDATED_RANGES[2].clause]);
  });

  it("lists the spaces without counts when the response has no label facet", async () => {
    await home(ENV({ facet_field: [] }));
    const tiles = [...document.querySelectorAll("#home-spaces a.wk-tile")];
    expect(tiles.map((a) => a.querySelector(".wk-tile-name").textContent)).toEqual(["Engineering", "People", "IT"]);
    expect(document.querySelector("#home-spaces .wk-tile-count")).toBeNull();
  });

  it("leaves both shelves hidden when the server has nothing: no label, no page", async () => {
    await home(ENV({ data: [], facet_field: [] }), { ...CFG, label_options: [] });
    expect(document.getElementById("home-spaces-section").classList.contains("d-none")).toBe(true);
    expect(document.getElementById("home-recent-section").classList.contains("d-none")).toBe(true);
  });

  it("makes no request when index.html has no shelves, so the search log gets no empty search", async () => {
    const flow = await loadSearchFlow(THEME, CFG);
    installDispatch(flow.get, { search: ENV() });
    mountBody("<p>no shelves</p>");
    await flow.mod.renderHomeShelves();
    expect(flow.get).not.toHaveBeenCalled();
  });

  it("leaves the recent shelf hidden, and keeps the spaces, when the request fails", async () => {
    const flow = await loadSearchFlow(THEME, CFG);
    flow.get.mockRejectedValue(new Error("down"));
    mountBody(HOME);
    await flow.mod.renderHomeShelves();
    expect(document.getElementById("home-recent-section").classList.contains("d-none")).toBe(true);
    expect([...document.querySelectorAll("#home-spaces a.wk-tile")].length).toBe(3); // from label_options, no counts
  });
});

describe("the words of the card, in English (the real bundle)", () => {
  async function bootEnglish(search = ENV()) {
    const flow = await loadEnglishFlow(THEME, CFG);
    installDispatch(flow.get, { search });
    mountBody(SEARCH_FIXTURE);
    flow.mod._state.q = "foo";
    await flow.mod.runSearch();
    await settle();
    return flow;
  }

  it("says how long ago, who edited it, and warns about a stale page", async () => {
    await bootEnglish();
    const [fresh, stale] = cards();
    expect(fresh.querySelector(".wk-meta time").textContent).toBe("Updated 2 days ago");
    expect(fresh.querySelector(".wk-by").textContent).toBe("by Alice");
    expect(stale.querySelector(".wk-meta time").textContent).toBe("Updated last year");
    expect(stale.querySelector(".wk-flag").textContent).toBe("May be outdated");
    expect(stale.querySelector(".wk-kind").textContent.trim()).toBe("PDF");
  });

  it("names the action of a chip so that its accessible name holds the text it shows", async () => {
    await bootEnglish();
    const chip = cards()[0].querySelector(".wk-chip");
    expect(chip.getAttribute("aria-label")).toBe("Show only Engineering");
    expect(chip.getAttribute("aria-label")).toContain(chip.textContent.trim());
    expect(cards()[0].querySelector(".wk-chips").getAttribute("aria-label")).toBe("Spaces of this page");
    expect(cards()[0].querySelector(".wk-trail").getAttribute("aria-label")).toBe("Location of the page");
  });

  it("titles the navigation blocks and the sort buttons", async () => {
    await bootEnglish();
    expect([...document.querySelectorAll("#facet-body .wk-nav-title")].map((h) => h.textContent)).toEqual(["Spaces", "Updated"]);
    expect([...document.querySelectorAll("#options-bar .wk-seg-btn")].map((b) => b.textContent)).toEqual(["Best match", "Recently updated"]);
  });
});
