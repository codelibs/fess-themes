// SPDX-License-Identifier: Apache-2.0
// docsearch: where the keyboard focus is after a view is shown.
//
// showView() moves the focus to the view's first heading (or the view) so a screen reader announces
// the new view after a client-side navigation. It also did that on the page load itself: /search?q=...
// opened by its address had the focus on the hidden "Search results" heading and /help on the help
// section, so the first Tab went to the first control after them and the skip link was 34 stops away.
// A page opened by its address now leaves the focus where the browser puts it (the document), and only
// an in-app navigation moves it. The home page keeps focusing its search box (index.jsp parity).
//
// The theme's real index.html, compat.js, app.js, router.js, search.js and i18n.js (loading the real
// English bundle) run together; api.js is a double.

import { describe, it, expect, beforeAll, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { modulePath } from "./helpers/themes.js";
import { resetDom, setLocation } from "./helpers/dom.js";
import { bootApp, settle } from "./helpers/loadShell.js";
import { SAMPLE_DOCS, makeSearchEnv } from "./helpers/searchFlow.js";

const THEME = "docsearch";

const ENGLISH = JSON.parse(readFileSync(
  join(dirname(dirname(modulePath(THEME, "app.js"))), "i18n", "messages.en.json"), "utf8"));

/** fetch for the real i18n.js and help.js: the English bundle, an empty help page. */
const fetchBundles = async (url) => {
  const u = String(url);
  if (u.includes("/i18n/")) return { ok: true, json: async () => ENGLISH };
  if (u.includes("/help/")) return { ok: true, json: async () => ({ sections: [] }) };
  return { ok: false, status: 404, json: async () => ({}) };
};

/** api.get: a guest, a search that finds two documents, nothing else. */
const answer = async (path) => {
  if (path === "/auth/me") return { authenticated: false };
  if (path === "/search") return makeSearchEnv(SAMPLE_DOCS);
  return {};
};

let app;

beforeAll(() => {
  // compat.js is a classic script that defines window.bootstrap; run it once in this window.
  window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
  (0, eval)(readFileSync(modulePath(THEME, "compat.js"), "utf8"));
});

async function boot(url) {
  resetDom();
  document.head.innerHTML = "";
  window.scrollTo = () => {};
  sessionStorage.clear();
  localStorage.clear();
  vi.stubGlobal("fetch", fetchBundles);
  setLocation(url);
  app = await bootApp(THEME, { features: {}, notifications: {} }, { get: answer, realI18n: true });
  await settle();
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

describe("docsearch: a page opened by its address keeps the focus on the document", () => {
  it.each(["/search?q=password+reset", "/help", "/advance", "/error/notfound"])("%s", async (url) => {
    await boot(url);
    expect(document.activeElement).toBe(document.body);
  });

  it("the home page still focuses its search box", async () => {
    await boot("/");
    expect(document.activeElement.id).toBe("contentQuery");
  });
});

describe("docsearch: an in-app navigation moves the focus into the new view", () => {
  it("to the results heading when a search page is opened from Help", async () => {
    await boot("/help");
    await goTo("/search?q=password+reset");
    expect(document.activeElement.id).toBe("results-heading");
  });

  it("into the help view when Help is opened from a search", async () => {
    await boot("/search?q=password+reset");
    await goTo("/help");
    expect(document.getElementById("help-view").contains(document.activeElement)).toBe(true);
  });

  it("into the advanced search view", async () => {
    await boot("/help");
    await goTo("/advance");
    expect(document.getElementById("advance-view").contains(document.activeElement)).toBe(true);
  });
});
