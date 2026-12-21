// SPDX-License-Identifier: Apache-2.0
// IntraPortal's home view against the theme's real index.html: the tiles and the notices of assets/portal.json,
// the ranked popular words, the favorites kept in the browser - and the promise that a file that is missing or
// broken leaves the search working. Every text of the file reaches the page through textContent.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { resetDom, setLocation } from "./helpers/dom.js";
import { mountIndexBody } from "./helpers/themes.js";
import { bootApp } from "./helpers/loadShell.js";

const THEME = "intraportal";
const asset = (name) => `../themes/${THEME}/assets/${name}`;

const FILE = {
  title: { en: "Acme portal", ja: "社内ポータル" },
  links: [
    { title: "Work", items: [
      { title: "Policies", url: "search?q=policy", icon: "book", description: "Rules and policies" },
      { title: "Wiki", url: "https://wiki.example/", icon: "link" },
      { title: "Evil", url: "javascript:alert(1)" },
      { title: '<img src=x onerror="window.__xss=1">', url: "help", description: "<b>not bold</b>" }
    ] }
  ],
  notices: [
    { date: "2026-12-01", title: "Year-end schedule", level: "important", url: "https://news.example/1", body: "Closed 12/29 - 1/3" },
    { date: "2026-11-01", title: "<script>window.__xss=1</script>" }
  ]
};

const jsonResponse = (body, init = {}) => ({ ok: true, status: 200, json: async () => body, ...init });

/** Import a fresh portal.js over the real index.html. `user` is what auth.getCurrentUser() reports. */
async function loadPortalModule({ user = null, fetchImpl } = {}) {
  vi.resetModules();
  vi.doMock(asset("auth.js"), async (importOriginal) => ({ ...(await importOriginal()), getCurrentUser: () => user }));
  const fetchMock = vi.fn(fetchImpl || (async () => jsonResponse(FILE)));
  vi.stubGlobal("fetch", fetchMock);
  mountIndexBody(THEME);
  const portal = await import(asset("portal.js"));
  return { portal, fetchMock };
}

beforeEach(() => { resetDom(); localStorage.clear(); delete window.__xss; });
afterEach(() => { vi.doUnmock(asset("auth.js")); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.resetModules(); });

describe("loadPortal(): the file", () => {
  it("reads assets/portal.json with a request that is not served from the browser's old copy", async () => {
    const { portal, fetchMock } = await loadPortalModule();
    const p = await portal.loadPortal("ja");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("themes/intraportal/assets/portal.json");
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ cache: "no-cache", credentials: "same-origin" });
    // a request that hangs is given up (the signal times out), so the home view never waits for it for ever
    expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
    expect(p.title).toBe("社内ポータル");
    expect(p.links[0].items.map(i => i.title)).toEqual(["Policies", "Wiki", '<img src=x onerror="window.__xss=1">']);
    expect(p.notices[0].title).toBe("Year-end schedule");
  });
  it("reads it once and keeps the answer", async () => {
    const { portal, fetchMock } = await loadPortalModule();
    const [a, b] = await Promise.all([portal.loadPortal("en"), portal.loadPortal("en")]);
    await portal.loadPortal("en");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(a).toBe(b);
  });
  it.each([
    ["the file is not there (404)", async () => jsonResponse(null, { ok: false, status: 404 })],
    ["the server answers with the app's own page (spaFallback)", async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError("Unexpected token <"); } })],
    ["the JSON is not an object", async () => jsonResponse([1, 2, 3])],
    ["the JSON is null", async () => jsonResponse(null)],
    ["the request fails", async () => { throw new TypeError("Failed to fetch"); }],
  ])("gives an empty portal, and does not reject, when %s", async (_name, fetchImpl) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { portal } = await loadPortalModule({ fetchImpl });
    await expect(portal.loadPortal("en")).resolves.toEqual({ title: "", links: [], notices: [] });
    expect(warn.mock.calls.length).toBeLessThanOrEqual(1);
  });
});

describe("renderPortal(): the tiles and the notices", () => {
  async function shown(file = FILE, locale = "en") {
    const { portal } = await loadPortalModule({ fetchImpl: async () => jsonResponse(file) });
    const p = await portal.loadPortal(locale);
    portal.renderPortal(p);
    return portal;
  }

  it("draws a tile as a link with its icon, title and description", async () => {
    await shown();
    const tiles = [...document.querySelectorAll("#portal-links a.ip-tile")];
    expect(tiles).toHaveLength(3);
    const first = tiles[0];
    expect(first.getAttribute("href")).toBe("search?q=policy");
    expect(first.hasAttribute("data-spa")).toBe(true);
    expect(first.querySelector(".ip-tile-icon i").className).toContain("fa-book");
    expect(first.querySelector(".ip-tile-icon").getAttribute("aria-hidden")).toBe("true");
    expect(first.querySelector(".ip-tile-title").textContent).toBe("Policies");
    expect(first.querySelector(".ip-tile-desc").textContent).toBe("Rules and policies");
  });
  it("opens an address outside the site in a tab of its own, without the opener, and says so to a screen reader", async () => {
    await shown();
    const wiki = [...document.querySelectorAll("#portal-links a")].find(a => a.getAttribute("href") === "https://wiki.example/");
    expect(wiki.getAttribute("target")).toBe("_blank");
    expect(wiki.getAttribute("rel")).toBe("noopener noreferrer");
    expect(wiki.hasAttribute("data-spa")).toBe(false);
    expect(wiki.querySelector(".visually-hidden").textContent).toContain("portal.new_tab");
  });
  it("leaves out a tile whose address is not one to follow", async () => {
    await shown();
    expect(document.querySelector('#portal-links a[href^="javascript"]')).toBeNull();
    expect(document.getElementById("portal-links").textContent).not.toContain("Evil");
  });
  it("puts every text in as text: no element is made of it and nothing runs", async () => {
    await shown();
    const links = document.getElementById("portal-links"), notices = document.getElementById("portal-notices");
    expect(links.querySelector("img, b, script")).toBeNull();
    expect(notices.querySelector("img, b, script")).toBeNull();
    expect(links.textContent).toContain('<img src=x onerror="window.__xss=1">');
    expect(links.textContent).toContain("<b>not bold</b>");
    expect(notices.textContent).toContain("<script>window.__xss=1</script>");
    expect(window.__xss).toBeUndefined();
  });
  it("names every group for the outline: its own title, or the bundle's quick links", async () => {
    await shown({ links: [{ title: "Work", items: [{ title: "a", url: "help" }] }, { items: [{ title: "b", url: "help" }] }] });
    const groups = [...document.querySelectorAll("#portal-links section.ip-group")];
    expect(groups).toHaveLength(2);
    const names = groups.map(g => document.getElementById(g.getAttribute("aria-labelledby")));
    expect(names.map(h => h.tagName)).toEqual(["H2", "H2"]);
    expect(names[0].textContent).toBe("Work");
    expect(names[0].classList.contains("visually-hidden")).toBe(false);
    expect(names[1].textContent).toBe("portal.links");
    expect(names[1].classList.contains("visually-hidden")).toBe(true);
  });
  it("lists the notices with their date, an important one marked, a linked one as a link", async () => {
    await shown();
    const items = [...document.querySelectorAll("#portal-notices > li")];
    expect(items).toHaveLength(2);
    expect(items[0].classList.contains("ip-notice--important")).toBe(true);
    expect(items[0].querySelector("time").getAttribute("datetime")).toBe("2026-12-01");
    expect(items[0].querySelector(".ip-badge--important").textContent).toBe("portal.important");
    const a = items[0].querySelector("a.ip-notice-title");
    expect(a.getAttribute("href")).toBe("https://news.example/1");
    expect(a.getAttribute("rel")).toBe("noopener noreferrer");
    expect(a.querySelector(".visually-hidden").textContent).toContain("portal.new_tab");
    expect(items[0].querySelector(".ip-notice-body").textContent).toBe("Closed 12/29 - 1/3");
    expect(items[1].querySelector("a")).toBeNull();
    expect(document.getElementById("portal-notices-card").hidden).toBe(false);
  });
  it("shows the portal's own title as the h1, or the bundle's line while it has none", async () => {
    const portal = await shown(FILE, "ja");
    const h1 = document.getElementById("home-title");
    expect(h1.tagName).toBe("H1");
    expect(h1.textContent).toBe("社内ポータル");
    expect(h1.hasAttribute("data-i18n")).toBe(false);
    portal.renderPortal({ title: "", links: [], notices: [] });
    expect(h1.getAttribute("data-i18n")).toBe("home.heading");
    expect(h1.textContent).toBe("home.heading");
  });
  it("hides the panels it has nothing for and gives the side column the whole width", async () => {
    await shown({ links: [], notices: [] });
    expect(document.getElementById("portal-main").hidden).toBe(true);
    expect(document.getElementById("portal-notices-card").hidden).toBe(true);
    expect(document.getElementById("portal-grid").classList.contains("ip-grid--solo")).toBe(true);
    await shown();
    expect(document.getElementById("portal-main").hidden).toBe(false);
    expect(document.getElementById("portal-grid").classList.contains("ip-grid--solo")).toBe(false);
  });
});

describe("renderPopular(): the popular words", () => {
  it("ranks them as an ordered list of links to their searches", async () => {
    const { portal } = await loadPortalModule();
    portal.renderPopular(["経費", "VPN & more", "a b"]);
    const items = [...document.querySelectorAll("#home-popular-words ol.ip-rank > li > a")];
    expect(items.map(a => a.textContent)).toEqual(["経費", "VPN & more", "a b"]);
    expect(items.map(a => a.getAttribute("href"))).toEqual(["search?q=%E7%B5%8C%E8%B2%BB", "search?q=VPN%20%26%20more", "search?q=a%20b"]);
    expect(items.every(a => a.hasAttribute("data-spa"))).toBe(true);
    expect(document.getElementById("home-popular-card").hidden).toBe(false);
  });
  it("shows ten at most and hides the panel when there are none", async () => {
    const { portal } = await loadPortalModule();
    portal.renderPopular(Array.from({ length: 25 }, (_, i) => "w" + i));
    expect(document.querySelectorAll("#home-popular-words li")).toHaveLength(10);
    portal.renderPopular([]);
    expect(document.getElementById("home-popular-card").hidden).toBe(true);
    expect(document.getElementById("home-popular-words").children).toHaveLength(0);
    portal.renderPopular(null);
    expect(document.getElementById("home-popular-card").hidden).toBe(true);
  });
});

describe("the favorites kept in this browser", () => {
  const entry = (n) => ({ id: "d" + n, title: "Doc " + n, url: "https://x.example/" + n });

  it("is a panel only while the server has favorites on", async () => {
    const { portal } = await loadPortalModule();
    portal.renderFavorites(false);
    expect(document.getElementById("favorites").hidden).toBe(true);
    portal.renderFavorites(true);
    expect(document.getElementById("favorites").hidden).toBe(false);
    expect(document.getElementById("favorites-hint").textContent).toBe("portal.favorites_empty");
    expect(document.querySelectorAll("#home-favorites li")).toHaveLength(0);
  });
  it("lists what was starred, newest first, as links to the document's own address", async () => {
    const { portal } = await loadPortalModule();
    portal.rememberFavorite(entry(1)); portal.rememberFavorite(entry(2));
    portal.renderFavorites(true);
    const links = [...document.querySelectorAll("#home-favorites a")];
    expect(links.map(a => a.textContent)).toEqual(["Doc 2", "Doc 1"]);
    expect(links.map(a => a.getAttribute("href"))).toEqual(["https://x.example/2", "https://x.example/1"]);
    expect(document.getElementById("favorites-hint").textContent).toBe("portal.favorites_scope");
  });
  it("takes an entry off the list on its button and puts the focus on the panel's title", async () => {
    const { portal } = await loadPortalModule();
    portal.rememberFavorite(entry(1)); portal.rememberFavorite(entry(2));
    portal.renderFavorites(true);
    const button = document.querySelector("#home-favorites button");
    expect(button.getAttribute("aria-label")).toBe("portal.favorites_remove");
    button.click();
    expect([...document.querySelectorAll("#home-favorites a")].map(a => a.textContent)).toEqual(["Doc 1"]);
    expect(document.activeElement.id).toBe("favorites-title");
    expect(JSON.parse(localStorage.getItem("ip.favorites")).map(f => f.id)).toEqual(["d1"]);
  });
  it("does not trust what the storage holds: a broken or hostile value shows nothing", async () => {
    const { portal } = await loadPortalModule();
    localStorage.setItem("ip.favorites", "{not json");
    portal.renderFavorites(true);
    expect(document.querySelectorAll("#home-favorites li")).toHaveLength(0);
    localStorage.setItem("ip.favorites", JSON.stringify([{ id: "x", title: "t", url: "javascript:alert(1)" }, entry(3)]));
    portal.renderFavorites(true);
    expect([...document.querySelectorAll("#home-favorites a")].map(a => a.getAttribute("href"))).toEqual(["https://x.example/3"]);
  });
  it("keeps a signed-in user's list under a key of its own, without the name, and shows it to nobody else", async () => {
    let m = await loadPortalModule({ user: { name: "alice" } });
    m.portal.rememberFavorite(entry(1));
    const keys = Object.keys(localStorage);
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(/^ip\.favorites:[0-9a-z]+$/);
    expect(JSON.stringify({ ...localStorage })).not.toContain("alice");
    m.portal.renderFavorites(true);
    expect(document.querySelectorAll("#home-favorites li")).toHaveLength(1);
    m = await loadPortalModule({ user: { name: "bob" } });
    m.portal.renderFavorites(true);
    expect(document.querySelectorAll("#home-favorites li")).toHaveLength(0);
    m = await loadPortalModule({ user: null });
    m.portal.renderFavorites(true);
    expect(document.querySelectorAll("#home-favorites li")).toHaveLength(0);
  });
  it("forgets every list on logout, a guest's and every user's", async () => {
    let m = await loadPortalModule({ user: null });
    m.portal.rememberFavorite(entry(1));
    m = await loadPortalModule({ user: { name: "alice" } });
    m.portal.rememberFavorite(entry(2));
    localStorage.setItem("something.else", "kept");
    expect(Object.keys(localStorage)).toHaveLength(3);
    m.portal.forgetFavorites();
    expect(Object.keys(localStorage)).toEqual(["something.else"]);
  });
  it("is not broken by a browser that blocks its storage", async () => {
    const { portal } = await loadPortalModule();
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    expect(() => portal.rememberFavorite(entry(1))).not.toThrow();
    expect(() => portal.renderFavorites(true)).not.toThrow();
    expect(() => portal.forgetFavorites()).not.toThrow();
  });
});

describe("the home view booted over the real page", () => {
  let detach;
  beforeEach(() => { resetDom(); setLocation("/"); });
  afterEach(() => { if (detach) detach(); detach = undefined; });

  const boot = async (config, fetchImpl, wait = 20) => {
    vi.stubGlobal("fetch", vi.fn(fetchImpl));
    const booted = await bootApp(THEME, config, { get: async (path) => (path === "/popular-words" ? { popular_words: ["alpha", "beta", "gamma"] } : { authenticated: false }) });
    detach = booted.detach;
    await new Promise((r) => setTimeout(r, wait));
    return booted;
  };

  it("shows the file's tiles and notices, the ranked popular words and the favorites link beside the search", async () => {
    await boot({ features: { popular_word: true, user_favorite: true }, notifications: {} }, async () => jsonResponse(FILE));
    expect(document.querySelectorAll("#portal-links a.ip-tile").length).toBe(3);
    expect(document.querySelectorAll("#portal-notices > li").length).toBe(2);
    expect([...document.querySelectorAll("#home-popular-words ol li")].map(li => li.textContent)).toEqual(["alpha", "beta", "gamma"]);
    expect(document.getElementById("favorites").hidden).toBe(false);
    expect(document.getElementById("favorites-nav-item").classList.contains("d-none")).toBe(false);
    expect(document.getElementById("home-search-form")).not.toBeNull();
    expect(document.getElementById("contentQuery")).not.toBeNull();
  });
  it("draws the favorites at once, also while the request for the file has not been answered", async () => {
    localStorage.setItem("ip.favorites", JSON.stringify([{ id: "d1", title: "Doc 1", url: "smb://fileserver/share/1.pdf" }]));
    setLocation("/#favorites");
    // main() gives the file 1.5 s before it shows the page: wait that long, the request never answers
    await boot({ features: { user_favorite: true }, notifications: {} }, () => new Promise(() => {}), 1800);
    expect(document.getElementById("favorites").hidden).toBe(false);
    expect([...document.querySelectorAll("#home-favorites a")].map(a => a.getAttribute("href"))).toEqual(["smb://fileserver/share/1.pdf"]);
    expect(document.activeElement.id).toBe("favorites-title");
    expect(document.getElementById("portal-grid").classList.contains("ip-grid--solo")).toBe(true);
  }, 10000);
  it("keeps the search, and the other panels, when the file is missing", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await boot({ features: { popular_word: true }, notifications: {} }, async () => jsonResponse(null, { ok: false, status: 404 }));
    expect(document.getElementById("portal-main").hidden).toBe(true);
    expect(document.getElementById("portal-notices-card").hidden).toBe(true);
    expect(document.getElementById("portal-grid").classList.contains("ip-grid--solo")).toBe(true);
    expect(document.getElementById("home-view").hasAttribute("hidden")).toBe(false);
    expect(document.getElementById("contentQuery")).not.toBeNull();
    expect(document.querySelectorAll("#home-popular-words li").length).toBe(3);
    expect(document.documentElement.hasAttribute("data-fess-loading")).toBe(false);
  });
  it("keeps the search when the file is not JSON (the server answered with the app's page)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await boot({ features: {}, notifications: {} }, async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError("Unexpected token <"); } }));
    expect(document.getElementById("home-view").hasAttribute("hidden")).toBe(false);
    expect(document.getElementById("portal-main").hidden).toBe(true);
    expect(document.documentElement.hasAttribute("data-fess-loading")).toBe(false);
  });
  it("forgets the favorites of this browser when the visitor logs out (also when the logout leaves for the identity provider)", async () => {
    await boot({ features: { user_favorite: true }, notifications: {} }, async () => jsonResponse(FILE));
    localStorage.setItem("ip.favorites", JSON.stringify([{ id: "d1", title: "Doc 1", url: "https://x.example/1" }]));
    localStorage.setItem("ip.favorites:abc", "[]");
    localStorage.setItem("other", "kept");
    document.dispatchEvent(new CustomEvent("fess:auth:logout", { detail: { redirecting: true } }));
    expect(Object.keys(localStorage)).toEqual(["other"]);
  });
  it("does not offer the favorites link or the panel while the server has favorites off", async () => {
    await boot({ features: { user_favorite: false }, notifications: {} }, async () => jsonResponse(FILE));
    expect(document.getElementById("favorites-nav-item").classList.contains("d-none")).toBe(true);
    expect(document.getElementById("favorites").hidden).toBe(true);
  });
  it("does not ask for popular words while the server has them off", async () => {
    const booted = await boot({ features: { popular_word: false }, notifications: {} }, async () => jsonResponse(FILE));
    expect(booted.get.mock.calls.filter(c => c[0] === "/popular-words")).toHaveLength(0);
    expect(document.getElementById("home-popular-card").hidden).toBe(true);
  });
});
