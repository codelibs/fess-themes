// SPDX-License-Identifier: Apache-2.0
// helpdesk: the page shell a keyboard or screen-reader user meets.
//
//   1. There is no options drawer: sort is a select in the results toolbar, and page size,
//      language and location are in the advanced search, linked under the search box.
//   2. "/" focuses the search box, as the Help page says.
//   3. Every route names itself in document.title, not only the search route.
//   4. The header search button has an accessible name.
//
// The theme's real index.html, styles.css, compat.js, app.js, router.js, search.js and i18n.js
// (loading the real English bundle) run together; api.js is a double.

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { modulePath } from "./helpers/themes.js";
import { resetDom, setLocation } from "./helpers/dom.js";
import { bootApp, settle } from "./helpers/loadShell.js";
import { SAMPLE_DOCS, makeSearchEnv } from "./helpers/searchFlow.js";

const THEME = "helpdesk";
const $ = (id) => document.getElementById(id);

const ENGLISH = JSON.parse(readFileSync(
  join(dirname(dirname(modulePath(THEME, "app.js"))), "i18n", "messages.en.json"), "utf8"));

/** fetch for the real i18n.js and help.js: the English bundle, an empty help page. */
const fetchBundles = async (url) => {
  const u = String(url);
  if (u.includes("/i18n/")) return { ok: true, json: async () => ENGLISH };
  if (u.includes("/help/")) return { ok: true, json: async () => ({ sections: [] }) };
  return { ok: false, status: 404, json: async () => ({}) };
};

const CFG = {
  features: {},
  notifications: {},
  label_options: [{ value: "lblA", name: "Label A" }],
};

/** api.get: a guest, a search that finds two answers, nothing else. */
const answer = async (path) => {
  if (path === "/auth/me") return { authenticated: false };
  if (path === "/search") return makeSearchEnv(SAMPLE_DOCS);
  return {};
};

let app;

beforeAll(() => {
  // compat.js is a classic script that defines window.bootstrap and the click listener of the
  // declarative toggles; run it once in this window.
  window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
  (0, eval)(readFileSync(modulePath(THEME, "compat.js"), "utf8"));
  // jsdom has no Element.checkVisibility(), which app.js isRendered() asks the browser: say an
  // element is shown unless it or an ancestor is display:none, or it is visibility:hidden.
  Element.prototype.checkVisibility = function () {
    if (getComputedStyle(this).visibility === "hidden") return false;
    for (let n = this; n; n = n.parentElement) {
      if (getComputedStyle(n).display === "none" || n.hasAttribute("hidden")) return false;
    }
    return true;
  };
});

async function boot(url) {
  resetDom();
  document.head.innerHTML = "";
  const style = document.createElement("style");
  style.textContent = readFileSync(modulePath(THEME, "styles.css"), "utf8");
  document.head.appendChild(style);
  window.scrollTo = () => {};
  sessionStorage.clear();
  vi.stubGlobal("fetch", fetchBundles);
  setLocation(url);
  app = await bootApp(THEME, CFG, { get: answer, realI18n: true });
  await settle();
  return app;
}

/** Client-side navigation, as a click on an in-app link does it. */
async function goTo(path) {
  history.pushState(null, "", path);
  window.dispatchEvent(new PopStateEvent("popstate"));
  await settle();
}

afterEach(() => {
  if (app) app.detach();
  app = undefined;
  vi.unstubAllGlobals();
  vi.resetModules();
  setLocation("/");
});

const visibility = (el) => window.getComputedStyle(el).visibility;
const key = (name, target = document.body, init = {}) => {
  const ev = new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(ev);
  return ev;
};

describe("helpdesk: the options are not in a drawer any more", () => {
  beforeEach(() => boot("/help"));

  it("has no options drawer, no options button, and keeps the search box and its button reachable", () => {
    expect($("searchOptions")).toBeNull();
    expect($("searchOptionsButton")).toBeNull();
    expect($("options-bar")).toBeNull();
    for (const id of ["query", "searchButton"]) expect(visibility($(id))).toBe("visible");
  });

  it("links the advanced search under the search box, which is where page size, language and location went", () => {
    const link = $("advance-link");
    expect(link.textContent.trim()).toBe("Advanced Search");
    expect(link.getAttribute("href")).toBe("search/advance");
    expect(link.closest("#search-band")).not.toBeNull();
  });

  it("has the sort select in the results toolbar, beside the count", () => {
    const sort = $("sortSearchOption");
    expect(sort.tagName).toBe("SELECT");
    expect(sort.closest("#subheader")).toBe($("results-status").closest("#subheader"));
    expect(document.querySelector('label[for="sortSearchOption"]').textContent.trim()).toBe("Sort by");
  });
});

describe("helpdesk: the / shortcut", () => {
  it("focuses the header search box where it is shown", async () => {
    await boot("/help");
    const ev = key("/");
    expect(ev.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe($("query"));
  });

  it("focuses the home search box, where the header box is hidden", async () => {
    await boot("/");
    const ev = key("/");
    expect(ev.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe($("contentQuery"));
  });

  it("does not take the key typed into a field", async () => {
    await boot("/help");
    $("query").focus();
    const ev = key("/", $("query"));
    expect(ev.defaultPrevented).toBe(false);
  });

  it("does not take a key with Ctrl, Meta or Alt", async () => {
    await boot("/help");
    const focused = document.activeElement; // the view root, where showView() put the focus
    for (const modifier of ["ctrlKey", "metaKey", "altKey"]) {
      const ev = key("/", document.body, { [modifier]: true });
      expect(ev.defaultPrevented).toBe(false);
    }
    expect(document.activeElement).toBe(focused);
    expect(document.activeElement).not.toBe($("query"));
  });

  it("takes it with Shift, which is how some keyboard layouts type a slash", async () => {
    await boot("/help");
    expect(key("/", document.body, { shiftKey: true }).defaultPrevented).toBe(true);
  });

  it("does not take the key of an IME conversion", async () => {
    await boot("/help");
    expect(key("/", document.body, { isComposing: true }).defaultPrevented).toBe(false);
  });

  it("leaves the key alone while the filter panel is open", async () => {
    await boot("/help");
    $("facetOffcanvas").classList.add("show");
    expect(key("/").defaultPrevented).toBe(false);
  });

  it("leaves the key alone on a page with no search box", async () => {
    await boot("/search/advance");
    expect(key("/").defaultPrevented).toBe(false);
  });
});

describe("helpdesk: the tab title names every page", () => {
  it("is the site title on the home page", async () => {
    await boot("/");
    expect(document.title).toBe("Fess Search");
  });

  it("is the query on a search", async () => {
    await boot("/search?q=password+reset");
    expect(document.title).toBe("password reset - Fess");
  });

  it("is the category's name on a category browse, which has no query", async () => {
    await boot("/search?q=&fields.label=lblA");
    expect(document.title).toBe("Label A - Fess");
  });

  it("changes from the search's to the Help page's when the visitor opens Help", async () => {
    await boot("/search?q=password+reset");
    await goTo("/help");
    expect(document.title).toBe("Help - Fess");
  });

  it("changes to the advanced search page's", async () => {
    await boot("/search?q=password+reset");
    await goTo("/search/advance");
    expect(document.title).toBe("Advanced Search - Fess");
  });

  it("changes to the password page's and the cache page's", async () => {
    await boot("/search?q=password+reset");
    await goTo("/profile");
    expect(document.title).toBe("Change Password - Fess");
    await goTo("/cache/?docId=d1");
    expect(document.title).toBe("Cached page - Fess");
  });

  it("changes to the chat page's, which the bundle gives as a whole title", async () => {
    await boot("/search?q=password+reset");
    await goTo("/chat");
    expect(document.title).toBe("Chat");
  });

  it("changes to the error the error page shows", async () => {
    await boot("/search?q=password+reset");
    await goTo("/error/404");
    expect($("error-view").querySelector(".error-title").textContent).toBe("Page Not Found.");
    expect(document.title).toBe("Page Not Found. - Fess");
  });

  it("changes to the error the unknown-address page shows", async () => {
    await boot("/search?q=password+reset");
    await goTo("/no/such/page");
    const shown = $("error-view").querySelector(".error-title").textContent;
    expect(shown).not.toBe("");
    expect(document.title).toBe(shown + " - Fess");
  });

  it("returns to the site title when the visitor goes home", async () => {
    await boot("/search?q=password+reset");
    await goTo("/");
    expect(document.title).toBe("Fess Search");
  });
});

describe("helpdesk: the header search button", () => {
  it("has an accessible name, in the visitor's language", async () => {
    await boot("/help");
    // The button says what it does in visible text (the same words are its accessible name);
    // its icon, when it has one, is decoration.
    expect($("searchButton").textContent.trim()).toBe("Search");
    $("searchButton").querySelectorAll("i").forEach((i) => expect(i.getAttribute("aria-hidden")).toBe("true"));
  });
});
