// SPDX-License-Identifier: Apache-2.0
// What every theme's page does when auth.js finds that the signed-in user changed without a login
// or logout in this tab. The theme's real app.js, auth.js, search.js, chat.js, profile.js and
// router.js run against its shipped index.html (see helpers/loadShell.js).
//
// The triggers and guards of the check are in user-recheck.test.js.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { themes } from "./helpers/themes.js";
import { resetDom, setLocation } from "./helpers/dom.js";
import { jsonResponse, installFetch } from "./helpers/net.js";
import { bootApp, settle } from "./helpers/loadShell.js";

const ALICE = { user_id: "alice", name: "alice", editable: true };
const BOB = { user_id: "bob", name: "bob", editable: true };

const EMPTY_RESULT = { data: [], record_count: 0, page_number: 1, page_size: 10, page_count: 0 };

/** Who the server's session belongs to: a user, or null for a guest. */
let session;
/** Whether that session has to change its password before it may do anything else. */
let heldBack;
let app;
let modalShow;

const hidden = (id) => document.getElementById(id).hasAttribute("hidden");
const headerName = () => document.getElementById("user-name")?.textContent;
// By keyword: the top page of some themes has searches of its own. A search for one hit is not the
// result list but the folder tree of filesearch, which a new user loads again.
const searches = (q) => app.get.mock.calls
  .filter(([path, params]) => path === "/search" && params?.q === q && params.num !== 1).length;
/** The header's search box; codesearch names it differently. */
const headerQuery = () => (document.getElementById("query") || document.getElementById("query-input")).value;

const server = async (path) => {
  if (path === "/auth/me") {
    return session ? { authenticated: true, user: session, password_change_required: heldBack } : { authenticated: false };
  }
  if (path === "/search") return EMPTY_RESULT;
  return { csrf_token: "t" };
};

beforeEach(() => {
  resetDom();
  heldBack = false;
  sessionStorage.clear();
  localStorage.clear();
  window.scrollTo = () => {};
  Element.prototype.scrollIntoView = () => {};
  modalShow = vi.fn();
  vi.stubGlobal("bootstrap", { Modal: { getOrCreateInstance: () => ({ show: modalShow, hide() {} }) } });
});
afterEach(() => {
  app?.detach();
  app = null;
  vi.unstubAllGlobals();
  vi.resetModules();
  setLocation("/");
});

/** The notice shown in place of a page that needs a login; returns its button. */
function loginNotice() {
  const view = document.getElementById("error-view");
  expect(view.hasAttribute("hidden")).toBe(false);
  expect(view.querySelector('[role="status"]').textContent).toBe("flash.login_required");
  const button = view.querySelector("button");
  expect(button.textContent).toBe("auth.login");
  return button;
}

describe.each(themes)("%s: a change of the signed-in user found by a check", (theme) => {
  /** The page as alice opened it at `url`. */
  async function open(url, config = {}, impl = {}) {
    setLocation(url);
    session = ALICE;
    app = await bootApp(theme, { features: {}, notifications: {}, ...config }, { get: server, ...impl });
    await settle();
    app.get.mockClear();
    app.apiInit.mockClear();
  }

  /** `user` is signed in by now (null: nobody is); come back to this tab. */
  async function returnToTab(user) {
    session = user;
    window.dispatchEvent(new Event("focus"));
    await settle();
    await settle();
  }

  const SSO = { features: { sso_enabled: true, login_link: "sso/" } };

  it("asks who is signed in when a search is answered", async () => {
    // The session changes while the page is loading its results.
    await open("/search?q=report", {}, {
      get: async (path) => {
        const answer = await server(path);
        if (path === "/search") session = BOB;
        return answer;
      },
    });

    expect(headerName()).toBe("bob");
  });

  it("drops the previous user's conversation and fetches the new user's config", async () => {
    const streams = [];
    const sseStream = (path, body, onEvent) => {
      streams.push({ body, onEvent });
      return { abort() {} };
    };
    await open("/chat", { features: { rag_chat_enabled: true } }, { api: { sseStream } });
    const view = document.getElementById("chat-view");
    const say = (text) => {
      const field = view.querySelector("textarea");
      field.value = text;
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    };
    say("alice's question");
    streams[0].onEvent({ type: "done", data: { session_id: "sess-alice" } });

    await returnToTab(BOB);

    expect(headerName()).toBe("bob");
    expect(app.apiInit).toHaveBeenCalledTimes(1);
    expect(view.textContent).not.toContain("alice's question");
    say("bob's question");
    expect("session_id" in streams[1].body).toBe(false);
  });

  it("shows the page of the user a refused chat question finds, and sends nothing again", async () => {
    let refuse;
    const sseStream = vi.fn((path, body, onEvent, onError) => {
      refuse = onError;
      return { abort() {} };
    });
    await open("/chat", { features: { rag_chat_enabled: true } }, { api: { sseStream } });
    const view = document.getElementById("chat-view");
    const field = view.querySelector("textarea");
    field.value = "alice's question";
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    session = BOB;

    // The server refuses the token alice's page holds.
    refuse({ httpStatus: 403, code: "forbidden" });
    await settle();
    await settle();

    expect(headerName()).toBe("bob");
    expect(view.textContent).not.toContain("alice's question");
    expect(sseStream).toHaveBeenCalledTimes(1);
  });

  // codesearch does not remember the page size.
  if (theme !== "codesearch") {
    it("forgets the previous user's page size", async () => {
      await open("/search?q=report&num=50");
      expect(Object.values(sessionStorage)).toContain("50");
      const removed = vi.spyOn(Storage.prototype, "removeItem");

      await returnToTab(BOB);

      expect(removed.mock.calls.some(([key]) => /num/i.test(key))).toBe(true);
      removed.mockRestore();
    });
  }

  it("fetches the config and runs the search once for another user", async () => {
    await open("/search?q=report");

    await returnToTab(BOB);

    expect(app.apiInit).toHaveBeenCalledTimes(1);
    expect(searches("report")).toBe(1);
  });

  if (theme === "docsearch") {
    // On a page with no keyword the palette opens on the list of searches.
    /** Keep `q` as a search of whoever is signed in, and open the palette, which lists it. */
    async function openPaletteWith(q) {
      // The instance app.js runs: the modules have not been reset since it was imported.
      const palette = await import("../themes/docsearch/assets/palette.js");
      palette.toggleFavorite(q);
      document.getElementById("palette-trigger").click();
      expect(document.getElementById("palette-empty").textContent).toContain(q);
    }

    const expectPaletteDropped = () => {
      expect(hidden("palette")).toBe(true);
      expect(document.getElementById("palette-empty").textContent).toBe("");
      expect(document.body.style.overflow).toBe("");
    };

    it.each([["another user is", BOB], ["nobody is", null]])(
      "closes an open palette and drops its list when %s signed in", async (_, next) => {
        await open("/");
        await openPaletteWith("alice's merger");

        await returnToTab(next);

        expectPaletteDropped();
      });

    it("does not leave a guest's list on screen for the user who signs in", async () => {
      await open("/");
      await returnToTab(null);
      await openPaletteWith("guest query");

      await returnToTab(BOB);

      expect(headerName()).toBe("bob");
      expectPaletteDropped();
    });

    it("closes an open palette when the session is ended for a changed password", async () => {
      await open("/");
      await openPaletteWith("alice's merger");

      document.dispatchEvent(new CustomEvent("fess:auth:ended"));
      await settle();

      expectPaletteDropped();
    });
  }

  if (theme === "filesearch") {
    it("does not record the previous user's search as the new user's", async () => {
      await open("/search?q=secret");
      const recent = () => Object.keys(localStorage).filter((k) => k.startsWith("filesearch.recent"))
        .flatMap((k) => JSON.parse(localStorage.getItem(k)));
      expect(recent()).toEqual(["secret"]);

      await returnToTab(BOB);

      expect(searches("secret")).toBe(1);
      expect(recent()).toEqual([]);
    });
  }

  it("runs the search again, for a guest, after a session that ended", async () => {
    await open("/search?q=report");

    await returnToTab(null);

    expect(headerName()).toBeUndefined();
    expect(location.search).toBe("?q=report");
    expect(searches("report")).toBe(1);
    expect(app.redirect).not.toHaveBeenCalled();
  });

  it("leaves the previous user's search after a logout from their menu in another tab", async () => {
    await open("/search?q=secret");
    const router = await import(`../themes/${theme}/assets/router.js`);
    router.markLogout();

    await returnToTab(BOB);

    expect(headerName()).toBe("bob");
    expect(location.pathname + location.search).toBe("/");
    expect(searches("secret")).toBe(0);
    expect(hidden("results-view")).toBe(true);
    expect(app.redirect).not.toHaveBeenCalled();
  });

  // The box keeps the focus after a search, and gets it back with the window.
  it.each([
    ["the next user's page", BOB, {}],
    ["a page that shows nothing", null, { login_required: true, ...SSO }],
  ])("empties the focused search box for %s", async (_name, user, config) => {
    await open("/search?q=secret", config);
    const box = document.getElementById("query") || document.getElementById("query-input");
    box.focus();
    const router = await import(`../themes/${theme}/assets/router.js`);
    router.markLogout();

    await returnToTab(user);

    expect(headerQuery()).toBe("");
  });

  it.each([
    ["shown", "sso/"],
    ["disabled", false],
  ])("does not leave for the identity provider from a page that requires login, and offers the login (login link %s)", async (_name, link) => {
    // With a message bundle, the tab title shows what was searched for.
    installFetch(async () => jsonResponse({ "page.title": "Search", "page.search_title": "{0} - Search" }));
    await open("/search?q=secret", { login_required: true, features: { sso_enabled: true, login_link: link } },
      { realI18n: true });
    expect(hidden("results-view")).toBe(false);
    expect(headerQuery()).toBe("secret");
    expect(document.title).toContain("secret");

    await returnToTab(null);

    expect(app.redirect).not.toHaveBeenCalled();
    expect(hidden("results-view")).toBe(true);
    expect(headerQuery()).toBe("");
    expect(searches("secret")).toBe(0);
    expect(document.getElementById("login-btn")?.getAttribute("href")).toBe(link || undefined);
    // Neither does the tab title name what was searched for.
    expect(document.title).not.toContain("secret");
    loginNotice().click();
    expect(app.redirect).toHaveBeenCalledWith("sso/?q=secret");

    // The user signs in again in another tab: the page comes back.
    await returnToTab(ALICE);
    expect(hidden("error-view")).toBe(true);
    expect(hidden("results-view")).toBe(false);
    expect(searches("secret")).toBe(1);
  });

  it("only drops the previous user's page while another user's session has to change its password", async () => {
    await open("/search?q=secret");
    heldBack = true;

    await returnToTab(BOB);

    expect(headerName()).toBeUndefined();
    expect(hidden("results-view")).toBe(true);
    expect(headerQuery()).toBe("");
    loginNotice();
    // Nothing that the server would refuse, and no logout: that would end the session.
    const asked = app.get.mock.calls.map(([path]) => path);
    expect(asked.filter((path) => path !== "/auth/me" && path !== "/ui/config")).toEqual([]);
    expect(app.post).not.toHaveBeenCalled();

    // The password is changed in the other tab: the page takes bob on.
    heldBack = false;
    await returnToTab(BOB);
    expect(headerName()).toBe("bob");
    expect(hidden("results-view")).toBe(false);
    expect(searches("secret")).toBe(1);
  });

  it("drops the previous user's conversation then too", async () => {
    let answered;
    const sseStream = (path, body, onEvent) => {
      answered = onEvent;
      return { abort() {} };
    };
    await open("/chat", { features: { rag_chat_enabled: true } }, { api: { sseStream } });
    const view = document.getElementById("chat-view");
    const field = view.querySelector("textarea");
    field.value = "alice's question";
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    answered({ type: "done", data: { session_id: "sess-alice" } });
    heldBack = true;

    await returnToTab(BOB);

    expect(hidden("chat-view")).toBe(true);
    expect(view.textContent).not.toContain("alice's question");
    loginNotice();
  });

  it("gates as before after a logout made in this tab on a page that requires login", async () => {
    await open("/search?q=secret", { login_required: true, ...SSO });
    const auth = await import(`../themes/${theme}/assets/auth.js`);
    session = null;

    await auth.endSession();
    document.dispatchEvent(new CustomEvent("fess:auth:logout"));
    await settle();

    expect(app.redirect).toHaveBeenCalledWith("sso/?q=secret");
  });

  it("runs the search again for a guest where login is optional, with SSO too", async () => {
    await open("/search?q=report", SSO);

    await returnToTab(null);

    expect(hidden("results-view")).toBe(false);
    expect(searches("report")).toBe(1);
  });

  it("keeps showing a page that needs no login, where the others require one", async () => {
    await open("/help", { login_required: true, ...SSO });

    await returnToTab(null);

    expect(hidden("help-view")).toBe(false);
    expect(app.redirect).not.toHaveBeenCalled();
  });

  it("does not leave for the identity provider from the profile page", async () => {
    await open("/profile", SSO);
    expect(document.getElementById("password-form")).not.toBeNull();

    await returnToTab(null);

    expect(app.redirect).not.toHaveBeenCalled();
    expect(document.getElementById("password-form")).toBeNull();
    expect(hidden("profile-view")).toBe(true);
    loginNotice().click();
    expect(app.redirect).toHaveBeenCalledWith("sso/");
  });

  it("asks for a login in the dialog where login is required without SSO", async () => {
    await open("/search?q=secret", { login_required: true });

    await returnToTab(null);

    expect(modalShow).toHaveBeenCalledTimes(1);
    expect(app.redirect).not.toHaveBeenCalled();
    expect(hidden("results-view")).toBe(true);
  });
});
