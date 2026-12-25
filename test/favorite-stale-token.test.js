// SPDX-License-Identifier: Apache-2.0
// Adding a favorite with a CSRF token that went stale (the session expired since the page was
// loaded) is answered 403: /api/v2 checks the token before the sign-in. The theme opens the login
// dialog, as for a 401, since signing in brings a new token. storefront has no favorite star.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { themes, mountIndexBody } from "./helpers/themes.js";
import { resetDom, setLocation } from "./helpers/dom.js";
import { FULL_CFG, makeSearchEnv, installDispatch, settle } from "./helpers/searchFlow.js";
import { loadEnglishFlow } from "./helpers/resultsContract.js";

const CFG = { ...FULL_CFG, features: { ...FULL_CFG.features, user_favorite: true } };
// repository and path make codesearch draw its code card, the one that has a star.
const DOCS = [{ doc_id: "d1", title: "One", url: "https://e.com/1", repository: "r", path: "a.js", favorite_count: 0 }];

beforeEach(() => {
  resetDom();
  sessionStorage.clear();
  localStorage.clear();
  // mosaic draws the star in its list view only; search.js reads the choice when it loads.
  localStorage.setItem("mosaic.view", "list");
  window.scrollTo = () => {};
});
afterEach(() => {
  vi.unstubAllGlobals();
  setLocation("/");
});

describe.each(themes.filter((t) => t !== "storefront"))("a favorite refused with 403 [%s]", (theme) => {
  it("opens the login dialog and leaves the star offering to add", async () => {
    const flow = await loadEnglishFlow(theme, CFG);
    installDispatch(flow.get, { search: makeSearchEnv(DOCS) });
    mountIndexBody(theme);
    flow.mod._state.q = "foo";
    await flow.mod.runSearch();
    await settle();
    const show = vi.fn();
    const getOrCreateInstance = vi.fn(() => ({ show }));
    vi.stubGlobal("bootstrap", { Modal: { getOrCreateInstance } });
    flow.post.mockRejectedValue({ name: "ApiError", code: "forbidden", message: "invalid csrf token", httpStatus: 403 });
    const star = document.querySelector("#results .favorite-btn");

    star.click();
    await settle();
    expect(getOrCreateInstance).toHaveBeenCalledWith(document.getElementById("login-modal"));
    expect(show).toHaveBeenCalledTimes(1);
    expect(star.getAttribute("aria-pressed")).toBe("false");
    expect(star.hasAttribute("aria-disabled")).toBe(false);
  });
});
