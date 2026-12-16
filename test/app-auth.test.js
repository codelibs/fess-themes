// SPDX-License-Identifier: Apache-2.0
// app.js and login (JSP parity): the login.required gate at boot, and what a login, a
// logout and a lost session do to the page. Each case boots a theme's real app.js, with
// its real auth.js, router.js and search.js, against its shipped index.html; api.js,
// router.redirect() and the Bootstrap modal are doubles. detach() removes the listeners a
// boot added, so a theme booted earlier never answers the events a later case sends.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { themes } from "./helpers/themes.js";
import { resetDom, setLocation } from "./helpers/dom.js";
import { bootApp, settle } from "./helpers/loadShell.js";

/** api.get: /auth/me reports `user` (a guest when null); every other endpoint answers {}. */
const answerMe = (user) => async (path) =>
  path === "/auth/me" ? (user ? { authenticated: true, user } : { authenticated: false }) : {};
const searched = (get) => get.mock.calls.some((c) => c[0] === "/search");
/** The views on screen, which the login dialog only covers. */
const shownViews = () => [...document.querySelectorAll('#page-root > section[id$="-view"]:not([hidden])')].map((el) => el.id);

let app;
let show;

beforeEach(() => {
  resetDom();
  sessionStorage.clear();
  localStorage.clear();
  window.scrollTo = () => {};
  show = vi.fn();
  vi.stubGlobal("bootstrap", { Modal: { getOrCreateInstance: vi.fn(() => ({ show, hide: vi.fn() })) } });
});
afterEach(() => {
  if (app) app.detach();
  app = undefined;
  vi.unstubAllGlobals();
  vi.resetModules();
  setLocation("/");
});

describe.each(themes)("%s: app.js and login", (theme) => {
  async function boot(config, user, post) {
    app = await bootApp(theme, { features: {}, notifications: {}, ...config }, { get: answerMe(user), post });
    return app;
  }

  it("asks a guest to log in instead of searching when login is required", async () => {
    setLocation("/search?q=foo");
    const { get } = await boot({ login_required: true }, null);
    expect(searched(get)).toBe(false);
    expect(show).toHaveBeenCalledTimes(1);
  });

  it("searches for a logged-in user when login is required", async () => {
    setLocation("/search?q=foo");
    const { get } = await boot({ login_required: true }, { name: "alice" });
    expect(searched(get)).toBe(true);
    expect(show).not.toHaveBeenCalled();
  });

  it("fetches the config again and re-runs the route after a login", async () => {
    setLocation("/search?q=foo");
    const { get, apiInit } = await boot({}, null);
    get.mockClear();
    document.dispatchEvent(new CustomEvent("fess:auth:login"));
    await settle();
    expect(apiInit).toHaveBeenCalledTimes(2);
    expect(searched(get)).toBe(true);
  });

  it("re-runs the route after a logout and forgets the remembered page size", async () => {
    setLocation("/search?q=foo");
    const { apiInit } = await boot({}, null);
    sessionStorage.setItem("fess.search.num", "50");
    document.dispatchEvent(new CustomEvent("fess:auth:logout", { detail: { redirecting: false } }));
    await settle();
    expect(apiInit).toHaveBeenCalledTimes(2);
    // codesearch pages 20 results at a time and remembers no page size.
    expect(sessionStorage.getItem("fess.search.num")).toBe(theme === "codesearch" ? "50" : null);
  });

  it("leaves for the identity provider's logout without fetching the config or re-gating", async () => {
    setLocation("/");
    const post = async () => ({ redirect_url: "https://idp.example.com/slo?x=1" });
    const { apiInit, redirect } = await boot(
      { login_required: true, features: { sso_enabled: true, login_link: "sso/" } }, { name: "alice" }, post);
    expect(redirect).not.toHaveBeenCalled();

    document.getElementById("logout-btn").click();
    await settle();

    expect(redirect).toHaveBeenCalledTimes(1);
    expect(redirect).toHaveBeenCalledWith("https://idp.example.com/slo?x=1", { replace: true });
    expect(apiInit).toHaveBeenCalledTimes(1);
  });

  it("asks for login again when a search reports that the session is gone", async () => {
    setLocation("/search?q=foo");
    await boot({ login_required: true }, { name: "alice" });
    expect(shownViews()).toEqual(["results-view"]);
    document.dispatchEvent(new CustomEvent("fess:auth:required"));
    await settle();
    expect(show).toHaveBeenCalledTimes(1);
    expect(document.getElementById("logout-btn")).toBeNull();
    expect(shownViews()).toEqual([]);
  });

  it("leaves for the top page after a logout when login is required, showing no view meanwhile", async () => {
    setLocation("/search?q=foo");
    const { apiInit, redirect } = await boot({ login_required: true }, { name: "alice" });
    expect(shownViews()).toEqual(["results-view"]);

    document.getElementById("logout-btn").click();
    await settle();

    expect(shownViews()).toEqual([]);
    expect(redirect).toHaveBeenCalledTimes(1);
    // Not the current URL: that would carry this search over to the next login.
    // Replacing the entry: Back must not return to the search of the user who logged out.
    expect(redirect).toHaveBeenCalledWith("./", { replace: true });
    // The new page fetches the config itself.
    expect(apiInit).toHaveBeenCalledTimes(1);
  });

  it("leaves for the top page after a logout when login is optional too", async () => {
    setLocation("/search?q=foo");
    const { get, apiInit, redirect } = await boot({}, { name: "alice" });
    get.mockClear();

    document.getElementById("logout-btn").click();
    await settle();

    expect(shownViews()).toEqual([]);
    expect(redirect).toHaveBeenCalledWith("./", { replace: true });
    expect(searched(get)).toBe(false);
    expect(apiInit).toHaveBeenCalledTimes(1);
  });

  it("shows no view, without loading the page again, for a logout the page itself made", async () => {
    setLocation("/search?q=foo");
    const { redirect } = await boot({ login_required: true }, { name: "alice" });
    expect(shownViews()).toEqual(["results-view"]);

    // auth.js ends the session itself here and keeps its own message in the login dialog.
    document.dispatchEvent(new CustomEvent("fess:auth:password-change-required"));
    await settle();

    expect(shownViews()).toEqual([]);
    expect(redirect).not.toHaveBeenCalled();
  });

  it("ignores a lost session when login is optional", async () => {
    setLocation("/search?q=foo");
    await boot({}, { name: "alice" });
    document.dispatchEvent(new CustomEvent("fess:auth:required"));
    await settle();
    expect(show).not.toHaveBeenCalled();
    expect(document.getElementById("logout-btn")).not.toBeNull();
  });
});

// helpdesk has no options drawer (its sort is a select in the results toolbar and the rest lives in
// the advanced search), so there are no drawer labels to carry; helpdesk.redesign.test.js covers its home search.
describe.each(themes.filter((t) => t !== "codesearch" && t !== "helpdesk"))("%s: home search", (theme) => {
  it("carries the drawer's labels into the first search", async () => {
    setLocation("/");
    app = await bootApp(theme, {
      features: { display_label_type: true },
      notifications: {},
      label_options: [{ value: "lblA", name: "Label A" }, { value: "lblB", name: "Label B" }],
    });
    document.getElementById("labelSearchOption").value = "lblA";
    document.getElementById("contentQuery").value = "hello";
    document.getElementById("home-search-form").dispatchEvent(new Event("submit", { cancelable: true }));

    const params = new URLSearchParams(location.search);
    expect(location.pathname).toBe("/search");
    expect(params.get("q")).toBe("hello");
    expect(params.getAll("fields.label")).toEqual(["lblA"]);
  });
});

// docsearch and filesearch keep a search history in localStorage, which outlives the session.
describe("search history kept in the browser", () => {
  const signedIn = (theme, config, search) => bootApp(theme, { features: {}, notifications: {}, ...config },
    { get: async (path, ...rest) => (path === "/search" && search ? search(...rest) : answerMe({ name: "alice" })(path)) });
  // The guest's list and each signed-in user's own, whatever their keys are.
  const stored = (base) => Object.keys(localStorage).filter((k) => k === base || k.startsWith(base + ":"))
    .flatMap((k) => JSON.parse(localStorage.getItem(k)));
  const logout = async () => {
    document.getElementById("logout-btn").click();
    await settle();
  };
  // A logout the page makes itself (a password change) keeps the page and runs the search again.
  const pageLogout = async () => {
    document.dispatchEvent(new CustomEvent("fess:auth:logout"));
    await settle();
  };

  it("docsearch: forgets recent and favorite searches on logout", async () => {
    localStorage.setItem("ds-recent", JSON.stringify(["salary"]));
    localStorage.setItem("ds-fav", JSON.stringify(["merger"]));
    setLocation("/");
    app = await signedIn("docsearch", {});

    await logout();

    expect(stored("ds-recent")).toEqual([]);
    expect(stored("ds-fav")).toEqual([]);
  });

  it("docsearch: keeps them for their user when the session ends by itself", async () => {
    localStorage.setItem("ds-fav", JSON.stringify(["merger"]));
    setLocation("/");
    app = await signedIn("docsearch", { login_required: true });

    document.dispatchEvent(new CustomEvent("fess:auth:required"));
    await settle();

    expect(stored("ds-fav")).toEqual(["merger"]);
  });

  it("filesearch: forgets recent searches on logout, also the one on screen", async () => {
    localStorage.setItem("filesearch.recent", JSON.stringify(["salary"]));
    setLocation("/search?q=merger");
    app = await signedIn("filesearch", {});
    // "salary" was stored for nobody in particular, so it went at alice's sign-in.
    expect(stored("filesearch.recent")).toEqual(["merger"]);

    app.get.mockClear();

    await logout();

    expect(app.redirect).toHaveBeenCalledWith("./", { replace: true });
    expect(app.get.mock.calls.some((c) => c[0] === "/search")).toBe(false);
    expect(stored("filesearch.recent")).toEqual([]);
  });

  it("filesearch: records that search when the guest asks again after its re-run failed", async () => {
    setLocation("/search?q=merger");
    let fail = false;
    app = await signedIn("filesearch", {}, async () => { if (fail) throw new Error("boom"); return {}; });
    fail = true;
    await pageLogout();

    fail = false;
    window.dispatchEvent(new PopStateEvent("popstate"));
    await settle();

    expect(stored("filesearch.recent")).toEqual(["merger"]);
  });

  it("filesearch: does not record the previous user's search when the next one logs in", async () => {
    setLocation("/search?q=merger");
    app = await signedIn("filesearch", {});
    await pageLogout();
    app.get.mockClear();

    document.dispatchEvent(new CustomEvent("fess:auth:login"));
    await settle();

    expect(app.get.mock.calls.some((c) => c[0] === "/search")).toBe(true);
    expect(stored("filesearch.recent")).toEqual([]);
  });

  it("filesearch: records the next user's own search when the guest had left the results before the login", async () => {
    setLocation("/search?q=merger");
    app = await signedIn("filesearch", {});
    await pageLogout();
    const visit = async (url) => {
      setLocation(url);
      window.dispatchEvent(new PopStateEvent("popstate"));
      await settle();
    };

    await visit("/");
    document.dispatchEvent(new CustomEvent("fess:auth:login"));
    await settle();
    await visit("/search?q=merger");

    expect(stored("filesearch.recent")).toEqual(["merger"]);
  });

  it("filesearch: an answer that arrives after the logout records nothing", async () => {
    setLocation("/search?q=merger");
    let answer;
    app = await signedIn("filesearch", { login_required: true }, () => new Promise((resolve) => { answer = resolve; }));

    await logout();
    answer({});
    await settle();

    expect(stored("filesearch.recent")).toEqual([]);
  });

  it("filesearch: nor does a search still waiting for the labels at the logout", async () => {
    setLocation("/search?q=merger");
    let answer;
    const me = answerMe({ name: "alice" });
    app = await bootApp("filesearch", { features: { display_label_type: true }, notifications: {}, login_required: true }, {
      get: (path) => (path === "/labels" && !answer ? new Promise((resolve) => { answer = resolve; }) : me(path)),
    });
    // The results are in; only the labels are still to come.
    expect(answer).toBeDefined();
    expect(stored("filesearch.recent")).toEqual([]);

    await logout();
    answer({ labels: [] });
    await settle();

    expect(stored("filesearch.recent")).toEqual([]);
  });

  it("filesearch: records the guest's next searches", async () => {
    setLocation("/search?q=merger");
    app = await signedIn("filesearch", {});
    await pageLogout();

    for (const q of ["budget", "merger"]) {
      setLocation(`/search?q=${q}`);
      window.dispatchEvent(new PopStateEvent("popstate"));
      await settle();
    }

    expect(stored("filesearch.recent")).toEqual(["merger", "budget"]);
  });
});
