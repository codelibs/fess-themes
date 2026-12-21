// IntraPortal: the home page's portal - quick-link tiles, notices and the favorites list.
//
// The tiles and the notices come from one file the site's editor owns (assets/portal.json, see the README); the
// file is read with the page's own request, never required: a missing, unreadable or broken file leaves the
// two panels hidden and the search works as usual. Every text of the file goes in through textContent and every
// address through safeLink() (intraportal.js), so the file is data, never markup.
import { t } from "./i18n.js";
import { getCurrentUser } from "./auth.js";
import {
  PORTAL_URL, localized, normalizePortal, withFavorite, withoutFavorite, parseFavorites, safeLink
} from "./intraportal.js";

const FAVORITES_KEY = "ip.favorites";
const EMPTY = Object.freeze({ title: "", links: [], notices: [] });
/** What the last read of the file gave, so that going back to the home view does not fetch it again. */
let loaded = null;
let loading = null;

function node(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

// ------------------------------------------------------------------------------------------ the file

/**
 * Read assets/portal.json (once; the answer is kept for the page's life). Resolves with the normalized
 * portal, or an empty one - it never rejects. "no-cache": an edit of the file shows on the next visit
 * instead of when the browser's copy expires.
 *
 * @param {string} locale
 * @returns {Promise<{title: string, links: object[], notices: object[]}>}
 */
export function loadPortal(locale) {
  if (loaded) return Promise.resolve(loaded);
  if (loading) return loading;
  loading = (async () => {
    try {
      // A request that hangs (a proxy holding the connection) is given up after 8 s: the home view does not wait for it.
      const signal = typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(8000) : undefined;
      const res = await fetch(PORTAL_URL, { cache: "no-cache", credentials: "same-origin", headers: { Accept: "application/json" }, signal });
      if (!res.ok) throw new Error("HTTP " + res.status);
      // A server that answers an unknown file with the app's index.html (spaFallback) is "not JSON" here, as it should be.
      const raw = await res.json();
      loaded = { title: raw && typeof raw === "object" ? localized(raw.title, locale, 80) : "", ...normalizePortal(raw, locale) };
    } catch (e) {
      console.warn("[intraportal] " + PORTAL_URL + " was not used:", e && e.message ? e.message : e);
      loaded = EMPTY;
    }
    return loaded;
  })();
  return loading;
}

/** What a screen reader hears after a link that opens in a tab of its own. */
function newTabHint() {
  return node("span", "visually-hidden", " " + t("portal.new_tab"));
}

function renderTile(tile) {
  const a = node("a", "ip-tile");
  a.href = tile.url;
  if (tile.app) a.setAttribute("data-spa", "");
  if (tile.external) { a.target = "_blank"; a.rel = "noopener noreferrer"; }
  const icon = node("span", "ip-tile-icon");
  icon.setAttribute("aria-hidden", "true");
  icon.appendChild(node("i", "fa fa-fw " + tile.icon));
  const text = node("span", "ip-tile-text");
  const title = node("span", "ip-tile-title", tile.title);
  if (tile.external) title.appendChild(newTabHint());
  text.appendChild(title);
  if (tile.description) text.appendChild(node("span", "ip-tile-desc", tile.description));
  a.append(icon, text);
  return a;
}

function renderLinks(links) {
  const host = document.getElementById("portal-links");
  const main = document.getElementById("portal-main");
  if (!host || !main) return;
  host.replaceChildren();
  links.forEach((group, i) => {
    const section = node("section", "ip-group");
    // Every group is named for the outline: its own title, else the bundle's "Quick links".
    const heading = node("h2", "ip-group-title" + (group.title ? "" : " visually-hidden"), group.title || t("portal.links"));
    heading.id = "portal-group-" + i;
    section.setAttribute("aria-labelledby", heading.id);
    const list = node("ul", "ip-tiles");
    for (const tile of group.items) {
      const li = node("li");
      li.appendChild(renderTile(tile));
      list.appendChild(li);
    }
    section.append(heading, list);
    host.appendChild(section);
  });
  main.hidden = links.length === 0;
}

function renderNotices(notices) {
  const list = document.getElementById("portal-notices");
  const card = document.getElementById("portal-notices-card");
  if (!list || !card) return;
  list.replaceChildren();
  for (const n of notices) {
    const li = node("li", "ip-notice ip-notice--" + n.level);
    const head = node("div", "ip-notice-head");
    if (n.date) {
      const time = node("time", "ip-notice-date", n.date);
      time.setAttribute("datetime", n.date);
      head.appendChild(time);
    }
    if (n.level === "important") head.appendChild(node("span", "ip-badge ip-badge--important", t("portal.important")));
    li.appendChild(head);
    const url = n.url ? safeLink(n.url) : "";
    let title;
    if (url) {
      title = node("a", "ip-notice-title", n.title);
      title.href = url;
      if (/^https?:\/\//i.test(url)) { title.target = "_blank"; title.rel = "noopener noreferrer"; title.appendChild(newTabHint()); }
    } else {
      title = node("span", "ip-notice-title", n.title);
    }
    li.appendChild(title);
    if (n.body) li.appendChild(node("p", "ip-notice-body", n.body));
    list.appendChild(li);
  }
  card.hidden = notices.length === 0;
}

/**
 * Show the portal on the home view: the title, the tiles, the notices. The side column's other panels
 * (popular words, favorites) have their own renderers; the grid is told whether it has a main column.
 *
 * @param {{title: string, links: object[], notices: object[]}} portal
 */
export function renderPortal(portal) {
  const title = document.getElementById("home-title");
  if (title) {
    // A title of the file replaces the bundle's line; without one the bundle's text stays, translated.
    if (portal.title) { title.removeAttribute("data-i18n"); title.textContent = portal.title; }
    else { title.setAttribute("data-i18n", "home.heading"); title.textContent = t("home.heading"); }
  }
  renderLinks(portal.links);
  renderNotices(portal.notices);
  syncGrid();
}

/** The grid has one column when there are no tiles: the side panels then sit side by side. */
export function syncGrid() {
  const grid = document.getElementById("portal-grid");
  const main = document.getElementById("portal-main");
  if (grid && main) grid.classList.toggle("ip-grid--solo", main.hidden);
}

// ------------------------------------------------------------------------------------- popular words

/**
 * The popular words as a ranked list (1, 2, 3, ...), each a link to its search. An empty list hides the panel.
 *
 * @param {string[]} words
 */
export function renderPopular(words) {
  const host = document.getElementById("home-popular-words");
  const card = document.getElementById("home-popular-card");
  if (!host || !card) return;
  host.replaceChildren();
  const list = (Array.isArray(words) ? words : []).filter(w => typeof w === "string" && w.trim()).slice(0, 10);
  if (list.length) {
    const ol = node("ol", "ip-rank");
    for (const w of list) {
      const li = node("li");
      const a = node("a", "", w);
      a.href = "search?q=" + encodeURIComponent(w);
      a.setAttribute("data-spa", "");
      li.appendChild(a);
      ol.appendChild(li);
    }
    host.appendChild(ol);
  }
  card.hidden = list.length === 0;
}

// ------------------------------------------------------------------------------------------ favorites

/**
 * The key of this user's list. A signed-in user has a list of their own, so that a session that ended without
 * a logout does not show theirs to whoever is next; a guest's list is under the plain key. The user name
 * itself is never stored (only a hash of it, in the key).
 */
function slot() {
  const user = getCurrentUser();
  const name = user && (user.name || user.username || user.user_id);
  if (!name) return FAVORITES_KEY;
  let hash = 2166136261;
  for (const c of name) hash = Math.imul(hash ^ c.codePointAt(0), 16777619);
  return FAVORITES_KEY + ":" + (hash >>> 0).toString(36);
}

function readFavorites() {
  try { return parseFavorites(JSON.parse(localStorage.getItem(slot()))); } catch { return []; }
}

function writeFavorites(list) {
  try { localStorage.setItem(slot(), JSON.stringify(list)); } catch { /* storage blocked: the list is just not kept */ }
}

/** Forget every list this browser holds (on logout: whoever uses the browser next must not see them). */
export function forgetFavorites() {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key === FAVORITES_KEY || key.startsWith(FAVORITES_KEY + ":")) localStorage.removeItem(key);
    }
  } catch { /* nothing to forget */ }
}

/**
 * A document was starred: keep it in this browser's list. The server only learns a favorite (it cannot list
 * them), so this list is what the home page shows.
 *
 * @param {{id: string, title: string, url: string}} entry
 */
export function rememberFavorite(entry) {
  writeFavorites(withFavorite(readFavorites(), entry));
}

/**
 * Show the favorites on the home view. The panel is there only when the server has favorites on
 * (features.user_favorite); an empty list says how to fill it.
 *
 * @param {boolean} enabled
 */
export function renderFavorites(enabled) {
  const card = document.getElementById("favorites");
  const list = document.getElementById("home-favorites");
  const hint = document.getElementById("favorites-hint");
  if (!card || !list || !hint) return;
  card.hidden = !enabled;
  list.replaceChildren();
  if (!enabled) return;
  const favorites = readFavorites();
  hint.textContent = t(favorites.length ? "portal.favorites_scope" : "portal.favorites_empty");
  for (const f of favorites) {
    const li = node("li", "ip-favorite");
    const a = node("a", "ip-favorite-link", f.title);
    a.href = f.url;
    const remove = node("button", "ip-favorite-remove");
    remove.type = "button";
    remove.setAttribute("aria-label", t("portal.favorites_remove", { title: f.title }));
    remove.title = t("portal.favorites_remove", { title: f.title });
    remove.appendChild(node("i", "fa fa-times"));
    remove.firstChild.setAttribute("aria-hidden", "true");
    remove.addEventListener("click", () => {
      writeFavorites(withoutFavorite(readFavorites(), f.id));
      renderFavorites(true);
      // The button that was pressed is gone: the focus goes to the panel's title, not to <body>.
      const heading = document.getElementById("favorites-title");
      if (heading) { heading.setAttribute("tabindex", "-1"); heading.focus(); }
    });
    li.append(a, remove);
    list.appendChild(li);
  }
}
