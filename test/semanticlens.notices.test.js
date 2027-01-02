// SPDX-License-Identifier: Apache-2.0
// SemanticLens: what the page says about the meaning search.
//
//   1. Fess leaves the vector search out of a query with any sort value, "score.desc" included. The
//      theme sends relevance order as no sort, says so above the results of any other order (also
//      with no hit) and offers the way back. It does not say so where hits report no searcher, nor
//      for a request that word matches alone answer in any order.
//   2. A partial answer with no hit is shown as "results cannot be shown", with a retry.
//   3. One line in the status says that results found by meaning are among those shown.
//   4. The home page shows the header logo, and its search box a prompt without an example.

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { loadSearchFlow } from "./helpers/loadSearch.js";
import { bootApp, settle as settleShell } from "./helpers/loadShell.js";
import { resetDom, mountBody, setLocation } from "./helpers/dom.js";
import {
  SEARCH_FIXTURE, FULL_CFG, SAMPLE_DOCS, makeSearchEnv, installDispatch, settle,
} from "./helpers/searchFlow.js";

const THEME = "semanticlens";

const docs = (searcher) => SAMPLE_DOCS.map((d) => (searcher ? { ...d, searcher } : { ...d }));
const MEANING = docs(["default", "semantic_chunk"]);
const WORDS = docs(["default"]);
const UNREPORTED = docs(null);

const $ = (id) => document.getElementById(id);
const shown = (id) => !$(id).classList.contains("d-none");
const searchCalls = (get) => get.mock.calls.filter((c) => c[0] === "/search");

beforeEach(() => {
  resetDom();
  sessionStorage.clear();
  window.scrollTo = () => {};
});
afterEach(() => setLocation("/"));

/** A search.js instance on the fixture DOM whose next searches answer with `env`. */
async function boot() {
  const flow = await loadSearchFlow(THEME, FULL_CFG);
  installDispatch(flow.get);
  mountBody(SEARCH_FIXTURE);
  return flow;
}

/** Run a search for `state` that the server answers with `hits`. */
async function search(flow, state, hits = MEANING, envExtra = {}) {
  installDispatch(flow.get, { search: makeSearchEnv(hits, envExtra) });
  Object.assign(flow.mod._state, { q: "forgot password", sort: "" }, state);
  await flow.mod.runSearch();
  await settle();
}

describe("semanticlens sort and meaning search", () => {
  it.each(["", "score.desc"])("sends no sort and shows no notice for relevance order (%j)", async (sort) => {
    const flow = await boot();
    await search(flow, { sort });
    expect(searchCalls(flow.get)[0][1]).not.toHaveProperty("sort");
    expect(shown("sort-notice")).toBe(false);
  });

  // "score" with no direction is ascending in Fess, so it is not relevance order.
  it.each(["last_modified.desc", "filename.asc", "score", "score.asc", "score.desc,filename.asc"])(
    "sends %s and says that only words are matched", async (sort) => {
      const flow = await boot();
      await search(flow, { sort }, WORDS);
      expect(searchCalls(flow.get)[0][1].sort).toBe(sort);
      expect(shown("sort-notice")).toBe(true);
      expect($("sort-notice").textContent).toContain("results.sort_notice");
    });

  it("says so when the sorted search found nothing", async () => {
    const flow = await boot();
    await search(flow, { sort: "last_modified.desc" }, []);
    expect(shown("sort-notice")).toBe(true);
    expect(shown("empty-state")).toBe(true);
  });

  it("returns to relevance order from the first page, keeping the query and filters", async () => {
    const flow = await boot();
    setLocation("/search?q=password&fields.label=it&sort=last_modified.desc&start=10&offset=2");
    await search(flow, { q: "password", sort: "last_modified.desc", start: 10, offset: 2 }, WORDS);
    $("sort-notice").querySelector("button").click();
    expect(flow.navigate).toHaveBeenCalledTimes(1);
    const url = new URL(flow.navigate.mock.calls[0][0], "http://localhost/");
    expect(url.pathname).toBe("/search");
    expect(Object.fromEntries(url.searchParams)).toEqual({ q: "password", "fields.label": "it", sort: "score.desc" });
  });

  it("is still shown after relevance searches were answered by word matches only", async () => {
    const flow = await boot();
    await search(flow, { q: "printer" }, WORDS);
    await search(flow, { sort: "last_modified.desc" }, WORDS);
    expect(shown("sort-notice")).toBe(true);
  });

  it("is still shown after a change of user whose searches matched words only", async () => {
    const flow = await boot();
    await search(flow, {}, WORDS);
    flow.mod.dropUserData();
    await search(flow, { sort: "last_modified.desc" }, WORDS);
    expect(shown("sort-notice")).toBe(true);
  });

  it("is not shown where hits do not report a searcher, not even over a search with no hit", async () => {
    const flow = await boot();
    await search(flow, { sort: "last_modified.desc" }, UNREPORTED);
    expect(shown("sort-notice")).toBe(false);
    await search(flow, { sort: "last_modified.desc" }, []);
    expect(shown("sort-notice")).toBe(false);
  });

  it("is shown again once hits report a searcher", async () => {
    const flow = await boot();
    await search(flow, {}, UNREPORTED);
    await search(flow, { sort: "last_modified.desc" }, WORDS);
    expect(shown("sort-notice")).toBe(true);
  });

  // These requests are answered by word matches whatever the order, so sorting changes nothing.
  it.each([
    ["a blank query", { q: "  ", fields: { label: ["it"] } }],
    ["a collapse group", { collapseGroup: "abc" }],
    ["a location filter", { geo: { lat: "35.6", lon: "139.6", distance: "1km" } }],
    // Fess embeds no word of these advanced-search conditions, and ignores q beside them.
    ["a phrase condition", { q: "", as: { q: ["password"], epq: ["reset password"] } }],
    ["an excluded-word condition", { q: "", as: { oq: ["password"], nq: ["windows"] } }],
    ["a title-only condition", { q: "", as: { q: ["password"], occt: ["allintitle"] } }],
    ["a URL-only condition", { q: "", as: { q: ["password"], occt: ["allinurl"] } }],
    ["a query beside a file type condition", { as: { filetype: ["pdf"] } }],
  ])("is not shown for %s", async (_name, state) => {
    const flow = await boot();
    await search(flow, { sort: "last_modified.desc", ...state }, WORDS);
    expect(shown("sort-notice")).toBe(false);
  });

  // Only a complete location filter is sent, and Fess builds an advanced search from as.*, not q.
  it.each([
    ["an incomplete location filter", { geo: { lat: "", lon: "", distance: "1km" } }],
    ["words given as advanced-search conditions", { q: "", as: { q: ["password"] } }],
    ["any-of words given as a condition", { q: "", as: { oq: ["password account"] } }],
    ["words narrowed by a file type condition", { q: "", as: { oq: ["password"], filetype: ["pdf"] } }],
  ])("is shown with %s", async (_name, state) => {
    const flow = await boot();
    await search(flow, { sort: "last_modified.desc", ...state }, WORDS);
    expect(shown("sort-notice")).toBe(true);
  });
});

describe("semanticlens partial answer with no hit", () => {
  it("says the results cannot be shown, and nothing about sorting or matching", async () => {
    const flow = await boot();
    await search(flow, { sort: "last_modified.desc" }, [], { partial: true });
    expect(shown("unavailable-state")).toBe(true);
    expect($("unavailable-state").textContent).toContain("results.unavailable_title");
    expect(shown("sort-notice")).toBe(false);
    expect(shown("empty-state")).toBe(false);
    expect(shown("results-warning")).toBe(false);
  });

  it("searches again from the retry button and shows what it finds", async () => {
    const flow = await boot();
    await search(flow, {}, [], { partial: true });
    installDispatch(flow.get, { search: makeSearchEnv(MEANING) });
    $("unavailable-state").querySelector("button").click();
    await settle();
    expect(searchCalls(flow.get).length).toBe(2);
    expect($("results").children.length).toBe(MEANING.length);
    expect(shown("unavailable-state")).toBe(false);
  });

  it("keeps the warning and the results when there are hits", async () => {
    const flow = await boot();
    await search(flow, {}, MEANING, { partial: true });
    expect(shown("unavailable-state")).toBe(false);
    expect($("results-warning").textContent).toContain("labels.search_partially_failed");
    expect($("results").children.length).toBe(MEANING.length);
  });
});

describe("semanticlens status summary", () => {
  it("says that results found by meaning are included", async () => {
    const flow = await boot();
    await search(flow, {}, MEANING);
    expect($("results-status").textContent).toContain("results.includes_meaning");
  });

  it.each([["word matches only", WORDS], ["no searcher reported", UNREPORTED]])(
    "says nothing with %s", async (_name, hits) => {
      const flow = await boot();
      await search(flow, {}, hits);
      expect($("results-status").textContent).not.toContain("results.includes_meaning");
    });
});

describe("semanticlens home page", () => {
  it("keeps the header logo, and quotes no query in the search box", async () => {
    setLocation("/");
    const app = await bootApp(THEME, FULL_CFG);
    await settleShell();
    expect($("brand-link").classList.contains("d-none")).toBe(false);
    expect($("contentQuery").dataset.i18nPlaceholder).toBe("home.placeholder");
    app.detach();
  });
});
