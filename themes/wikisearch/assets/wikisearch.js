// SPDX-License-Identifier: Apache-2.0
// The pure helpers of the WikiSearch theme: the trail of a page read from its URL, how fresh a page
// is, the space (label) chips of a hit and the entries of the space navigation. No DOM and no
// network here, so each is unit-tested on its own (test/wikisearch.helpers.test.js); search.js draws
// what they return.

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

/**
 * How old a page may be, in days, to sit in each band. A page older than the last bound is stale.
 * The bands are the theme's own: the trust a reader puts in a wiki page falls with its age, not
 * with the date.
 */
export const FRESH_DAYS = 14;
export const RECENT_DAYS = 90;
export const AGING_DAYS = 365;

/**
 * The "Updated" filters of the navigation: the clause of ex_q that keeps the pages edited in the
 * last `days` days. `last_modified` is the date of the page itself; `timestamp` (the crawl time)
 * would call every page just crawled "new".
 */
export const UPDATED_RANGES = [
  { id: "week", days: 7, clause: "last_modified:[now/d-7d TO *]", key: "wiki.updated_week" },
  { id: "month", days: 30, clause: "last_modified:[now/d-30d TO *]", key: "wiki.updated_month" },
  { id: "year", days: 365, clause: "last_modified:[now/d-365d TO *]", key: "wiki.updated_year" }
];

/** The sort that puts the pages edited last first. */
export const SORT_RECENT = "last_modified.desc";

/** The sort values that mean "best match" (the empty value is the server's default). */
export function isRelevanceSort(sort) {
  return !sort || sort === "score.desc";
}

/**
 * When a page was last edited, as epoch milliseconds: `last_modified`, else `created`. The index
 * time (`timestamp`) is never used: it says when the crawler came by, not when the page changed.
 *
 * @param {Object} d - a search hit
 * @returns {number|null} null when the hit carries no usable date
 */
export function pageDate(d) {
  if (!d) return null;
  for (const key of ["last_modified", "created"]) {
    const v = d[key];
    if (v === undefined || v === null || v === "") continue;
    const ms = typeof v === "number" ? v : Date.parse(v);
    if (Number.isFinite(ms)) return ms;
  }
  return null;
}

/**
 * The freshness band of a page: how many steps of the four-step meter are filled and which words
 * go with it. A date in the future (a clock that runs ahead) counts as today.
 *
 * @param {number|null} ms - the date of the page, as epoch milliseconds
 * @param {number} [now]
 * @returns {{band: "fresh"|"recent"|"aging"|"stale"|"unknown", level: number, days: number|null}}
 */
export function freshness(ms, now = Date.now()) {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return { band: "unknown", level: 0, days: null };
  const days = Math.max(0, Math.floor((now - ms) / DAY));
  if (days <= FRESH_DAYS) return { band: "fresh", level: 4, days };
  if (days <= RECENT_DAYS) return { band: "recent", level: 3, days };
  if (days <= AGING_DAYS) return { band: "aging", level: 2, days };
  return { band: "stale", level: 1, days };
}

/**
 * "3 days ago" in the language of the page (Intl.RelativeTimeFormat, so no message per language).
 * Falls back to English when the browser does not know the locale.
 *
 * @param {number} ms - the date of the page
 * @param {string} locale - BCP 47 tag
 * @param {number} [now]
 * @returns {string}
 */
export function relativeAge(ms, locale, now = Date.now()) {
  let rtf;
  try {
    rtf = new Intl.RelativeTimeFormat(locale || "en", { numeric: "auto" });
  } catch {
    rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
  }
  const diff = Math.max(0, now - ms);
  const days = diff / DAY;
  if (days < 1) {
    const hours = Math.floor(diff / HOUR);
    return hours < 1 ? rtf.format(0, "hour") : rtf.format(-hours, "hour");
  }
  if (days < 14) return rtf.format(-Math.floor(days), "day");
  if (days < 60) return rtf.format(-Math.floor(days / 7), "week");
  if (days < 365) return rtf.format(-Math.floor(days / 30), "month");
  return rtf.format(-Math.floor(days / 365), "year");
}

/** Path words that say "this is a wiki" and nothing about where the page is. */
const NOISE_SEGMENTS = new Set(["wiki", "pages", "page", "spaces", "space", "display", "view"]);

/** A segment that is an id and not a name: digits, a long hex run or a UUID. */
function isIdSegment(s) {
  return /^\d+$/.test(s) || /^[0-9a-f]{12,}$/i.test(s) ||
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
}

function decodeSegment(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** The most levels a trail shows before its middle is folded into one "…". */
export const MAX_TRAIL = 4;

/**
 * Where a page sits, read from its URL: the host, and the folders above the page. The last segment
 * is the page itself (the title says that), so it is left out unless the URL ends with a slash and
 * the page is the folder's own. Numeric ids, UUIDs and the words every wiki puts in its URLs
 * (`wiki`, `pages`, `spaces`, ...) are dropped, `-`, `_` and `+` read as spaces, and a trail longer
 * than MAX_TRAIL keeps its first level and its last two.
 *
 * @param {Object} d - a search hit
 * @returns {{host: string, trail: string[], full: string[]}} trail is what is shown, full is every level
 */
export function deriveCrumbs(d) {
  const empty = { host: "", trail: [], full: [] };
  const raw = d && (d.url_link || d.url);
  if (!raw) return empty;
  let u;
  try {
    u = new URL(raw);
  } catch {
    return empty;
  }
  const parts = u.pathname.split("/").filter(Boolean);
  if (!u.pathname.endsWith("/")) parts.pop();
  const full = [];
  for (const part of parts) {
    const raw = decodeSegment(part).trim();
    if (!raw || isIdSegment(raw)) continue;
    const s = raw.replace(/[-_+]+/g, " ").replace(/\s+/g, " ").trim();
    if (!s || NOISE_SEGMENTS.has(s.toLowerCase())) continue;
    full.push(s);
  }
  const trail = full.length > MAX_TRAIL ? [full[0], "…", ...full.slice(-2)] : full.slice();
  return { host: u.host, trail, full };
}

/** True when the hits of one page of results come from more than one host: only then the trails name it. */
export function hasSeveralHosts(hits) {
  const hosts = new Set();
  for (const d of hits || []) {
    const h = deriveCrumbs(d).host;
    if (h) hosts.add(h);
    if (hosts.size > 1) return true;
  }
  return false;
}

/**
 * The spaces (labels) a hit belongs to. Fess sends `label` with a hit only when
 * `query.additional.api.response.fields` lists it, as an array of label values; a value is shown
 * under the name of /api/v2/ui/config `label_options`. An unknown value is shown as it is.
 *
 * @param {Object} d - a search hit
 * @param {Array<{value: string, name?: string}>} labelOptions
 * @returns {Array<{value: string, name: string}>} empty when the hit carries no label
 */
export function spacesOf(d, labelOptions) {
  const raw = d && d.label;
  const values = Array.isArray(raw) ? raw : (typeof raw === "string" && raw ? [raw] : []);
  const seen = new Set();
  const out = [];
  for (const value of values) {
    if (typeof value !== "string" || !value || seen.has(value)) continue;
    seen.add(value);
    const opt = (labelOptions || []).find(o => o && o.value === value);
    out.push({ value, name: (opt && (opt.name || opt.value)) || value });
  }
  return out;
}

/** How many colour pairs a space chip can take (see .wk-tone-N in styles.css). */
export const TONES = 6;

/** A stable number below TONES for a label value, so a space keeps its colour on every page. */
export function toneOf(value) {
  let h = 0;
  for (const ch of String(value)) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return h % TONES;
}

/**
 * The kind of file a page is, for the small badge next to its date. Web pages (and a hit that
 * says nothing) are the ordinary case and get no badge.
 *
 * @param {Object} d - a search hit
 * @returns {{key: string, icon: string}|null} key is the suffix of the i18n key wiki.kind_<key>
 */
export function fileKind(d) {
  const type = String((d && d.filetype) || "").toLowerCase();
  const map = {
    pdf: { key: "pdf", icon: "fa-file-pdf" },
    word: { key: "word", icon: "fa-file-word" },
    excel: { key: "excel", icon: "fa-file-excel" },
    powerpoint: { key: "powerpoint", icon: "fa-file-powerpoint" },
    odt: { key: "word", icon: "fa-file-word" },
    ods: { key: "excel", icon: "fa-file-excel" },
    odp: { key: "powerpoint", icon: "fa-file-powerpoint" },
    txt: { key: "text", icon: "fa-file-lines" }
  };
  if (map[type]) return map[type];
  if (type && type !== "html") return { key: "file", icon: "fa-file" };
  return null;
}

/**
 * The entries of the "Spaces" navigation.
 *
 * Every space of `label_options` is listed, in the order the administrator set, so the list does
 * not jump about from search to search. Counts come from the label facet of the response:
 * while no space is chosen a space with no hit is left out (a click would only find nothing); once
 * one is chosen the other counts are not known (the facet counts the pages inside the choice), so
 * the other spaces are listed without a count and a click switches to them.
 *
 * @param {Array<{value: string, name?: string}>} labelOptions
 * @param {Array<{value: string, count: number}>|null} facet - the `label` facet result, null when the response had none
 * @param {string} active - the chosen space ("" for none)
 * @param {number} total - hits of the current search (the count of the chosen space)
 * @returns {Array<{value: string, name: string, count: number|null, active: boolean}>}
 */
export function spaceEntries(labelOptions, facet, active, total) {
  const counts = new Map();
  for (const f of facet || []) {
    if (f && typeof f.value === "string") counts.set(f.value, Number(f.count) || 0);
  }
  const known = !!facet;
  const options = (labelOptions || []).filter(o => o && o.value);
  const out = [];
  for (const o of options) {
    const isActive = o.value === active;
    let count = null;
    if (isActive) count = Number.isFinite(total) ? total : null;
    else if (!active && known) count = counts.get(o.value) || 0;
    if (!active && known && count === 0) continue;
    out.push({ value: o.value, name: o.name || o.value, count, active: isActive });
  }
  if (active && !out.some(e => e.active)) {
    out.unshift({ value: active, name: active, count: Number.isFinite(total) ? total : null, active: true });
  }
  return out;
}

/**
 * The "Updated" range an ex_q list holds, if any.
 *
 * @param {string[]} clauses
 * @returns {string} the id of the range ("week", "month", "year"), "" for none
 */
export function activeUpdated(clauses) {
  for (const r of UPDATED_RANGES) {
    if ((clauses || []).includes(r.clause)) return r.id;
  }
  return "";
}
