// SPDX-License-Identifier: Apache-2.0
// Switching the result view draws the rows again without a new search. The stars must still add a
// favorite and show what they showed. filesearch and mosaic are the themes with a view switch; each
// runs its own search.js on its shipped index.html.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mountIndexBody } from "./helpers/themes.js";
import { resetDom, setLocation } from "./helpers/dom.js";
import { FULL_CFG, makeSearchEnv, installDispatch, settle } from "./helpers/searchFlow.js";
import { english, loadEnglishFlow } from "./helpers/resultsContract.js";

const CFG = { ...FULL_CFG, features: { ...FULL_CFG.features, user_favorite: true } };
const DOCS = [
  { doc_id: "d1", title: "One", url: "https://e.com/1", favorite_count: 2 },
  { doc_id: "d2", title: "Two", url: "https://e.com/2", favorite_count: 0 },
];
const REFUSAL = { name: "ApiError", code: "service_unavailable", httpStatus: 503, details: { reason: "rebuild_in_progress" } };

const starOf = (docId) => document.querySelector(`#results > li[data-doc-id="${docId}"] .favorite-btn`);
const pressed = (docId) => starOf(docId).getAttribute("aria-pressed");

/** Signed in, d1 already a favorite, the results drawn. */
async function boot(theme) {
  const flow = await loadEnglishFlow(theme, CFG);
  flow.isAuthenticated.mockReturnValue(true);
  installDispatch(flow.get, { search: makeSearchEnv(DOCS), favorites: ["d1"] });
  mountIndexBody(theme);
  flow.mod._state.q = "foo";
  await flow.mod.runSearch();
  await settle();
  return flow;
}

beforeEach(() => {
  resetDom();
  sessionStorage.clear();
  localStorage.clear();
  window.scrollTo = () => {};
});
afterEach(() => {
  vi.unstubAllGlobals();
  setLocation("/");
});

describe("the favorite stars after a view switch [filesearch]", () => {
  const show = async (view) => {
    document.querySelector(`#fs-view-toggle [data-view="${view}"]`).click();
    await settle();
    expect(document.getElementById("results").dataset.view).toBe(view);
  };

  it("keeps what each star shows and still adds a favorite, in every view", async () => {
    const flow = await boot("filesearch");
    flow.post.mockResolvedValue({ favorite: true, count: 1 });
    for (const view of ["tiles", "compact", "details"]) {
      await show(view);
      expect(pressed("d1")).toBe("true");
      expect(starOf("d1").querySelector(".favorite-count").textContent).toBe("2");
    }
    await show("tiles");
    expect(pressed("d2")).toBe("false");
    starOf("d2").click();
    await settle();
    expect(flow.post).toHaveBeenCalledTimes(1);
    expect(flow.post.mock.calls[0]).toEqual(["/documents/d2/favorite", { query_id: "qid-1" }]);
    await show("details");
    expect(pressed("d2")).toBe("true");
    expect(starOf("d2").querySelector(".favorite-count").textContent).toBe("1");
    expect(document.querySelectorAll("#results .favorite-btn")).toHaveLength(2);
  });

  it("fills the star in the new row when the add ends after the switch", async () => {
    const flow = await boot("filesearch");
    let answer;
    flow.post.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    starOf("d2").click();
    await show("tiles");
    answer({ favorite: true, count: 1 });
    await settle();
    expect(pressed("d2")).toBe("true");
  });

  it("keeps the line that says why a favorite was not added, until it is added", async () => {
    const flow = await boot("filesearch");
    flow.post.mockRejectedValueOnce(REFUSAL).mockResolvedValueOnce({ favorite: true, count: 1 });
    const notes = () => [...document.querySelectorAll("#results > li[data-doc-id=\"d2\"] > .favorite-error")];
    starOf("d2").click();
    await settle();
    await show("compact");
    expect(notes().map((n) => n.textContent)).toEqual([english("filesearch")["error.rebuild_in_progress"]]);
    starOf("d2").click();
    await settle();
    expect(notes()).toHaveLength(0);
    expect(pressed("d2")).toBe("true");
  });
});

describe("the favorite stars after a view switch [mosaic]", () => {
  it("keeps what each star shows and still adds a favorite", async () => {
    // The stars are in the list view; the gallery tiles have none.
    localStorage.setItem("mosaic.view", "list");
    const flow = await boot("mosaic");
    flow.post.mockResolvedValue({ favorite: true, count: 1 });
    flow.mod.setViewMode("grid");
    await settle();
    expect(starOf("d2")).toBeNull();
    flow.mod.setViewMode("list");
    await settle();
    expect(pressed("d1")).toBe("true");
    starOf("d2").click();
    await settle();
    expect(flow.post).toHaveBeenCalledTimes(1);
    expect(flow.post.mock.calls[0][0]).toBe("/documents/d2/favorite");
    expect(pressed("d2")).toBe("true");
  });
});
