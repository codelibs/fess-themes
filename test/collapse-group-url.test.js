// SPDX-License-Identifier: Apache-2.0
// The collapse group a result list shows ("Similar Results", "Same host", "Same site") is kept in the
// address bar, as in the bundled theme of Fess: Back returns to the folded results, and a reload or a
// shared link keeps the group. codesearch has no collapse group view.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { loadSearchFlow } from "./helpers/loadSearch.js";
import { resetDom, mountBody, setLocation } from "./helpers/dom.js";
import { SEARCH_FIXTURE, FULL_CFG, makeSearchEnv, installDispatch, settle } from "./helpers/searchFlow.js";

// filesearch and storefront show no link on a hit, but open a group from the address
const LINK_THEMES = ["docsearch", "docuforge", "helpdesk", "mosaic", "nomadkit", "rawblock", "semanticlens", "voicebox"];
const BANNER_THEMES = [...LINK_THEMES, "filesearch", "storefront"];
const HIT = { doc_id: "d1", title: "T", url: "https://e.com/1", collapsed_docs_count: 3, collapsed_docs_group: "example.com" };
const groupInUrl = () => new URLSearchParams(location.search).get("collapse_group");

async function boot(theme) {
  const flow = await loadSearchFlow(theme, FULL_CFG);
  installDispatch(flow.get, { search: makeSearchEnv([HIT]) });
  mountBody(SEARCH_FIXTURE);
  flow.mod._state.q = "foo";
  return flow;
}

beforeEach(() => {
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
  it("writes the group to the address bar, in a history entry of its own", async () => {
    const flow = await boot(theme);
    await flow.mod.runSearch();
    await settle();
    const entries = history.length;
    document.querySelector("#results a.similar").click();
    await settle();
    expect(groupInUrl()).toBe("example.com");
    expect(history.length).toBe(entries + 1);
  });
});

describe.each(BANNER_THEMES)("closing a collapse group [%s]", (theme) => {
  it("removes the group from the address bar, in a history entry of its own", async () => {
    const flow = await boot(theme);
    setLocation("/search?q=foo&collapse_group=example.com");
    flow.mod._state.collapseGroup = "example.com";
    await flow.mod.runSearch();
    await settle();
    const entries = history.length;
    document.querySelector("#similar-doc-banner button.btn-close").click();
    await settle();
    expect(groupInUrl()).toBeNull();
    expect(new URLSearchParams(location.search).get("q")).toBe("foo");
    expect(history.length).toBe(entries + 1);
  });
});
