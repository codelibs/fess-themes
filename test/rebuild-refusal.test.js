// SPDX-License-Identifier: Apache-2.0
// A favorite refused while the configuration indices are rebuilt (503 with
// details.reason=rebuild_in_progress): the theme says so at the star, which stays one that offers to
// add. Each theme's own search.js runs on its shipped index.html with its real English bundle. The
// password and passkey refusals live in auth.js and profile.js, which are identical in every theme
// (auth.test.js and profile.test.js). storefront has no favorite star.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { themes, mountIndexBody } from "./helpers/themes.js";
import { resetDom, setLocation } from "./helpers/dom.js";
import { FULL_CFG, makeSearchEnv, installDispatch, settle } from "./helpers/searchFlow.js";
import { english, loadEnglishFlow } from "./helpers/resultsContract.js";

const CFG = { ...FULL_CFG, features: { ...FULL_CFG.features, user_favorite: true } };
// repository and path make codesearch draw its code card, the one that has a star.
const DOCS = [
  { doc_id: "d1", title: "One", url: "https://e.com/1", repository: "r", path: "a.js", favorite_count: 0 },
  { doc_id: "d2", title: "Two", url: "https://e.com/2", repository: "r", path: "b.js", favorite_count: 0 },
];
const REFUSAL = { name: "ApiError", code: "service_unavailable", httpStatus: 503, details: { reason: "rebuild_in_progress" } };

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

/** Signed in, the results drawn; the second result's star and the lines that follow it. */
async function boot(theme) {
  const flow = await loadEnglishFlow(theme, CFG);
  flow.isAuthenticated.mockReturnValue(true);
  installDispatch(flow.get, { search: makeSearchEnv(DOCS) });
  mountIndexBody(theme);
  flow.mod._state.q = "foo";
  await flow.mod.runSearch();
  await settle();
  const showLogin = vi.fn();
  vi.stubGlobal("bootstrap", { Modal: { getOrCreateInstance: vi.fn(() => ({ show: showLogin })) } });
  const star = document.querySelectorAll("#results .favorite-btn")[1];
  const notes = () => [...document.querySelectorAll("#results .favorite-error")];
  return { flow, showLogin, star, notes };
}

describe.each(themes.filter((t) => t !== "storefront"))("a favorite refused during a rebuild [%s]", (theme) => {
  it("says so under the star, once, and takes the line away when the favorite is added", async () => {
    const { flow, showLogin, star, notes } = await boot(theme);
    flow.post.mockRejectedValueOnce(REFUSAL).mockRejectedValueOnce(REFUSAL).mockResolvedValueOnce({ favorite: true, count: 1 });

    star.click();
    await settle();
    expect(notes()).toHaveLength(1);
    const [note] = notes();
    expect(note.textContent).toBe(english(theme)["error.rebuild_in_progress"]);
    expect(note.textContent).not.toBe("");
    expect(note.matches('[role="alert"]') || note.querySelector('[role="alert"]') !== null).toBe(true);
    // In the same result, after the row that holds the star.
    expect(note.closest("li")).toBe(star.closest("li"));
    expect(note.previousElementSibling.contains(star)).toBe(true);
    expect(star.getAttribute("aria-pressed")).toBe("false");
    expect(star.hasAttribute("aria-disabled")).toBe(false);

    star.click();
    await settle();
    expect(notes()).toHaveLength(1);

    star.click();
    await settle();
    expect(notes()).toHaveLength(0);
    expect(star.getAttribute("aria-pressed")).toBe("true");
    expect(showLogin).not.toHaveBeenCalled();
  });

  it.each([
    ["the session has expired", { name: "ApiError", code: "auth_required", httpStatus: 401 }],
    ["the server fails", { name: "ApiError", code: "internal_error", httpStatus: 500 }],
  ])("takes the line away when a later add fails because %s", async (_why, error) => {
    const { flow, star, notes } = await boot(theme);
    flow.post.mockRejectedValueOnce(REFUSAL).mockRejectedValueOnce(error);
    star.click();
    await settle();
    expect(notes()).toHaveLength(1);
    star.click();
    await settle();
    expect(notes()).toHaveLength(0);
    expect(star.getAttribute("aria-pressed")).toBe("false");
  });
});
