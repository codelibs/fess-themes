// IntraPortal: pure helpers for the portal data (assets/portal.json), the favorites list and the tags of a hit.
//
// DOM-free on purpose, so it can be imported and unit-tested under plain node. Nothing here builds HTML:
// every string it returns is meant for textContent, and the only URL it lets through has passed safeLink().
// portal.js (the DOM side) renders what normalizePortal() returns.

/** Where the editable file lives, relative to the <base href> Fess inserts. */
export const PORTAL_URL = "themes/intraportal/assets/portal.json";

/** Limits: a file edited by hand must not be able to bury the home page (or the browser). */
export const LIMITS = Object.freeze({ groups: 8, items: 24, notices: 6, title: 80, description: 140, body: 400, url: 2000 });

const NOTICE_LEVELS = new Set(["info", "important"]);
const SAFE_SCHEMES = new Set(["http:", "https:", "mailto:", "tel:"]);
const ICON_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * A text of the file in the language of the page. The value is a string, or an object keyed by locale
 * ({ "en": "...", "ja": "..." }); the lookup is the exact locale, its language, "en", then the first
 * value. Anything else (a number, an array, null) is "".
 *
 * @param {unknown} value
 * @param {string} [locale] e.g. "ja", "pt-BR"
 * @param {number} [max] longest text kept
 * @returns {string}
 */
export function localized(value, locale = "en", max = LIMITS.title) {
  let text = "";
  if (typeof value === "string") {
    text = value;
  } else if (value && typeof value === "object" && !Array.isArray(value)) {
    const lang = String(locale || "en");
    const base = lang.split("-")[0];
    for (const key of [lang, base, "en"]) {
      if (typeof value[key] === "string" && value[key].trim()) { text = value[key]; break; }
    }
    if (!text) text = Object.values(value).find(v => typeof v === "string" && v.trim()) || "";
  }
  return text.replace(/\s+/g, " ").trim().slice(0, max);
}

/**
 * The URL of a tile or a notice, or "" when it is not one to follow. Relative paths stay as they are (they
 * resolve against <base href>); an absolute URL must be http, https, mailto or tel. javascript:, data:,
 * vbscript:, file: and the rest are refused, as is anything that does not parse or carries a control character.
 *
 * @param {unknown} url
 * @returns {string}
 */
export function safeLink(url) {
  if (typeof url !== "string") return "";
  const text = url.trim();
  if (!text || text.length > LIMITS.url) return "";
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(text)) return "";
  // A backslash is read as a slash by a browser ("/\\host" and "\\\\host" are "//host"): no address of a tile needs one.
  if (text.includes("\\")) return "";
  let parsed;
  try { parsed = new URL(text, "http://portal.invalid/"); } catch { return ""; }
  if (/^[a-z][a-z0-9+.-]*:/i.test(text)) {
    if (!SAFE_SCHEMES.has(parsed.protocol)) return "";
    // A web address is written with its two slashes. A browser also reads "https:host" and "http:/host" as another host,
    // which isExternalLink() would not see (no new tab, no rel): they are refused.
    if (/^https?:/i.test(text) && !/^https?:\/\//i.test(text)) return "";
    return text;
  }
  // A scheme-relative address ("//host/x") would leave the site under whatever scheme the page has: not allowed.
  // What is left is relative: it must resolve to the page's own origin.
  if (text.startsWith("//") || parsed.origin !== "http://portal.invalid") return "";
  return text;
}

/**
 * True for a link inside the single-page app (the router follows it), false for any other link.
 * Only paths the router knows are internal: search, search/advance, help, chat and the top page.
 *
 * @param {string} url a value that passed safeLink()
 * @returns {boolean}
 */
export function isAppLink(url) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith("/")) return false;
  const path = url.replace(/^\.\//, "").split(/[?#]/)[0].replace(/\/$/, "");
  return path === "" || path === "search" || path === "search/advance" || path === "help" || path === "chat";
}

/** True for a link that leaves this site: it opens in a tab of its own. */
export function isExternalLink(url) {
  return /^https?:\/\//i.test(url);
}

/**
 * The Font Awesome class of a tile's icon: "calendar-check" -> "fa-calendar-check". A name outside
 * [a-z0-9-] (so no space, no second class) falls back to the generic link icon.
 *
 * @param {unknown} name
 * @returns {string}
 */
export function iconClass(name) {
  const text = typeof name === "string" ? name.trim().toLowerCase().replace(/^fa-/, "") : "";
  return ICON_RE.test(text) ? "fa-" + text : "fa-link";
}

/**
 * A date of the file as YYYY-MM-DD, or "" when it is not a real calendar date.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function noticeDate(value) {
  if (typeof value !== "string") return "";
  const m = DATE_RE.exec(value.trim());
  if (!m) return "";
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d ? m[0] : "";
}

function normalizeTile(raw, locale) {
  if (!raw || typeof raw !== "object") return null;
  const title = localized(raw.title, locale);
  const url = safeLink(raw.url);
  if (!title || !url) return null;
  return {
    title,
    url,
    icon: iconClass(raw.icon),
    description: localized(raw.description, locale, LIMITS.description),
    app: isAppLink(url),
    external: isExternalLink(url)
  };
}

function normalizeGroup(raw, locale) {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.items)) return null;
  const items = raw.items.map(i => normalizeTile(i, locale)).filter(Boolean).slice(0, LIMITS.items);
  if (!items.length) return null;
  return { title: localized(raw.title, locale), items };
}

function normalizeNotice(raw, locale) {
  if (!raw || typeof raw !== "object") return null;
  const title = localized(raw.title, locale, 120);
  if (!title) return null;
  const level = typeof raw.level === "string" && NOTICE_LEVELS.has(raw.level) ? raw.level : "info";
  return {
    date: noticeDate(raw.date),
    title,
    url: safeLink(raw.url),
    level,
    body: localized(raw.body, locale, LIMITS.body)
  };
}

/**
 * The file as the home page shows it. Anything unusable is dropped on its own - a tile with no title or a
 * URL that is not safe, a notice with no title - and the rest stays; a file that is not an object gives an
 * empty portal. Never throws.
 *
 * @param {unknown} raw the parsed JSON
 * @param {string} [locale]
 * @returns {{links: {title: string, items: object[]}[], notices: object[]}}
 */
export function normalizePortal(raw, locale = "en") {
  const out = { links: [], notices: [] };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  try {
    if (Array.isArray(raw.links)) {
      out.links = raw.links.map(g => normalizeGroup(g, locale)).filter(Boolean).slice(0, LIMITS.groups);
    }
    if (Array.isArray(raw.notices)) {
      const notices = raw.notices.map(n => normalizeNotice(n, locale)).filter(Boolean);
      // Newest first; a notice with no date keeps its place after the dated ones.
      notices.sort((a, b) => (a.date === b.date ? 0 : a.date === "" ? 1 : b.date === "" ? -1 : a.date < b.date ? 1 : -1));
      out.notices = notices.slice(0, LIMITS.notices);
    }
  } catch {
    return { links: [], notices: [] };
  }
  return out;
}

// ---------------------------------------------------------------------------------------------- the hit

/**
 * The tags of a hit: its labels by display name (department, area, ...), in the order the server lists them.
 * A label with no name in label_options shows its value.
 *
 * @param {object} doc a hit of /api/v2/search
 * @param {{value: string, name?: string, label?: string}[]} [options] label_options of /api/v2/ui/config
 * @param {number} [max]
 * @returns {string[]}
 */
export function hitTags(doc, options = [], max = 4) {
  const raw = Array.isArray(doc && doc.label) ? doc.label : (doc && typeof doc.label === "string" && doc.label ? [doc.label] : []);
  const names = new Map();
  for (const o of Array.isArray(options) ? options : []) {
    if (o && o.value) names.set(o.value, o.name || o.label || o.value);
  }
  const seen = new Set();
  const tags = [];
  for (const value of raw) {
    if (typeof value !== "string" || !value) continue;
    const name = String(names.get(value) || value).trim();
    if (name && !seen.has(name)) { seen.add(name); tags.push(name); }
  }
  return tags.slice(0, max);
}

/**
 * The "place" of a hit: the host and the folders of its address, without the scheme and the file name.
 * "http://corp.example/hr/leave/rules.html" -> "corp.example / hr / leave". An address that does not
 * parse gives "".
 *
 * @param {string} url
 * @returns {string}
 */
export function hitPlace(url) {
  if (typeof url !== "string" || !url) return "";
  let parsed;
  try { parsed = new URL(url); } catch { return ""; }
  const parts = parsed.pathname.split("/").filter(Boolean).map(p => { try { return decodeURIComponent(p); } catch { return p; } });
  if (parts.length && /\.[A-Za-z0-9]{1,5}$/.test(parts[parts.length - 1])) parts.pop();
  return [parsed.host, ...parts].filter(Boolean).join(" / ");
}

// -------------------------------------------------------------------------------------------- favorites

export const FAVORITES_MAX = 10;

/** The schemes of the address a result links to (search.result.link.schemes of the server, default list): what a favorite may keep. */
const FAVORITE_SCHEMES = new Set(["http:", "https:", "ftp:", "ftps:", "file:", "smb:", "smb1:", "storage:", "s3:", "gcs:"]);

/**
 * The address of a favorite: an absolute address with a scheme a result may link to (a file server's smb: or file: too).
 * A relative one (the /go/ link of one search), javascript:, data: and the rest give "".
 *
 * @param {unknown} url
 * @returns {string}
 */
export function favoriteUrl(url) {
  if (typeof url !== "string") return "";
  const text = url.trim();
  // eslint-disable-next-line no-control-regex
  if (!text || text.length > LIMITS.url || /[\u0000-\u001f\u007f\\]/.test(text)) return "";
  let parsed;
  try { parsed = new URL(text); } catch { return ""; }
  return FAVORITE_SCHEMES.has(parsed.protocol) ? text : "";
}

/**
 * The favorites kept in this browser, as a validated list: an entry needs an id, a title and an address a result may link to.
 *
 * @param {unknown} raw the parsed value of the storage key
 * @returns {{id: string, title: string, url: string}[]}
 */
export function parseFavorites(raw) {
  if (!Array.isArray(raw)) return [];
  const list = [];
  const seen = new Set();
  for (const e of raw) {
    if (!e || typeof e !== "object") continue;
    const id = typeof e.id === "string" ? e.id : "";
    const title = localized(e.title, "en", 200);
    const url = favoriteUrl(e.url);
    if (!id || !title || !url || seen.has(id)) continue;
    seen.add(id);
    list.push({ id, title, url });
  }
  return list.slice(0, FAVORITES_MAX);
}

/** The list with an entry put first (an entry with that id is replaced). A bad entry changes nothing. */
export function withFavorite(list, entry) {
  const [fresh] = parseFavorites([entry]);
  if (!fresh) return list;
  return [fresh, ...list.filter(e => e.id !== fresh.id)].slice(0, FAVORITES_MAX);
}

/** The list without the entry of that id. */
export function withoutFavorite(list, id) {
  return list.filter(e => e.id !== id);
}
