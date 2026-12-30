// SPDX-License-Identifier: Apache-2.0
// What is left of a user once they are gone. The page is never reloaded and its views are only
// hidden, so whatever they hold stays readable in the developer tools unless it is taken out.
//
// Each theme's real app.js, auth.js, search.js, chat.js, profile.js, cache.js and router.js run
// against its shipped index.html (see helpers/loadShell.js). Everything that belongs to alice
// carries the marker "zzalice".

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { themes } from "./helpers/themes.js";
import { resetDom, setLocation } from "./helpers/dom.js";
import { jsonResponse, installFetch } from "./helpers/net.js";
import { bootApp, settle } from "./helpers/loadShell.js";

const ALICE = { user_id: "zzalice", name: "zzalice-name", editable: true };
const BOB = { user_id: "bob", name: "bob", editable: true };

/** Who the server's session belongs to: a user, or null for a guest. */
let session;
/** The /ui/config the page holds: the one of the session at the last api.init(). */
let config;
/** Requests answered by the test instead of at once: path prefix -> the pending answers. */
let held;
let app;
/** api.init(): each user has a config of their own. */
let fetchConfig;

const byId = (id) => document.getElementById(id);
const hidden = (id) => byId(id).hasAttribute("hidden");
const who = () => (session?.user_id === ALICE.user_id ? "zzalice" : session?.user_id || "guest");
const isAlice = () => who() === "zzalice";
/** The header's search box; codesearch names it differently. */
const queryBox = () => byId("query") || byId("query-input");

function configOf() {
  const alice = isAlice();
  return {
    features: {
      popular_word: true, user_favorite: true, rag_chat_enabled: true, thumbnail_enabled: true,
      ai_summary_enabled: true, login_link: true, display_label_type: true,
    },
    notifications: {},
    label_options: alice ? [{ value: "lbl", name: "zzalice-label" }] : [],
    default_label_values: [],
    num_options: [10, 20],
    sort_options: [],
    lang_options: [],
    facet_views: [],
    result_link_schemes: ["https", "smb"],
    theme_settings: {},
  };
}

/** A /search answer for whoever holds the session. */
function searchEnv() {
  const user = who();
  const url = "https://ex.com/" + user + "/" + user + "-file.txt";
  const facet = (name, value) => ({ name, result: [{ value, count: 1 }] });
  return {
    query_id: user + "-qid",
    requested_time: 1,
    record_count: 1,
    record_count_relation: "EQUAL_TO",
    start_record_number: 1,
    end_record_number: 1,
    page_size: 10,
    page_count: 2,
    page_number: 1,
    page_numbers: ["1", "2"],
    next_page: true,
    data: [{
      doc_id: user + "-doc",
      title: user + "-title",
      content_title: user + "-title",
      content_description: user + "-snippet",
      url,
      url_link: url,
      site: user + "-site",
      host: user + "-host",
      filename: user + "-file.txt",
      mimetype: "text/plain",
      filetype: "txt",
      digest: user + "-digest",
      has_cache: "true",
      content_length: 10,
    }],
    facet_field: isAlice()
      ? [facet("label", "lbl"), facet("host", "zzalice-host"), facet("url", url), facet("filetype", "txt"),
        facet("repository", "zzalice-repo")]
      : [],
    facet_query: [],
  };
}

function answer(path) {
  const alice = isAlice();
  if (path === "/auth/me") return session ? { authenticated: true, user: session } : { authenticated: false };
  if (path === "/search") return searchEnv();
  if (path === "/labels") return { labels: alice ? [{ value: "lbl", label: "zzalice-label" }] : [] };
  if (path === "/related-queries") return { queries: alice ? ["zzalice-related"] : [] };
  if (path === "/related-content") return { content: alice ? "<p>zzalice-content</p>" : "" };
  if (path === "/popular-words") return { popular_words: alice ? ["zzalice-word"] : [] };
  if (path === "/suggest-words") return { suggest_words: alice ? [{ text: "zzalice-suggest" }] : [] };
  if (path === "/favorites") return { data: alice ? [{ doc_id: "zzalice-doc" }] : [], doc_ids: [] };
  if (path.startsWith("/cache/")) {
    return { doc_id: "d1", url: "https://ex.com/zzalice", content: "<html><body>zzalice-cached</body></html>" };
  }
  return { csrf_token: "t" };
}

/** Hold the requests for `path` until release(); each keeps the answer of the session that made it. */
function hold(path) {
  held[path] = [];
  return {
    release: async () => {
      held[path].forEach((send) => send());
      delete held[path];
      await settle();
    },
  };
}

const get = (path) => {
  const env = answer(path);
  const prefix = Object.keys(held).find((p) => path.startsWith(p));
  if (!prefix) return Promise.resolve(env);
  return new Promise((resolve) => held[prefix].push(() => resolve(env)));
};

/** Answers the chat and the AI summary (helpdesk) with words of whoever asks. */
const sseStream = (path, body, onEvent) => {
  const user = who();
  queueMicrotask(() => {
    onEvent({ type: "chunk", data: { content: user + "-reply", text: user + "-reply" } });
    onEvent({ type: "done", data: { session_id: user + "-session" } });
  });
  return { abort() {} };
};

beforeEach(() => {
  resetDom();
  held = {};
  config = {};
  fetchConfig = vi.fn(async () => { Object.assign(config, configOf()); });
  sessionStorage.clear();
  localStorage.clear();
  window.scrollTo = () => {};
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal("bootstrap", { Modal: { getOrCreateInstance: () => ({ show() {}, hide() {} }) } });
  installFetch(async () => jsonResponse({ "page.title": "Fess", "page.search_title": "{0} - Fess" }));
});
afterEach(() => {
  app?.detach();
  app = null;
  vi.unstubAllGlobals();
  vi.resetModules();
  setLocation("/");
});

/** Everything of alice's that is still in the page, each with the element that holds it. */
function leftovers() {
  const found = [];
  const where = (el) => {
    const owner = el.closest("[id]");
    return el.localName + "." + el.className + " in #" + (owner ? owner.id : "body");
  };
  for (const el of document.body.querySelectorAll("*")) {
    for (const attr of el.attributes) {
      if (attr.value.includes("zzalice")) found.push(attr.name + " of " + where(el) + ": " + attr.value.slice(0, 80));
    }
    for (const node of el.childNodes) {
      if (node.nodeType === 3 && node.textContent.includes("zzalice")) found.push("text of " + where(el));
    }
    if ("value" in el && typeof el.value === "string" && el.value.includes("zzalice")) found.push("value of " + where(el));
  }
  if (document.title.includes("zzalice")) found.push("title: " + document.title);
  return found;
}

describe.each(themes)("%s: the previous user's data once the signed-in user has changed", (theme) => {
  /** The page as alice opened it at `url`. */
  async function open(url) {
    setLocation(url);
    session = ALICE;
    config = configOf();
    app = await bootApp(theme, config, {
      get,
      realI18n: true,
      api: {
        sseStream,
        init: fetchConfig,
      },
    });
    await settle();
    await settle();
  }

  /** Go to `url` as the address bar or the back button would. */
  async function go(url) {
    history.pushState(null, "", url);
    window.dispatchEvent(new PopStateEvent("popstate"));
    await settle();
    await settle();
  }

  /** `user` is signed in by now (null: nobody is); come back to this tab. */
  async function returnToTab(user) {
    session = user;
    window.dispatchEvent(new Event("focus"));
    await settle();
    await settle();
  }

  /** Leave something of alice's behind in every view. */
  async function useThePage() {
    await open("/");
    await go("/search?q=zzalice-query");
    expect(byId("results").textContent).toContain("zzalice");
    // What a result opens beside or over the list: a preview, a lightbox.
    byId("results").querySelector(".fs-row, .mosaic-card, [data-rank]")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await settle();
    // A favorite, which intraportal also lists on its top page.
    app.post.mockImplementation(async (path) => (path.endsWith("/favorite") ? { favorite: true, count: 1 } : {}));
    byId("results").querySelector(".favorite-btn")?.click();
    await settle();
    await go("/cache/?docId=d1");
    expect(byId("cache-view").querySelector("iframe").srcdoc).toContain("zzalice-cached");
    await go("/search/advance");
    await go("/chat");
    const field = byId("chat-view").querySelector("textarea");
    field.value = "zzalice-question";
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await settle();
    await go("/");
    await go("/search?q=zzalice-query");
  }

  it("is gone after a logout from their menu in another tab", async () => {
    await useThePage();
    await go("/help");
    expect(leftovers()).not.toEqual([]);

    await returnToTab(null);

    expect(byId("results").innerHTML).toBe("");
    expect(queryBox().value).toBe("");
    expect(leftovers()).toEqual([]);
  });

  it("is gone when another user has taken over", async () => {
    await useThePage();
    await go("/help");

    await returnToTab(BOB);

    expect(leftovers()).toEqual([]);
  });

  it("is gone from the hidden views of a session that ended, and the search runs again", async () => {
    await useThePage();
    await go("/search?q=report");

    await returnToTab(null);

    // The conditions stay: the address still has them and the guest's search runs from it.
    expect(location.search).toBe("?q=report");
    expect(queryBox().value).toBe("report");
    expect(byId("results").textContent).toContain("guest");
    expect(byId("cache-view").innerHTML).toBe("");
    expect(leftovers()).toEqual([]);
  });

  it("is gone from the top page of a session that ended there", async () => {
    await useThePage();
    await go("/");

    await returnToTab(null);

    expect(hidden("home-view")).toBe(false);
    expect(leftovers()).toEqual([]);
  });

  it("does not come back with a cached copy that answers late", async () => {
    await open("/help");
    const cache = hold("/cache/");
    await go("/cache/?docId=d1");
    await go("/help");

    await returnToTab(null);
    await cache.release();

    expect(leftovers()).toEqual([]);
  });

  it("does not come back with popular words that answer late", async () => {
    await open("/help");
    const words = hold("/popular-words");
    await go("/");
    await go("/help");

    await returnToTab(null);
    await words.release();

    expect(leftovers()).toEqual([]);
  });

  it("does not name the previous user's label on a filter of the search that runs again", async () => {
    await open("/search?q=report&fields.label=lbl");

    await returnToTab(null);

    expect(location.search).toContain("fields.label=lbl");
    expect(leftovers()).toEqual([]);
  });

  // The top page loads label tiles and lists of documents, and the results view its hits.
  it.each([["/", "/labels"], ["/", "/search"], ["/search?q=zzalice-query", "/search"]])(
    "does not come back with what %s asked of %s and got late", async (page, path) => {
      await open("/help");
      const answers = hold(path);
      await go(page);
      await go("/help");

      await returnToTab(null);
      await answers.release();

      expect(leftovers()).toEqual([]);
    });

  it("is gone after a password change ended the session, the profile page staying as it is", async () => {
    await useThePage();
    await go("/profile");
    // The instance app.js runs: the modules have not been reset since it was imported.
    const auth = await import("../themes/" + theme + "/assets/auth.js");

    session = null;
    await auth.endSession();
    await settle();

    expect(byId("profile-view").querySelector("form")).not.toBeNull();
    expect(byId("results").innerHTML).toBe("");
    expect(byId("cache-view").innerHTML).toBe("");
    // The profile page itself names alice until it is left.
    expect(leftovers().filter((item) => !item.includes("#profile-view"))).toEqual([]);

    // The guest closes the login dialog and goes on: nothing is drawn again from what alice's page held.
    await go("/");
    await go("/search?q=report");
    expect(leftovers()).toEqual([]);
  });

  // /chat is built again for the guest as soon as the session ends, before the guest's config is here.
  it.each([["is fetched", false], ["cannot be fetched", true]])(
    "does not offer the previous user's labels on /chat when the guest's config %s", async (_, fails) => {
      await open("/chat");
      expect(byId("chat-view").textContent).toContain("zzalice-label");
      // The instance app.js runs: the modules have not been reset since it was imported.
      const auth = await import("../themes/" + theme + "/assets/auth.js");

      session = null;
      if (fails) fetchConfig.mockImplementationOnce(async () => { throw new Error("offline"); });
      fetchConfig.mockClear();
      const ended = auth.endSession();
      // Right away, while the config is still on its way.
      expect(leftovers()).toEqual([]);
      await ended;
      await settle();
      expect(fetchConfig).toHaveBeenCalledTimes(1);

      // Nor is anything drawn from them on the next visit.
      await go("/help");
      await go("/chat");
      expect(leftovers()).toEqual([]);
    });

  it("is gone when somebody else signs in over a session that ended under the page", async () => {
    await useThePage();
    await go("/help");
    // The session has ended without the page noticing, and the next user signs in in its dialog.
    session = BOB;
    app.post.mockImplementation(async (path) => (path === "/auth/login" ? { user: BOB, csrf_token: "t2" } : {}));
    byId("login-modal").dispatchEvent(new Event("show.bs.modal"));
    byId("login-username").value = "bob";
    byId("login-password").value = "secret";

    byId("login-form").dispatchEvent(new Event("submit", { cancelable: true }));
    await settle();
    await settle();

    expect(byId("user-name").textContent).toBe("bob");
    expect(leftovers()).toEqual([]);
  });
});
