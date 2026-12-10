// SPDX-License-Identifier: Apache-2.0
// helpdesk: a state change leaves the address bar, the heading, the tab title, the status line and
// the focus in agreement (the scenario test of the live site found each of these stale).
//
//   1. Removing a category / language / location chip, or resetting the filters, takes it out of the
//      URL too: a reload, Back or a shared link must not bring the filter back.
//   2. The last filter going away leaves nothing to search for: the top page, as a new history entry
//      (Back returns to the filtered list), not a search for "" under the old URL.
//   3. A search with no keyword never says 「」: it names the categories or says "no results".
//   4. A keyword of spaces is no keyword.
//   5. Tab titles carry the site's own name once it has one.
//   6. The filter drawer: focus stays in it, it closes with the view, and gives the focus back.
//   7. The sort select keeps the focus after it runs a search.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { loadSearchFlow } from "./helpers/loadSearch.js";
import { bootApp } from "./helpers/loadShell.js";
import { resetDom, setLocation } from "./helpers/dom.js";
import { mountIndexBody } from "./helpers/themes.js";
import { FULL_CFG, SAMPLE_DOCS, makeSearchEnv, installDispatch, settle } from "./helpers/searchFlow.js";

const THEME = "helpdesk";
const $ = (id) => document.getElementById(id);

beforeEach(() => {
  resetDom();
  document.head.innerHTML = "";
  sessionStorage.clear();
  window.scrollTo = () => {};
});
afterEach(() => {
  vi.resetModules();
  vi.useRealTimers();
  document.head.innerHTML = "";
  setLocation("/");
});

/** Load search.js on `url`, as app.js does on a route: attach(), then runFromUrl(). */
async function openSearch(url, { search, cfg = FULL_CFG } = {}) {
  const flow = await loadSearchFlow(THEME, cfg);
  installDispatch(flow.get, search ? { search } : {});
  mountIndexBody(THEME);
  flow.mod.attach();
  setLocation(url);
  flow.mod.runFromUrl();
  await settle();
  return flow;
}
const searchParamsOf = (flow) => flow.get.mock.calls.filter((c) => c[0] === "/search").at(-1)[1];
const chipRemoveButtons = () => [...document.querySelectorAll("#active-chips .active-chip-remove")];
const clickChip = async (i) => { chipRemoveButtons()[i].click(); await settle(); };

describe("helpdesk: a filter that goes away leaves the URL", () => {
  it("removes a category given in the URL (fields.label) when its chip is removed", async () => {
    const flow = await openSearch("/search?q=password&fields.label=lblA");
    expect(chipRemoveButtons()).toHaveLength(1);
    await clickChip(0);
    expect(location.search).toBe("?q=password");
    expect(searchParamsOf(flow)["fields.label"]).toBeUndefined();
    expect(chipRemoveButtons()).toHaveLength(0);
  });

  it("keeps the other category when one of two is removed", async () => {
    await openSearch("/search?q=password&fields.label=lblA&fields.label=lblB");
    await clickChip(0);
    expect(new URLSearchParams(location.search).getAll("fields.label")).toEqual(["lblB"]);
  });

  it("removes the categories when the filters are reset, and keeps the keyword", async () => {
    const flow = await openSearch("/search?q=password&fields.label=lblA&ex_q=filetype%3Ahtml");
    document.querySelector("#facet-body .facet-reset").click();
    await settle();
    expect(location.search).toBe("?q=password");
    expect(searchParamsOf(flow).ex_q).toBeUndefined();
  });

  it("removes a language and a location from the URL when their chips are removed", async () => {
    const flow = await openSearch("/search?q=password&lang=ja&geo.location.point=35.6,%20139.7&geo.location.distance=5km");
    const texts = [...document.querySelectorAll("#active-chips .active-chip")].map((c) => c.textContent);
    expect(texts.some((t) => t.includes("35.6,139.7") && t.includes("5km"))).toBe(true);
    expect(chipRemoveButtons()).toHaveLength(2);
    await clickChip(1); // the location
    expect(new URLSearchParams(location.search).has("geo.location.point")).toBe(false);
    expect(new URLSearchParams(location.search).has("geo.location.distance")).toBe(false);
    expect(searchParamsOf(flow)["geo.location.point"]).toBeUndefined();
    await clickChip(0); // the language
    expect(location.search).toBe("?q=password");
    expect(searchParamsOf(flow).lang).toBeUndefined();
  });

  it("writes a collapse group into the URL (and drops it again) as the JSP links did", async () => {
    const flow = await openSearch("/search?q=password");
    flow.mod._state.collapseGroup = "grp1";
    await flow.mod.runSearch();
    expect(new URLSearchParams(location.search).get("collapse_group")).toBe("grp1");
    flow.mod._state.collapseGroup = "";
    await flow.mod.runSearch();
    expect(new URLSearchParams(location.search).has("collapse_group")).toBe(false);
  });
});

describe("helpdesk: nothing left to search for", () => {
  it("goes to the top page, as a new history entry, when the only category chip is removed", async () => {
    const flow = await openSearch("/search?q=&fields.label=lblA");
    const searches = flow.get.mock.calls.filter((c) => c[0] === "/search").length;
    await clickChip(0);
    expect(flow.navigate).toHaveBeenLastCalledWith("./");
    expect(flow.get.mock.calls.filter((c) => c[0] === "/search")).toHaveLength(searches);
  });

  it("does the same for the reset link of a category browse", async () => {
    const flow = await openSearch("/search?q=&fields.label=lblA");
    document.querySelector("#facet-body .facet-reset").click();
    await settle();
    expect(flow.navigate).toHaveBeenLastCalledWith("./");
  });

  it("does the same when the last facet selection is removed from a filter-only search", async () => {
    const flow = await openSearch("/search?q=&ex_q=filetype%3Ahtml");
    await clickChip(0);
    expect(flow.navigate).toHaveBeenLastCalledWith("./");
  });

  it("still searches when a keyword remains", async () => {
    const flow = await openSearch("/search?q=password&fields.label=lblA");
    flow.navigate.mockClear();
    await clickChip(0);
    expect(flow.navigate).not.toHaveBeenCalled();
  });

  it("takes a keyword of spaces for no keyword: the top page, replacing the entry", async () => {
    const flow = await openSearch("/search?q=%20%20%20");
    expect(flow.navigate).toHaveBeenCalledWith("./", { replace: true });
    expect(flow.get.mock.calls.filter((c) => c[0] === "/search")).toHaveLength(0);
  });

  it("trims the keyword it searches for", async () => {
    const flow = await openSearch("/search?q=%20password%20");
    expect(searchParamsOf(flow).q).toBe("password");
    expect($("query").value).toBe("password");
  });
});

describe("helpdesk: the no-results wording never quotes nothing", () => {
  const NONE = makeSearchEnv([], { facet_field: [] });

  it("names the category of a category browse that found nothing", async () => {
    await openSearch("/search?q=&fields.label=lblA", { search: NONE });
    expect($("empty-did-not-match").textContent).toBe("search.did_not_match");
    expect($("results-meta").textContent).toBe("search.did_not_match");
    expect($("empty-did-not-match").textContent).not.toContain("「」");
  });

  it("says plainly that nothing was found when there is no keyword and no category to name", async () => {
    await openSearch("/search?q=&ex_q=filetype%3Apdf", { search: NONE });
    expect($("empty-did-not-match").textContent).toBe("search.no_results");
    expect($("results-meta").textContent).toBe("search.no_results");
  });
});

describe("helpdesk: tab titles name the site", () => {
  let h;
  beforeEach(async () => { h = await import(`../themes/${THEME}/assets/helpdesk.js`); });
  const t = (key, params) => (params ? key + ":" + params.join("|") : key);

  it("uses the bundle's product titles while the site has no name of its own", () => {
    expect(h.pageTitle("", "", t)).toBe("page.title");
    expect(h.pageTitle("Help", "", t)).toBe("page.search_title:Help");
  });

  it("uses '<name> - <site>', and '<site> - <generic label>' for the home view, once it has one", () => {
    expect(h.pageTitle("Help", "Mirai City", t)).toBe("Help - Mirai City");
    expect(h.pageTitle("", "Mirai City", t)).toBe("Mirai City - brand.generic");
  });

  it("reads the site name from the config and treats the theme's own names as none", () => {
    expect(h.siteName({ site_name: " Mirai City " })).toBe("Mirai City");
    for (const own of ["", "HelpDesk", " fess ", undefined, null, 5]) expect(h.siteName({ site_name: own })).toBe("");
    expect(h.siteName(null)).toBe("");
  });

  it("titles the results page with the site's name", async () => {
    await openSearch("/search?q=password", { cfg: { ...FULL_CFG, site_name: "Mirai City" } });
    expect(document.title).toBe("password - Mirai City");
    await openSearch("/search?q=&fields.label=lblA", { cfg: { ...FULL_CFG, site_name: "Mirai City" } });
    expect(document.title).toBe("Label A - Mirai City");
  });

  describe("on the shell's own views", () => {
    let app;
    afterEach(() => { if (app) app.detach(); app = undefined; });

    async function boot(path, cfg) {
      document.head.innerHTML = '<base href="/">';
      setLocation(path);
      app = await bootApp(THEME, { features: {}, notifications: {}, ...cfg }, {
        get: async (p) => (p === "/auth/me" ? { authenticated: false } : {}),
      });
      await settle();
    }

    it("names the home page and the advanced search with the site, and the hidden h1 with the view", async () => {
      await boot("/", { site_name: "Mirai City" });
      expect(document.title).toBe("Mirai City - brand.generic");
      app.mod && (await import(`../themes/${THEME}/assets/router.js`)).navigate("search/advance");
      await settle();
      expect(document.title).toBe("advance.title - Mirai City");
      expect($("page-heading").textContent).toBe("advance.title");
    });

    it("keeps the product titles while the site has no name", async () => {
      await boot("/", { site_name: "HelpDesk" });
      expect(document.title).toBe("page.title");
    });
  });
});

describe("helpdesk: the filter drawer below 768px", () => {
  /** A results page with the drawer open and focus on its entry number `i`. */
  async function drawerOpenOnEntry(i) {
    const flow = await openSearch("/search?q=password");
    const drawer = $("facetOffcanvas");
    drawer.classList.add("show");
    const entries = [...drawer.querySelectorAll("#facet-body-mobile a")];
    expect(entries.length).toBeGreaterThan(i);
    entries[i].focus();
    expect(document.activeElement).toBe(entries[i]);
    return { flow, drawer, i };
  }

  it("keeps the focus inside the open drawer after a pick re-renders its entries", async () => {
    const { drawer, i } = await drawerOpenOnEntry(0);
    document.activeElement.click();
    await settle();
    expect(drawer.contains(document.activeElement)).toBe(true);
    expect(document.activeElement.closest("#facet-body-mobile")).not.toBeNull();
    expect(document.activeElement).toBe([...drawer.querySelectorAll("#facet-body-mobile a")][i]);
  });

  it("falls back to the drawer itself when a failed search has emptied it", async () => {
    const { flow, drawer } = await drawerOpenOnEntry(0);
    flow.get.mockRejectedValueOnce(Object.assign(new Error("net"), { name: "NetworkError" }));
    document.activeElement.click();
    await settle();
    expect(drawer.contains(document.activeElement)).toBe(true);
  });

  it("is closed by the shell when the view goes away, so its backdrop cannot cover the next view", async () => {
    const hide = vi.fn();
    window.bootstrap = { Offcanvas: { getOrCreateInstance: () => ({ hide }) }, Collapse: { getOrCreateInstance: () => ({ hide() {} }) } };
    document.head.innerHTML = '<base href="/">';
    setLocation("/search?q=password");
    const app = await bootApp(THEME, { features: {}, notifications: {} }, {
      get: async (p) => (p === "/search" ? makeSearchEnv(SAMPLE_DOCS) : p === "/auth/me" ? { authenticated: false } : {}),
    });
    try {
      await settle();
      $("facetOffcanvas").classList.add("show");
      (await import(`../themes/${THEME}/assets/router.js`)).navigate("help");
      await settle();
      expect(hide).toHaveBeenCalled();
    } finally {
      app.detach();
      delete window.bootstrap;
    }
  });

  it("gives the focus back to the button that opened it, whichever way it was closed", async () => {
    document.head.innerHTML = '<base href="/">';
    setLocation("/search?q=password");
    const app = await bootApp(THEME, { features: {}, notifications: {} }, {
      get: async (p) => (p === "/search" ? makeSearchEnv(SAMPLE_DOCS) : p === "/auth/me" ? { authenticated: false } : {}),
    });
    try {
      await settle();
      const drawer = $("facetOffcanvas");
      const toggle = document.querySelector('[data-bs-target="#facetOffcanvas"]');
      // jsdom has no layout: say that the button is rendered
      toggle.checkVisibility = () => true;
      drawer.classList.add("show");
      const close = drawer.querySelector(".btn-close");
      close.focus();
      expect(document.activeElement).toBe(close);
      drawer.classList.remove("show");
      await settle();
      expect(document.activeElement).toBe(toggle);
    } finally {
      app.detach();
    }
  });
});

describe("helpdesk: the sort select", () => {
  it("keeps the focus after it runs a search, so that the next arrow key goes on", async () => {
    vi.useFakeTimers();
    const flow = await loadSearchFlow(THEME, FULL_CFG);
    installDispatch(flow.get);
    mountIndexBody(THEME);
    flow.mod.attach();
    setLocation("/search?q=password");
    const select = $("sortSearchOption");
    flow.mod.renderSearchOptions();
    select.focus();
    select.value = "last_modified.desc";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    expect(flow.navigate).toHaveBeenCalled();
    // the route change moves the focus to the view's heading
    $("results-heading").setAttribute("tabindex", "-1");
    $("results-heading").focus();
    vi.runAllTimers();
    expect(document.activeElement).toBe(select);
  });
});

describe("helpdesk: results that are not the answer", () => {
  it("dims and locks the page while a search is in flight, and releases it after", async () => {
    const flow = await loadSearchFlow(THEME, FULL_CFG);
    let release;
    flow.get.mockImplementation((path) => (path === "/search"
      ? new Promise((resolve) => { release = () => resolve(makeSearchEnv(SAMPLE_DOCS)); })
      : Promise.resolve(path === "/labels" ? { labels: [] } : {})));
    mountIndexBody(THEME);
    flow.mod._state.q = "password";
    const running = flow.mod.runSearch();
    await settle();
    expect(document.body.classList.contains("hd-busy")).toBe(true);
    release();
    await running;
    expect(document.body.classList.contains("hd-busy")).toBe(false);
  });
});
