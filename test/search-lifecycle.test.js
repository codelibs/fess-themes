// SPDX-License-Identifier: Apache-2.0
// fess#4269 in every theme: while the answer to a search is awaited the page does not keep showing
// the previous search, and an answer that arrives after the results view was left changes nothing.
// Each theme's search.js (and app.js, for leaving the view) runs against its shipped index.html.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { themes, mountIndexBody } from "./helpers/themes.js";
import { resetDom, setLocation } from "./helpers/dom.js";
import { loadSearchFlow } from "./helpers/loadSearch.js";
import { bootApp } from "./helpers/loadShell.js";
import { FULL_CFG, SAMPLE_DOCS, makeSearchEnv, installDispatch, settle } from "./helpers/searchFlow.js";

const $ = (id) => document.getElementById(id);
const rows = () => $("results").children.length;
const isHidden = (node) => !node || node.hidden || node.classList.contains("d-none");

beforeEach(() => {
  resetDom();
  sessionStorage.clear();
  localStorage.clear();
  window.scrollTo = () => {};
  Element.prototype.scrollIntoView = () => {};
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete window.bootstrap;
  vi.resetModules();
  setLocation("/");
});

/** A results view that shows the answer to "alpha". */
async function searched(theme, cfg = FULL_CFG) {
  setLocation("/search?q=alpha");
  const flow = await loadSearchFlow(theme, cfg);
  installDispatch(flow.get);
  mountIndexBody(theme);
  flow.mod._state.q = "alpha";
  await flow.mod.runSearch();
  await settle();
  return flow;
}

/** From now on /search answers only when the test says so; the other endpoints answer as before. */
function holdSearch(get) {
  const answer = get.getMockImplementation();
  const pending = [];
  get.mockImplementation((path, ...rest) => {
    if (path !== "/search") return answer(path, ...rest);
    return new Promise((resolve, reject) => pending.push({ resolve, reject }));
  });
  return pending;
}

function search(flow, q) {
  flow.mod._state.q = q;
  return flow.mod.runSearch();
}

describe.each(themes)("%s: the previous search while the next one is awaited", (theme) => {
  it("is off the page before the server answers, and the answer is drawn when it comes", async () => {
    const flow = await searched(theme);
    expect(rows()).toBe(2);

    const pending = holdSearch(flow.get);
    const done = search(flow, "beta");

    // No await: what is on the page now is what the reader looks at while the server works.
    expect(pending.length).toBe(1);
    expect(rows()).toBe(0);
    for (const id of ["results-status", "search-composition", "pagination", "facet-body", "facet-body-mobile",
      "results-popular-words", "related-queries"]) {
      expect($(id)?.textContent.trim() ?? "", id).toBe("");
    }
    expect(document.body.textContent).not.toContain("Doc One");
    expect(document.body.textContent).not.toContain("first digest");

    pending[0].resolve(makeSearchEnv(SAMPLE_DOCS));
    await done;
    await settle();
    expect(rows()).toBe(2);
  });

  it("stays off the page when the next search fails", async () => {
    const flow = await searched(theme);
    flow.get.mockRejectedValueOnce(Object.assign(new Error("net"), { name: "NetworkError" }));
    await search(flow, "beta");
    await settle();
    expect(rows()).toBe(0);
    expect(isHidden($("search-error"))).toBe(false);
  });

  it("changes nothing when its answer arrives after the results view was left", async () => {
    const flow = await searched(theme);
    const pending = holdSearch(flow.get);
    const after = vi.fn();
    document.addEventListener("fess:search:after", after);
    const done = search(flow, "beta");

    flow.mod.cancelSearch();
    pending[0].resolve(makeSearchEnv(SAMPLE_DOCS));
    await done;
    await settle();
    document.removeEventListener("fess:search:after", after);

    expect(rows()).toBe(0);
    expect(after).not.toHaveBeenCalled();
    expect(isHidden($("search-loading"))).toBe(true);
  });

  it("shows no error and asks for no login when it fails after the view was left", async () => {
    const flow = await searched(theme);
    const pending = holdSearch(flow.get);
    const required = vi.fn();
    document.addEventListener("fess:auth:required", required);
    const done = search(flow, "beta");

    flow.mod.cancelSearch();
    pending[0].reject(Object.assign(new Error("401"), { code: "auth_required", httpStatus: 401 }));
    await done;
    await settle();
    document.removeEventListener("fess:auth:required", required);

    expect(required).not.toHaveBeenCalled();
    expect(isHidden($("search-error"))).toBe(true);
  });

  it("does not let an earlier search's answer replace a later one", async () => {
    const flow = await searched(theme);
    const pending = holdSearch(flow.get);
    const first = search(flow, "beta");
    const second = search(flow, "gamma");

    pending[1].resolve(makeSearchEnv([SAMPLE_DOCS[1]]));
    await second;
    await settle();
    // The stub ignores the abort signal, as a response already on the wire would.
    pending[0].resolve(makeSearchEnv(SAMPLE_DOCS));
    await first;
    await settle();

    expect(rows()).toBe(1);
  });
});

// codesearch, filesearch and helpdesk lay their screens out differently.
const BAR_THEMES = themes.filter((theme) => !["codesearch", "filesearch", "helpdesk"].includes(theme));

describe.each(BAR_THEMES)("%s: the loading line", (theme) => {
  it("takes the place of the count line, so that it does not move the options bar", () => {
    mountIndexBody(theme);
    expect($("results-status").previousElementSibling).toBe($("search-loading"));
  });
});

describe.each(themes)("%s: leaving the results while a search is on its way", (theme) => {
  let app;
  afterEach(() => {
    app?.detach();
    app = null;
  });

  it("leaves the answer off the page the user went to", async () => {
    vi.stubGlobal("bootstrap", { Modal: { getOrCreateInstance: () => ({ show() {}, hide() {} }) } });
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    setLocation("/search?q=alpha");
    app = await bootApp(theme, { features: {}, notifications: {} }, {
      get: async (path, params) => {
        if (path === "/auth/me") return { authenticated: false };
        if (path === "/search" && params?.q === "alpha") {
          await gate;
          return makeSearchEnv(SAMPLE_DOCS);
        }
        return {};
      },
    });
    await settle();
    expect(app.get.mock.calls.some(([path, params]) => path === "/search" && params?.q === "alpha")).toBe(true);

    history.pushState(null, "", "/help");
    window.dispatchEvent(new PopStateEvent("popstate"));
    await settle();
    release();
    await settle();

    expect($("help-view").hasAttribute("hidden")).toBe(false);
    expect(rows()).toBe(0);
    expect(location.pathname).toBe("/help");
  });
});

/** api.get answering `path` only when told to, from now on. */
function hold(get, held) {
  const answer = get.getMockImplementation();
  const pending = [];
  get.mockImplementation((path, ...rest) => {
    if (path !== held) return answer(path, ...rest);
    return new Promise((resolve) => pending.push(resolve));
  });
  return pending;
}

// codesearch asks for nothing besides the search itself.
const LABEL_THEMES = themes.filter((theme) => theme !== "codesearch");

describe.each(LABEL_THEMES)("%s: the view left while the label names are awaited", (theme) => {
  it("draws no filters and announces no finished search", async () => {
    const flow = await searched(theme);
    const pending = hold(flow.get, "/labels");
    const after = vi.fn();
    document.addEventListener("fess:search:after", after);
    const done = search(flow, "beta");
    await settle();

    flow.mod.cancelSearch();
    pending[0]({ labels: [] });
    await done;
    await settle();
    document.removeEventListener("fess:search:after", after);

    expect($("facet-body")?.children.length ?? 0).toBe(0);
    expect(after).not.toHaveBeenCalled();
  });
});

// helpdesk reads the related searches off the search response itself.
const RELATED_THEMES = LABEL_THEMES.filter((theme) => theme !== "helpdesk");

describe.each(RELATED_THEMES)("%s: related searches of an earlier search arriving late", (theme) => {
  it("are not drawn", async () => {
    const flow = await searched(theme);
    const pending = hold(flow.get, "/related-queries");
    await search(flow, "beta");
    await search(flow, "gamma");

    pending[0]({ queries: ["stale-related"] });
    await settle();

    expect($("related-queries").textContent).not.toContain("stale-related");
  });
});

// storefront has no favorite button.
const FAVORITE_THEMES = themes.filter((theme) => theme !== "storefront");

describe.each(FAVORITE_THEMES)("%s: a favorite refused after its search is gone", (theme) => {
  it("opens no login dialog over the next search", async () => {
    const show = vi.fn();
    vi.stubGlobal("bootstrap", { Modal: { getOrCreateInstance: () => ({ show }) } });
    localStorage.setItem("mosaic.view", "list"); // mosaic's tiles have no star
    const flow = await searched(theme, { ...FULL_CFG, features: { ...FULL_CFG.features, user_favorite: true } });
    // codesearch draws the star on its code cards only.
    installDispatch(flow.get, { search: makeSearchEnv(SAMPLE_DOCS.map((d) => ({ ...d, repository: "fess" }))) });
    await search(flow, "alpha");
    await settle();
    const refusals = [];
    flow.post.mockImplementation(() => new Promise((resolve, reject) => refusals.push(reject)));
    const refuse = (i) => refusals[i](Object.assign(new Error("401"), { code: "auth_required", httpStatus: 401 }));

    document.querySelector("#results .favorite-btn").click();
    refuse(0);
    await settle();
    expect(show).toHaveBeenCalledTimes(1);

    document.querySelector("#results .favorite-btn").click();
    await search(flow, "beta");
    refuse(1);
    await settle();
    expect(show).toHaveBeenCalledTimes(1);
  });
});

const PANEL_THEMES = themes.filter((theme) => !["codesearch", "filesearch"].includes(theme));

describe.each(PANEL_THEMES)("%s: the filter panel of a narrow screen", (theme) => {
  it("is closed with the filters of the previous search, except where the theme keeps it for the next pick", async () => {
    const flow = await searched(theme);
    const hide = vi.fn();
    window.bootstrap = { Offcanvas: { getOrCreateInstance: () => ({ hide }) } };
    $("facetOffcanvas").classList.add("show");
    holdSearch(flow.get);
    search(flow, "beta");
    // helpdesk keeps its drawer open across picks; its list is emptied like the page behind it.
    expect(hide).toHaveBeenCalledTimes(theme === "helpdesk" ? 0 : 1);
    expect($("facet-body-mobile").children.length).toBe(0);
  });
});

describe("helpdesk: the focus in the open filter drawer", () => {
  it("stays in the drawer while its list is awaited", async () => {
    const flow = await searched("helpdesk");
    $("facetOffcanvas").classList.add("show");
    const entry = document.querySelector("#facet-body-mobile a");
    entry.focus();
    expect(document.activeElement).toBe(entry);
    holdSearch(flow.get);
    search(flow, "beta");
    expect(document.activeElement).toBe($("facetOffcanvas"));
  });
});

describe("codesearch: waiting for the answer", () => {
  it("says on the count line that the search is running", async () => {
    const flow = await searched("codesearch");
    holdSearch(flow.get);
    search(flow, "beta");
    expect($("result-summary").textContent).toBe("labels.search_loading");
    expect($("facet-rail").querySelector(".rail-empty")).toBeNull();
  });
});

describe("mosaic: the lightbox and the view toggle", () => {
  it("close the previous search's preview and do not draw its page again", async () => {
    const flow = await searched("mosaic");
    flow.mod.attach();
    $("results").querySelector("li").click();
    const lightbox = $("lightbox");
    expect(lightbox.hidden).toBe(false);

    holdSearch(flow.get);
    search(flow, "beta");
    expect(lightbox.hidden).toBe(true);
    const toggle = document.querySelector("#view-toggle button:not(.active), #view-toggle [aria-pressed='false']");
    expect(toggle).not.toBeNull();
    toggle.click();
    expect(rows()).toBe(0);
  });
});

describe("filesearch: the preview pane", () => {
  const preview = () => $("fs-preview-body");

  it("is emptied while the next search is awaited, and shows the same file again if it is still listed", async () => {
    const flow = await searched("filesearch", { ...FULL_CFG, features: { thumbnail_enabled: false } });
    document.querySelector("#results li").click();
    expect(preview().hidden).toBe(false);
    const name = $("fs-pv-name").textContent;
    expect(name).not.toBe("");

    const pending = holdSearch(flow.get);
    const done = search(flow, "beta");
    expect(preview().hidden).toBe(true);
    // A search that supersedes the one awaited does not forget which file was selected.
    const second = search(flow, "gamma");
    pending[0].resolve(makeSearchEnv(SAMPLE_DOCS));
    pending[1].resolve(makeSearchEnv(SAMPLE_DOCS));
    await done;
    await second;
    await settle();

    expect(preview().hidden).toBe(false);
    expect($("fs-pv-name").textContent).toBe(name);
    expect(document.querySelector("#results li[aria-selected='true']").dataset.docId).toBe("d1");
  });

  it("stays empty when the selected file is not in the new results", async () => {
    const flow = await searched("filesearch", { ...FULL_CFG, features: { thumbnail_enabled: false } });
    document.querySelector("#results li").click();
    installDispatch(flow.get, { search: makeSearchEnv([SAMPLE_DOCS[1]]) });
    await search(flow, "beta");
    await settle();
    expect(preview().hidden).toBe(true);
  });
});
