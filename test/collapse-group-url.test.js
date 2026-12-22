// SPDX-License-Identifier: Apache-2.0
// The collapse group a result list shows ("Similar Results", "Same host") is kept in the
// address bar, as in the bundled theme of Fess: Back returns to the folded results, and a reload or a
// shared link keeps the group. Every theme links a collapsed hit to the documents it stands for.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { loadSearchFlow } from "./helpers/loadSearch.js";
import { resetDom, mountBody, setLocation } from "./helpers/dom.js";
import { mountIndexBody } from "./helpers/themes.js";
import { SEARCH_FIXTURE, FULL_CFG, makeSearchEnv, installDispatch, settle } from "./helpers/searchFlow.js";

const LINK_THEMES = [
  "codesearch", "docsearch", "docuforge", "filesearch", "helpdesk", "mosaic",
  "nomadkit", "rawblock", "scholarly", "semanticlens", "storefront", "voicebox", "wikisearch",
];
const HIT = { doc_id: "d1", title: "T", url: "https://e.com/1", collapsed_docs_count: 3, collapsed_docs_group: "example.com" };
const groupInUrl = () => new URLSearchParams(location.search).get("collapse_group");

// codesearch and filesearch are driven as their router drives them: codesearch keeps its state in the
// module and reads it from the address, filesearch builds its result list when it is attached.
async function boot(theme, url = "/search?q=foo") {
  setLocation(url);
  const flow = await loadSearchFlow(theme, FULL_CFG);
  installDispatch(flow.get, { search: makeSearchEnv([HIT]) });
  if (theme === "codesearch") {
    mountIndexBody(theme);
    flow.navigate.mockImplementation((path) => {
      history.pushState(null, "", "/" + path);
      flow.mod.runFromUrl();
    });
    flow.run = async () => { flow.mod.runFromUrl(); await settle(); };
  } else {
    if (theme === "filesearch") {
      mountIndexBody(theme);
      flow.mod.attach();
    } else {
      mountBody(SEARCH_FIXTURE);
    }
    flow.run = async () => {
      Object.assign(flow.mod._state, { q: "foo", collapseGroup: new URLSearchParams(location.search).get("collapse_group") || "" });
      await flow.mod.runSearch();
      await settle();
    };
  }
  return flow;
}

const searches = (flow) => flow.get.mock.calls.filter(c => c[0] === "/search" && c[1].num !== 1).map(c => c[1]);

beforeEach(() => {
  window.matchMedia = window.matchMedia || (() => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  resetDom();
  sessionStorage.clear();
  localStorage.setItem("mosaic.view", "list");
  window.scrollTo = () => {};
  setLocation("/search?q=foo");
});
afterEach(() => {
  localStorage.removeItem("mosaic.view");
  setLocation("/");
});

describe.each(LINK_THEMES)("opening a collapse group [%s]", (theme) => {
  it("writes the group to the address bar, in a history entry of its own, and searches it", async () => {
    const flow = await boot(theme);
    await flow.run();
    const link = document.querySelector("#results a.similar");
    expect(link.textContent).toBeTruthy();
    const entries = history.length;
    link.click();
    await settle();
    expect(groupInUrl()).toBe("example.com");
    expect(history.length).toBe(entries + 1);
    expect(searches(flow).at(-1).collapse_group).toBe("example.com");
  });

  it("shows no link on a hit that stands for itself only", async () => {
    const flow = await boot(theme);
    installDispatch(flow.get, { search: makeSearchEnv([{ ...HIT, collapsed_docs_count: 1 }]) });
    await flow.run();
    expect(document.querySelector("#results a.similar")).toBeNull();
  });
});

describe.each(LINK_THEMES)("closing a collapse group [%s]", (theme) => {
  it("removes the group from the address bar, in a history entry of its own", async () => {
    const flow = await boot(theme, "/search?q=foo&collapse_group=example.com");
    await flow.run();
    expect(searches(flow).at(-1).collapse_group).toBe("example.com");
    const entries = history.length;
    document.querySelector("#similar-doc-banner button.btn-close").click();
    await settle();
    expect(groupInUrl()).toBeNull();
    expect(new URLSearchParams(location.search).get("q")).toBe("foo");
    expect(history.length).toBe(entries + 1);
    expect(searches(flow).at(-1).collapse_group).toBeUndefined();
  });
});

describe("a new search in codesearch", () => {
  it("leaves the listed group", async () => {
    const flow = await boot("codesearch", "/search?q=foo&collapse_group=example.com");
    await flow.run();
    flow.mod.submitQuery("bar");
    await settle();
    expect(groupInUrl()).toBeNull();
    expect(document.getElementById("similar-doc-banner").hidden).toBe(true);
  });
});

describe("mosaic gallery tiles", () => {
  const opened = () => !document.getElementById("lightbox").hidden;

  async function gallery(hit) {
    localStorage.setItem("mosaic.view", "grid");
    setLocation("/search?q=foo");
    const flow = await loadSearchFlow("mosaic", FULL_CFG);
    installDispatch(flow.get, { search: makeSearchEnv([hit]) });
    mountIndexBody("mosaic");
    flow.mod.attach();
    flow.mod.runFromUrl();
    await settle();
    return flow;
  }

  it("lists the group from the tile's link, without opening the preview", async () => {
    const flow = await gallery(HIT);
    const entries = history.length;
    document.querySelector("#results li.tile a.similar").click();
    await settle();
    expect(opened()).toBe(false);
    expect(groupInUrl()).toBe("example.com");
    expect(history.length).toBe(entries + 1);
    expect(searches(flow).at(-1).collapse_group).toBe("example.com");
  });

  it("leaves Enter on the link to the link", async () => {
    await gallery(HIT);
    const ev = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    document.querySelector("#results li.tile a.similar").dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
    expect(opened()).toBe(false);
  });

  it("keeps the link outside any button and still opens the preview from the tile", async () => {
    await gallery(HIT);
    const link = document.querySelector("#results li.tile a.similar");
    expect(link.closest('button, [role="button"]')).toBeNull();
    document.querySelector("#results li.tile button.tile__open").click();
    expect(opened()).toBe(true);
  });

  it("leaves a tile that stands for one document a button, as before", async () => {
    await gallery({ ...HIT, collapsed_docs_count: 1 });
    const tile = document.querySelector("#results li.tile");
    expect(tile.getAttribute("role")).toBe("button");
    expect(tile.querySelector("a.similar, button.tile__open")).toBeNull();
  });
});
