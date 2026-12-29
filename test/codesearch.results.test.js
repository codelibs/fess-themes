// SPDX-License-Identifier: Apache-2.0
// codesearch: what runSearch() leaves on the page.
//
//   1. A search that fails (the API's HTTP 400 for a query the page accepts but the API does not,
//      e.g. "foo AND") replaces the previous results with the error, the way a fresh load of the
//      same URL looks. It used to clear the cards only and leave the previous summary, pager,
//      facet entries and qualifier chips on screen under the red banner.
//   2. The summary's "(0.06 seconds)" reads `exec_time`, which the v2 API sends as a decimal
//      STRING ("0.06"), not a number.
//   3. The document title carries the query literally. String.prototype.replace() treats `$&` and
//      `$$` in a replacement string as patterns, so "a$&b" used to come out as "a{0}b - Fess".
//   4. The pager links are the URLs of their pages (not "#"), the current page is marked
//      aria-current="page", every page number has an accessible page name, and a disabled end (no
//      previous / next page) is not a link. A plain click still pages in place; a modified one
//      (new tab, new window) is the browser's.
//
// The theme's real English bundle is loaded (through the real i18n.js init), so the assertions
// see the text a user sees rather than raw i18n keys.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadSearchFlow } from "./helpers/loadSearch.js";
import { modulePath } from "./helpers/themes.js";
import { resetDom, mountBody, setLocation } from "./helpers/dom.js";
import { SEARCH_FIXTURE, FULL_CFG, SAMPLE_DOCS, makeSearchEnv, installDispatch, settle } from "./helpers/searchFlow.js";

const THEME = "codesearch";
const $ = (id) => document.getElementById(id);

const ENGLISH = JSON.parse(readFileSync(
  join(dirname(dirname(modulePath(THEME, "app.js"))), "i18n", "messages.en.json"), "utf8"));

/** The theme's search.js with its real i18n.js primed with the English bundle. */
async function loadEnglishFlow(cfg = FULL_CFG) {
  const flow = await loadSearchFlow(THEME, cfg);
  const i18n = await import(`../themes/${THEME}/assets/i18n.js`);
  vi.stubGlobal("fetch", async () => ({ ok: true, json: async () => ENGLISH }));
  try {
    await i18n.init("en");
  } finally {
    vi.unstubAllGlobals();
  }
  return flow;
}

beforeEach(() => {
  resetDom();
  window.scrollTo = () => {};
});
afterEach(() => {
  vi.unstubAllGlobals();
  setLocation("/");
});

describe("codesearch: a search the server rejects with HTTP 400", () => {
  const MESSAGE = "The query is too long (limit 1000 characters).";

  /** Search successfully, then fail the next search with the API's 400 envelope. */
  async function successThenBadRequest() {
    const flow = await loadEnglishFlow();
    installDispatch(flow.get, {
      search: makeSearchEnv(SAMPLE_DOCS, {
        facet_field: [
          { name: "repository", result: [{ value: "fess", count: 5 }, { value: "fess-crawler", count: 3 }] },
          { name: "filetype", result: [{ value: "java", count: 6 }] },
        ],
      }),
    });
    mountBody(SEARCH_FIXTURE);
    flow.mod._state.q = "coffee";
    await flow.mod.runSearch();
    await settle();
    // The first search really did put everything on the page; otherwise the assertions after the
    // failure would pass on an empty page.
    expect($("results").children.length).toBe(2);
    expect($("result-summary").textContent).not.toBe("");
    expect($("pagination").children.length).toBeGreaterThan(0);
    expect($("facet-rail").querySelectorAll("label.facet-label").length).toBeGreaterThan(0);

    flow.get.mockRejectedValueOnce(Object.assign(new Error(MESSAGE), { code: "invalid_request", httpStatus: 400 }));
    flow.mod._state.q = "x".repeat(1001);
    await flow.mod.runSearch();
    await settle();
    return flow;
  }

  it("shows the server's message in the error banner", async () => {
    await successThenBadRequest();
    expect($("search-error").textContent).toBe(MESSAGE);
    expect($("search-error").hidden).toBe(false);
  });

  it("removes the previous result cards", async () => {
    await successThenBadRequest();
    expect($("results").children.length).toBe(0);
  });

  it("clears the summary", async () => {
    await successThenBadRequest();
    expect($("result-summary").textContent).toBe("");
  });

  it("empties the pager", async () => {
    await successThenBadRequest();
    expect($("pagination").children.length).toBe(0);
  });

  it("empties the facet rail, down to its placeholder", async () => {
    await successThenBadRequest();
    expect($("facet-rail").querySelectorAll("label.facet-label").length).toBe(0);
    expect($("facet-rail").querySelector(".rail-empty").textContent).toBe("No filters available for this search.");
  });

  it("drops the qualifier chips of the previous query", async () => {
    const flow = await loadEnglishFlow();
    installDispatch(flow.get, { search: makeSearchEnv(SAMPLE_DOCS) });
    mountBody(SEARCH_FIXTURE);
    $("query-input").value = "repo:fess lang:java parse";
    flow.mod._state.q = "repository:fess filetype:java parse";
    await flow.mod.runSearch();
    await settle();
    expect($("active-chips").children.length).toBeGreaterThan(0);
    flow.get.mockRejectedValueOnce(Object.assign(new Error(MESSAGE), { code: "invalid_request", httpStatus: 400 }));
    await flow.mod.runSearch();
    await settle();
    expect($("active-chips").children.length).toBe(0);
  });

  it("does not show the no-results state, which is a different outcome", async () => {
    await successThenBadRequest();
    expect($("empty-state").hidden).toBe(true);
  });

  it("recovers: the next good search renders its results again", async () => {
    const flow = await successThenBadRequest();
    flow.mod._state.q = "coffee";
    await flow.mod.runSearch();
    await settle();
    expect($("results").children.length).toBe(2);
    expect($("search-error").hidden).toBe(true);
  });

  it("clears the previous results for a server error too", async () => {
    const flow = await loadEnglishFlow();
    installDispatch(flow.get, { search: makeSearchEnv(SAMPLE_DOCS) });
    mountBody(SEARCH_FIXTURE);
    flow.mod._state.q = "coffee";
    await flow.mod.runSearch();
    await settle();
    flow.get.mockRejectedValueOnce(Object.assign(new Error("boom"), { code: "server_error", httpStatus: 500 }));
    await flow.mod.runSearch();
    await settle();
    expect($("search-error").hidden).toBe(false);
    expect($("results").children.length).toBe(0);
    expect($("pagination").children.length).toBe(0);
  });
});

describe("codesearch: the exec time in the summary", () => {
  // query_time is deliberately far from every exec_time below, so a suffix that came from the
  // wrong field cannot pass.
  async function summaryFor(envExtra) {
    const flow = await loadEnglishFlow();
    installDispatch(flow.get, { search: makeSearchEnv(SAMPLE_DOCS, { query_time: 1000, ...envExtra }) });
    mountBody(SEARCH_FIXTURE);
    flow.mod._state.q = "coffee";
    await flow.mod.runSearch();
    await settle();
    return $("result-summary").textContent;
  }

  it("reads exec_time sent as a decimal string, as the v2 API sends it", async () => {
    expect(await summaryFor({ exec_time: "0.06" })).toContain("(0.06 seconds)");
  });

  it("keeps the two-decimal format for a string with fewer or more digits", async () => {
    expect(await summaryFor({ exec_time: "0.1" })).toContain("(0.10 seconds)");
    expect(await summaryFor({ exec_time: "0.12345" })).toContain("(0.12 seconds)");
  });

  it("still reads exec_time sent as a number", async () => {
    expect(await summaryFor({ exec_time: 0.05 })).toContain("(0.05 seconds)");
  });

  it("falls back to query_time when exec_time is not a number", async () => {
    expect(await summaryFor({ exec_time: "soon" })).toContain("(1.00 seconds)");
    expect(await summaryFor({ exec_time: "" })).toContain("(1.00 seconds)");
  });

  it("shows no time when neither field is usable", async () => {
    expect(await summaryFor({ exec_time: "soon", query_time: undefined })).not.toContain("seconds");
  });
});

describe("codesearch: the document title of a search", () => {
  async function titleFor(q) {
    const flow = await loadEnglishFlow();
    installDispatch(flow.get, { search: makeSearchEnv(SAMPLE_DOCS) });
    mountBody(SEARCH_FIXTURE);
    flow.mod._state.q = q;
    await flow.mod.runSearch();
    await settle();
    return document.title;
  }

  it("is the query followed by the site name", async () => {
    expect(await titleFor("coffee")).toBe("coffee - Fess");
  });

  // Each of these is a special replacement pattern for String.prototype.replace().
  it.each([
    ["$&", "a$&b"],
    ["$$", "x$$y"],
    ["$`", "c$`d"],
    ["$'", "e$'f"],
    ["$1", "g$1h"],
    ["a placeholder", "{0} and {1}"],
  ])("inserts a query containing %s literally", async (_name, q) => {
    expect(await titleFor(q)).toBe(q + " - Fess");
  });
});

describe("codesearch: the pager", () => {
  // Page 2 of 3, ten per page: there is a page before and a page after.
  const env = (extra = {}) => makeSearchEnv(SAMPLE_DOCS, {
    page_number: 2, page_numbers: ["1", "2", "3"], prev_page: true, next_page: true, ...extra,
  });

  async function onPage2(extra) {
    setLocation("/search?q=foo&num=10&start=10");
    const flow = await loadEnglishFlow();
    installDispatch(flow.get, { search: env(extra) });
    mountBody(SEARCH_FIXTURE);
    flow.mod.runFromUrl();
    await settle();
    return flow;
  }

  const links = () => [...$("pagination").querySelectorAll("a.page-link")];
  const numbered = () => links().filter((a) => /^\d+$/.test(a.textContent));
  // Whether the page's own handler took the click (preventDefault) or left it to the browser.
  // The listener on document runs after it and then cancels the click itself: jsdom cannot
  // navigate, and says so on the console.
  const click = (a, init = {}) => {
    const outcome = {};
    const spy = (ev) => { outcome.defaultPrevented = ev.defaultPrevented; ev.preventDefault(); };
    document.addEventListener("click", spy);
    a.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init }));
    document.removeEventListener("click", spy);
    return outcome;
  };

  it("links each page number to the URL of that page, not to #", async () => {
    await onPage2();
    expect(numbered().map((a) => a.getAttribute("href"))).toEqual([
      "search?q=foo&num=10&start=0",
      "search?q=foo&num=10&start=10",
      "search?q=foo&num=10&start=20",
    ]);
  });

  it("links previous and next to the pages before and after", async () => {
    await onPage2();
    const all = links();
    expect(all[0].getAttribute("href")).toBe("search?q=foo&num=10&start=0");
    expect(all.at(-1).getAttribute("href")).toBe("search?q=foo&num=10&start=20");
  });

  it("marks the current page, and only it, with aria-current", async () => {
    await onPage2();
    const current = links().filter((a) => a.getAttribute("aria-current") === "page");
    expect(current.map((a) => a.textContent)).toEqual(["2"]);
    expect(current[0].closest("li").classList.contains("active")).toBe(true);
  });

  it("gives every page number an accessible page name", async () => {
    await onPage2();
    expect(numbered().map((a) => a.getAttribute("aria-label"))).toEqual(["Page 1", "Page 2", "Page 3"]);
    expect(links()[0].getAttribute("aria-label")).toBe("Previous");
    expect(links().at(-1).getAttribute("aria-label")).toBe("Next");
  });

  it("opens a page in place on a plain click", async () => {
    const flow = await onPage2();
    const ev = click(numbered()[2]);
    expect(ev.defaultPrevented).toBe(true);
    expect(new URLSearchParams(flow.navigate.mock.calls.at(-1)[0].split("?")[1]).get("start")).toBe("20");
  });

  it("leaves a click with Ctrl, Meta or Shift to the browser", async () => {
    const flow = await onPage2();
    for (const modifier of ["ctrlKey", "metaKey", "shiftKey"]) {
      expect(click(numbered()[2], { [modifier]: true }).defaultPrevented).toBe(false);
    }
    expect(flow.navigate).not.toHaveBeenCalled();
  });

  it("does not make a link of a disabled end", async () => {
    await onPage2({ page_number: 1, prev_page: false });
    const [prev] = links();
    expect(prev.hasAttribute("href")).toBe(false);
    expect(prev.getAttribute("aria-disabled")).toBe("true");
    expect(prev.closest("li").classList.contains("disabled")).toBe(true);
    // the other end still is one
    expect(links().at(-1).getAttribute("href")).toContain("start=");
  });
});

describe("codesearch: a code result card", () => {
  const codeDoc = (extra = {}) => ({
    doc_id: "c1", title: "x", content_title: "x", url: "https://example.test/o/r/blob/main/a b.md",
    url_link: "https://example.test/o/r/blob/main/a b.md", site: "example.test/o/r", mimetype: "text/plain",
    filetype: "txt", last_modified: "2023-01-02T00:00:00Z", content_length: 10, has_cache: "true",
    organization: "o", repository: "r", path: "dir/a b#c%d.md", repository_url: "https://example.test/o/r",
    content_description: "L1:first", digest: "x", ...extra,
  });
  async function cardFor(doc) {
    const flow = await loadEnglishFlow();
    installDispatch(flow.get, { search: makeSearchEnv([doc]) });
    mountBody(SEARCH_FIXTURE);
    flow.mod._state.q = "coffee";
    await flow.mod.runSearch();
    await settle();
    return document.querySelector(".result-card");
  }

  it("links to the file with every path segment percent-encoded", async () => {
    const card = await cardFor(codeDoc());
    expect(card.querySelector("a.open-repo").getAttribute("href")).toBe("https://example.test/o/r/blob/HEAD/dir/a%20b%23c%25d.md");
  });

  it("keeps the directory separators and plain names as they are", async () => {
    const card = await cardFor(codeDoc({ path: "src/main/Suggester.java" }));
    expect(card.querySelector("a.open-repo").getAttribute("href")).toBe("https://example.test/o/r/blob/HEAD/src/main/Suggester.java");
  });

  it("shows a fragment joined with ... to the previous row on a row of its own, with its line number", async () => {
    const card = await cardFor(codeDoc({ content_description: "L3:alpha <strong>x</strong>...L42:beta" }));
    const rows = [...card.querySelectorAll(".code-row")].map((r) => [r.querySelector(".code-gutter").textContent, r.querySelector(".code-text").textContent]);
    expect(rows).toEqual([["3", "alpha x"], ["42", "beta"]]);
  });

  it("leaves a ... that is not followed by a line number in the code text", async () => {
    const card = await cardFor(codeDoc({ content_description: "L3:alpha...beta" }));
    const rows = [...card.querySelectorAll(".code-row")].map((r) => [r.querySelector(".code-gutter").textContent, r.querySelector(".code-text").textContent]);
    expect(rows).toEqual([["3", "alpha...beta"]]);
  });

  const rowsOf = async (content_description) => {
    const card = await cardFor(codeDoc({ content_description }));
    return [...card.querySelectorAll(".code-row")].map((r) => [r.querySelector(".code-gutter").textContent, r.querySelector(".code-text").textContent]);
  };

  it("does not show under a line number the text of a fragment that starts in the middle of another line", async () => {
    // ViewHelper#createHighlightText joins the fragments with a bare "..." and appends one at the end
    expect(await rowsOf("L14:int <strong>a</strong> = 1;\nL15:x...return <strong>a</strong>;\nL79:}..."))
      .toEqual([["14", "int a = 1;"], ["15", "x..."], ["⋯", "return a;"], ["79", "}..."]]);
  });

  it("starts the other fragment on its own row when the fragment before it ends a line", async () => {
    expect(await rowsOf("L14:<strong>a</strong>\n...<strong>a</strong> tail\nL79:}"))
      .toEqual([["14", "a"], ["⋯", "a tail"], ["79", "}"]]);
  });

  it.each([
    ["between two fragments", "L41:<strong>a</strong>\nL...b <strong>a</strong>", [["41", "a"], ["⋯", "b a"]]],
    ["before a numbered fragment", "L29:<strong>a</strong>\nL3...L1:b", [["29", "a"], ["1", "b"]]],
    ["at the end", "L29:<strong>a</strong>\nL...", [["29", "a"]]],
  ])("does not show as code a line marker the server cut %s", async (_where, snippet, expected) => {
    expect(await rowsOf(snippet)).toEqual(expected);
  });

  it("keeps such a line in a snippet without line numbers", async () => {
    expect(await rowsOf("<strong>a</strong>\nL3\n...")).toEqual([["", "a"], ["", "L3"], ["", "..."]]);
  });

  it.each([
    ["before the first match", "L3:f(String... args) <strong>a</strong>"],
    ["after the last match", "L3:<strong>a</strong> f(String... args)"],
    ["in a snippet with no match", "L3:print('Loading...') and more"],
  ])("keeps a ... of the code %s on its line", async (_where, snippet) => {
    expect(await rowsOf(snippet)).toEqual([["3", snippet.slice(3).replace(/<\/?strong>/g, "")]]);
  });

  it("looks for a match on both sides between the joins that carry a line number", async () => {
    expect(await rowsOf("L3:<strong>a</strong>(String... x)...L9:<strong>b</strong>"))
      .toEqual([["3", "a(String... x)"], ["9", "b"]]);
  });

  it.each([
    ["L3:<strong>f</strong>(final <strong>String</strong>... <strong>a</strong>)", "f(final String... a)"],
    ["L3:<strong>f</strong>(int... n, <strong>x</strong>)", "f(int... n, x)"],
    ["L3:<strong>f</strong>(List&lt;<strong>a</strong>&gt;... items) <strong>x</strong>", "f(List<a>... items) x"],
    ["L3:<strong>f</strong>(String[]... rows, <strong>x</strong>)", "f(String[]... rows, x)"],
  ])("keeps the varargs parameter of %s on its line, between two matches too", async (snippet, text) => {
    expect(await rowsOf(snippet)).toEqual([["3", text]]);
  });

  it("still splits at a join that only looks like varargs outside a parameter list", async () => {
    expect(await rowsOf("L3:<strong>a</strong> = new LogR... <strong>field</strong>);"))
      .toEqual([["3", "a = new LogR..."], ["⋯", " field);"]]);
  });

  it("loses no character of another ... between two matches, which it cannot tell from a join", async () => {
    expect(await rowsOf("L3:<strong>a</strong>(\"...\" + <strong>a</strong>)"))
      .toEqual([["3", "a(\"..."], ["⋯", "\" + a)"]]);
  });
});
