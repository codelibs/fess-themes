// SPDX-License-Identifier: Apache-2.0
import * as api from "./api.js";
import { t, languageLabel, getLocale } from "./i18n.js";
import { formatFileSize, formatDate, sanitizeAdminHtml } from "./format.js";
import { historyState, navigate } from "./router.js";
import { excerptHtml, titleHtml, cacheHref, bestBets, plainTitle, crumbParts, fileType, siteName as siteNameOf, pageTitle } from "./helpdesk.js";
import * as summary from "./summary.js";

/** Guard: prevent duplicate event-listener registration on hot-reload. */
let attached = false;

/** AbortController for the most-recent in-flight search; null when idle. */
let currentSearchAbort = null;

/**
 * Bumped when a search starts and when the results view is left (cancelSearch). A step that began
 * under an older value belongs to a search nobody waits for any more and must not touch the page.
 */
let searchGeneration = 0;

function isCurrentSearch(gen) {
  return gen === searchGeneration;
}

/**
 * True once the user has changed the drawer's category select since it was last filled
 * from the search on screen (renderLabelOptions). The select always shows that search's
 * categories, including one that came with the URL (a home category tile, a shared link)
 * without the user choosing it, so only a pick of the user's own may ride along with the
 * next query typed in the header box.
 */
let labelsPicked = false;

/** label value -> display name, from the /api/v2/labels answer of the search on screen (see labelName()). */
const labelNames = new Map();

const state = {
  q: "",
  start: 0,
  offset: 0,            // rank-fusion offset the server returned for this query; echoed with start > 0
  num: 10,
  sort: "",
  lang: [],             // string[] — zero or more language codes; serialised as repeated lang= params
  collapseGroup: "",    // collapsed_docs_group of a hit: lists the documents of that collapse group
  as: {},               // advanced-search conditions from JSP URLs: name -> [values], sent as as.<name>
  facets: {},           // field -> [values]
  fields: {},           // extra field filters (e.g. label)
  facetQueries: [],     // string[] — active ex_q clause strings from facet_views (SRCH-4)
  exQ: [],             // string[] — extra ex_q clauses forwarded from advance search (ADV-2)
  geo: { lat: "", lon: "", distance: "" }, // GEO-1: geo search state
  requestedTime: 0,     // epoch ms of the most-recent search; used in /go/ click-log URL
  highlightParams: ""   // server-supplied highlight_params string (e.g. "&hl.q=...&hl.fragsize=...")
};

// What the collapsed hits of a search stand for (features.collapse_type): the label of the link to
// the documents of a group, and the banner shown while one group is listed.
const COLLAPSE_LABELS = { minhash: "result.similar", host: "result.same_host" };
const COLLAPSE_STATUS_LABELS = {
  minhash: "labels.similar_doc_result_status",
  host: "labels.same_host_result_status"
};

/** Filetype values shown in the static filetype facet group. Matches query.facet.queries defaults. */
const FILETYPE_VALUES = [
  "html", "word", "excel", "powerpoint",
  "odt", "ods", "odp", "pdf", "txt", "others"
];

// XSS-safety: this module builds every result-card DOM node with
// document.createElement + textContent. No untrusted string is ever
// passed to innerHTML.

/** The schemes search.result.link.schemes allows by default; used while the server does not send the list (Fess before 15.10). */
const DEFAULT_LINK_SCHEMES = ["http", "https", "ftp", "ftps", "file", "smb", "smb1", "storage", "s3", "gcs"];

/** Schemes that run or render code in the page: never linked, whatever the administrator lists. */
const SCRIPT_SCHEMES = ["javascript", "data", "vbscript"];

/**
 * The schemes a result link may use: result_link_schemes of /api/v2/ui/config, which the server
 * takes from search.result.link.schemes (lower-cased, without the colon) and enforces itself
 * (/go/, the admin lists). A blank setting arrives as an empty list and allows no scheme. A
 * server that does not send the field (before 15.10) gets the default list.
 *
 * @returns {string[]}
 */
function allowedLinkSchemes() {
  const list = (api.getConfig() || {}).result_link_schemes;
  if (!Array.isArray(list)) return DEFAULT_LINK_SCHEMES;
  return list
    .map(s => String(s).trim().toLowerCase().replace(/:$/, ""))
    .filter(s => s && !SCRIPT_SCHEMES.includes(s));
}

/** True when the scheme of the parsed URL `u` (u.protocol, e.g. "https:") may be linked. */
function isLinkSchemeAllowed(u) {
  return allowedLinkSchemes().includes(u.protocol.slice(0, -1).toLowerCase());
}

/**
 * Return `url` only when its scheme is one of the allowed result link schemes (see
 * allowedLinkSchemes). Any other scheme (e.g. javascript:, data:, vbscript:, or one that is not
 * listed) returns "#" so that
 * setAttribute("href", safeHref(u)) can never inject executable content.
 */
function safeHref(url) {
  if (!url || typeof url !== "string") return "#";
  try {
    const u = new URL(url, location.href);
    if (isLinkSchemeAllowed(u)) return url;
  } catch (e) {
    // URL constructor failed — treat as unsafe.
    return "#";
  }
  return "#";
}

/**
 * The message key for a view count. t() has no plural syntax, so the singular is its own message,
 * result.click_count_one, taken when the "one" plural category of the UI locale covers the count
 * (1 in English; also 21, 31, ... in Russian). The locales that do not distinguish the number
 * (ja, ko, zh, ...) never select it.
 *
 * @param {number} n
 * @returns {string}
 */
function viewCountKey(n) {
  let category = "other";
  try {
    category = new Intl.PluralRules(getLocale()).select(n);
  } catch { /* no Intl.PluralRules for the locale: the plain message */ }
  return category === "one" ? "result.click_count_one" : "result.click_count";
}

function el(tag, opts) {
  const node = document.createElement(tag);
  if (!opts) return node;
  if (opts.className) node.className = opts.className;
  if (opts.text != null) node.textContent = opts.text;
  if (opts.attrs) for (const [k, v] of Object.entries(opts.attrs)) node.setAttribute(k, String(v));
  if (opts.dataset) for (const [k, v] of Object.entries(opts.dataset)) node.dataset[k] = String(v);
  return node;
}

/**
 * Copy text to the clipboard with a fallback for non-secure contexts.
 * navigator.clipboard is undefined on plain-HTTP non-localhost origins
 * (e.g. http://host:8080), so fall back to a hidden textarea + execCommand.
 *
 * @param {string} text
 * @returns {Promise<void>}
 */
function copyToClipboard(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    return navigator.clipboard.writeText(text);
  }
  return new Promise((resolve, reject) => {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.className = "chat-clipboard-fallback"; // off-screen, invisible
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      ok ? resolve() : reject(new Error("copy command rejected"));
    } catch (e) {
      reject(e);
    }
  });
}

/**
 * Build the /go/ click-tracking URL for a result link.
 *
 * Mirrors the JSP mousedown handler in src/main/webapp/js/search.js:111-127.
 * Returns "#" when the scheme of the original URL is not one of the allowed result link schemes
 * so that safeHref semantics are preserved — the /go/ redirect would fail anyway
 * for unsafe schemes.
 *
 * @param {string} originalUrl - the document's url_link / url value
 * @param {string} docId       - document identifier
 * @param {string} queryId     - query identifier from the search response
 * @param {number} order       - 0-based position of the result on the page,
 *                               the same value as the link's data-order (JSP
 *                               sends searchResults.jsp's ${s.index}); GoAction
 *                               stores it as ClickLog.order
 * @param {number} rt          - requestedTime in epoch ms
 * @returns {string} the /go/ redirect URL, or "#" for unsafe schemes
 */
function buildGoUrl(originalUrl, docId, queryId, order, rt) {
  // Validate scheme — same rules as safeHref; only build /go/ for safe schemes.
  if (!originalUrl || typeof originalUrl !== "string") return "#";
  try {
    if (!isLinkSchemeAllowed(new URL(originalUrl, location.href))) return "#";
  } catch (e) {
    return "#";
  }

  let goUrl = "go/?rt=" + encodeURIComponent(rt) +
              "&docId=" + encodeURIComponent(docId || "") +
              "&queryId=" + encodeURIComponent(queryId || "") +
              "&order=" + encodeURIComponent(order || 0);

  // Preserve the fragment from the original URL (e.g. /doc.html#section-2)
  const hashIndex = originalUrl.indexOf("#");
  if (hashIndex >= 0) {
    goUrl += "&hash=" + encodeURIComponent(originalUrl.substring(hashIndex));
  }

  return goUrl;
}

// plainTitle() moved to helpdesk.js: it decodes the closed set of HTML
// entities the server emits in content_title (so aria-label matches the
// visible title) and is DOM-free, so it lives with the other pure helpers.

/**
 * The display name of a label value, for the place line of a result: /api/v2/labels (fetched
 * with each search, so it honours the request locale), else ui/config label_options. "" when
 * neither knows the value: a label code is never shown as a name.
 */
function labelName(value) {
  const fromLabels = labelNames.get(value);
  if (fromLabels) return fromLabels;
  const opt = ((api.getConfig() || {}).label_options || []).find(o => o.value === value);
  return opt ? (opt.name || "") : "";
}

/** The date of a result as the visitor's locale writes it ("December 3, 2026"), else the shared "YYYY-MM-DD hh:mm". */
function formatResultDate(iso) {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return "";
  try {
    return new Intl.DateTimeFormat(getLocale(), { year: "numeric", month: "long", day: "numeric" }).format(d);
  } catch {
    return formatDate(iso);
  }
}

/** The name of a file type for the meta row: the facet's own label when the bundle has one, else the upper-cased type. */
function fileTypeText(type) {
  if (!type) return "";
  const key = "labels.facet_filetype_" + type;
  const name = t(key);
  return name !== key ? name : type.toUpperCase();
}

function buildResultCard(d, queryId, order) {
  // The result is a plain list item: place line, title link, excerpt, meta row.
  //   li#result{n}[data-doc-id]
  //     div.hd-crumb                       where the document is (labels, else its location)
  //     h3.title > a.link[data-uri,data-id,data-order]
  //     p.hd-excerpt                       the highlighted excerpt (server-escaped, <strong> only)
  //     div.info                           date, file type, size, views, source badge, actions
  const cfg = api.getConfig() || {};
  const features = cfg.features || {};
  const idx0 = order - 1;

  const li = el("li", {
    className: "hd-hit",
    attrs: { id: "result" + idx0 },
    dataset: { docId: d.doc_id || "", queryId: queryId || "" }
  });

  // Build /go/ URL so click-logging + server-side redirect work for all click types.
  const originalUrl = d.url_link || d.url || "";
  const goHref = buildGoUrl(originalUrl, d.doc_id, queryId, idx0, state.requestedTime);

  const body = el("div", { className: "hd-hit-main" });

  // --- place line: the labels, else the location of the document. Nothing is invented. ---
  const crumb = crumbParts(d, labelName);
  if (crumb.parts.length > 0) {
    const place = el("div", { className: "hd-crumb hd-crumb--" + crumb.kind });
    crumb.parts.forEach(part => place.appendChild(el("span", { className: "hd-crumb-item", text: part })));
    body.appendChild(place);
  }

  // --- h3.title > a.link ---
  const h3 = el("h3", { className: "title", attrs: { dir: "auto" } });
  const a = el("a", {
    className: "link",
    attrs: {
      href: goHref,
      "data-uri": safeHref(originalUrl) !== "#" ? originalUrl : "",
      "data-id": d.doc_id || "",
      "data-order": String(idx0)
    }
  });
  if (d.content_title) {
    a.innerHTML = titleHtml(d);
  } else {
    a.textContent = d.title || d.url || "";
  }
  h3.appendChild(a);
  body.appendChild(h3);

  // --- excerpt: already in hand (content_description ships with every hit), escaped
  // server-side with only <strong> restored. A document without extractable text has none. ---
  const html = excerptHtml(d);
  if (html !== "") {
    const excerpt = el("p", { className: "hd-excerpt", attrs: { dir: "auto" } });
    excerpt.innerHTML = html; // safe: escaped server-side, <strong> only
    body.appendChild(excerpt);
  }

  // --- div.info: the meta row ---
  const info = el("div", { className: "info" });
  const addItem = (node) => { info.appendChild(node); return node; };
  const textItem = (text) => el("span", { className: "hd-meta-item", text });

  const dateIso = d.last_modified || d.created;
  const dateText = formatResultDate(dateIso);
  if (dateText) {
    const item = el("span", { className: "hd-meta-item" });
    item.appendChild(document.createTextNode(t("result.updated") + " "));
    const time = el("time", { text: dateText, attrs: { datetime: String(dateIso) } });
    item.appendChild(time);
    addItem(item);
  }

  const type = fileType(d);
  if (type) addItem(textItem(fileTypeText(type)));

  // The size says something about a file you would download; a web page's is its markup.
  const sizeStr = type === "html" ? "" : formatFileSize(d.content_length, getLocale());
  if (sizeStr) addItem(textItem(sizeStr));

  // view count (only while search logging is on)
  const clickCount = Number(d.click_count);
  if (features.search_log_enabled && clickCount > 0) {
    addItem(textItem(t(viewCountKey(clickCount), { n: clickCount })));
  }

  // collapsed docs link: the documents the hit stands for
  const collapsedCount = Number(d.collapsed_docs_count);
  if (collapsedCount > 1 && d.collapsed_docs_group) {
    const simLink = el("a", {
      className: "similar hd-meta-action d-print-none",
      text: t(COLLAPSE_LABELS[features.collapse_type] || COLLAPSE_LABELS.minhash, { count: collapsedCount }),
      attrs: { href: "#" }
    });
    simLink.addEventListener("click", ev => {
      ev.preventDefault();
      state.collapseGroup = d.collapsed_docs_group;
      state.start = 0;
      state.offset = 0;
      // A history entry of its own: Back returns to the folded results.
      syncUrlParams(true);
      runSearch();
    });
    addItem(simLink);
  }

  // The cached copy, when the page has one (absent for most non-HTML files and for pages over
  // crawler.document.cache.max.size). The name carries the title: N identical "Cache" links would
  // be N unnamed targets in a list of links.
  const cacheLink = cacheHref(d, state.highlightParams, state.q);
  if (cacheLink) {
    const link = el("a", {
      className: "hd-meta-action hd-cache-link d-print-none",
      attrs: { href: cacheLink, target: "_blank", rel: "noopener" }
    });
    link.appendChild(document.createTextNode(t("result.cache")));
    link.appendChild(el("span", { className: "visually-hidden", text: ": " + plainTitle(d) }));
    addItem(link);
  }

  // The copy-URL control: a real <button> (a bare icon is out of the accessibility tree and the
  // tab order), the glyph inside is decorative.
  if (features.clipboard_copy_icon) {
    const rawUrl = d.url_link || d.url || "";
    const copyIcon = el("i", {
      className: "far fa-copy url-copy",
      attrs: { "aria-hidden": "true" }
    });
    const copyBtn = el("button", {
      className: "url-copy-btn hd-meta-action d-print-none",
      attrs: { type: "button", "data-clipboard-text": rawUrl, "aria-label": t("result.copy_url") + ": " + rawUrl }
    });
    copyBtn.appendChild(copyIcon);
    const copyText = el("span", { className: "hd-copy-text", text: t("result.copy_url") });
    copyText.setAttribute("aria-hidden", "true");
    copyBtn.appendChild(copyText);
    copyBtn.addEventListener("click", () => {
      copyToClipboard(rawUrl).then(() => {
        copyIcon.classList.remove("url-copy", "far", "fa-copy");
        copyIcon.classList.add("url-copied", "fas", "fa-check");
        copyText.textContent = t("result.copied");
        copyBtn.setAttribute("aria-label", t("result.copied"));
        setTimeout(() => {
          copyIcon.classList.remove("url-copied", "fas", "fa-check");
          copyIcon.classList.add("url-copy", "far", "fa-copy");
          copyText.textContent = t("result.copy_url");
          copyBtn.setAttribute("aria-label", t("result.copy_url") + ": " + rawUrl);
        }, 2000);
      }).catch(() => { /* clipboard not available */ });
    });
    addItem(copyBtn);
  }

  // favorite button. Config flag is features.user_favorite. The star + favorite count are shown
  // to EVERYONE (guests included) when the feature is on, the count acting as a popularity signal;
  // adding a favorite requires login (a guest click opens the login modal in addFavorite()). So
  // gate display only on features.user_favorite, not on api.isAuthenticated().
  if (features.user_favorite) {
    const favBtn = el("button", {
      className: "btn btn-link btn-sm favorite-btn hd-meta-action",
      attrs: { type: "button", "aria-pressed": "false", "aria-label": t("result.favorite_add") }
    });
    const favIcon = el("i", { className: "far fa-star", attrs: { "aria-hidden": "true" } });
    favBtn.appendChild(favIcon);
    favBtn.dataset.count = String(d.favorite_count || 0);
    setFavoriteUi(favBtn, false, d.favorite_count || 0);
    addItem(favBtn);
  }

  body.appendChild(info);   // always present: the AI summary badge lands in it; an empty row is hidden by CSS

  // --- thumbnail (when the server makes them): beside the text, decorative ---
  if (d.thumbnail && features.thumbnail_enabled) {
    const thumbWrap = el("div", { className: "hd-thumb d-none d-sm-block" });
    const img = document.createElement("img");
    img.className = "thumbnail";
    img.setAttribute("loading", "lazy");
    img.setAttribute("alt", "");
    img.setAttribute("src",
      "thumbnail/?docId=" + encodeURIComponent(d.doc_id || "") +
      "&queryId=" + encodeURIComponent(queryId || ""));
    img.addEventListener("error", () => { thumbWrap.classList.add("d-none"); });
    thumbWrap.appendChild(img);
    li.appendChild(body);
    li.appendChild(thumbWrap);
    return li;
  }

  li.appendChild(body);
  return li;
}

/**
 * What the results-status banner says the results are "for": the query, or — for a
 * blank query such as a category tile's /search?q=&fields.label=x — the names of the
 * active labels (drawer fields.label or an ex_q label facet), resolved from
 * label_options like the current-filters badge. "" when there is neither, so the
 * caller picks the _noquery wording instead of rendering an empty {bq}.
 */
function resultsStatusSubject() {
  const q = (state.q || "").trim();
  if (q) return state.q;
  const cfg = api.getConfig() || {};
  const labels = [...new Set([...(state.fields.label || []), ...(state.facets.label || [])])];
  return labels.map(val => {
    const opt = (cfg.label_options || []).find(o => o.value === val);
    return opt ? (opt.name || opt.value) : val;
  }).join(", ");
}

/**
 * The visible h1 of the results view: "Results for X", X being the query or, for a blank-query
 * category browse, the category names; the plain heading when there is neither.
 */
function renderResultsHeading(subject) {
  const h1 = document.getElementById("results-heading");
  if (!h1) return;
  h1.textContent = subject ? t("search.results_heading", [subject]) : t("search.results_heading_noquery");
}

/**
 * C.1: Populate the results-status banner.
 * Uses _over variant when record_count_relation !== "EQUAL_TO", and the _noquery
 * variants when resultsStatusSubject() has nothing to put in {bq}.
 */
function renderResultsStatus(env) {
  const statusEl = document.getElementById("results-status");
  if (!statusEl) return;
  while (statusEl.firstChild) statusEl.removeChild(statusEl.firstChild);
  const count = env.record_count || 0;
  const start = env.start_record_number || 1;
  const end   = env.end_record_number   || 0;
  const isOver = env.record_count_relation && env.record_count_relation !== "EQUAL_TO";
  const bq = resultsStatusSubject();
  const statusKey = (bq ? "labels.search_result_status" : "labels.search_result_status_noquery")
    + (isOver ? "_over" : "");
  const values = { b0: count.toLocaleString(), b1: String(start), b2: String(end), bq };
  t(statusKey).split(/(\{b[012q]\})/).forEach(part => {
    const m = part.match(/^\{(b[012q])\}$/);
    if (m) {
      const b = document.createElement("b");
      b.textContent = values[m[1]] != null ? values[m[1]] : "";
      statusEl.appendChild(b);
    } else if (part) {
      statusEl.appendChild(document.createTextNode(part));
    }
  });

}

/**
 * C.2: Show/hide the similar-doc banner.
 */
function renderSimilarDocBanner() {
  const banner = document.getElementById("similar-doc-banner");
  if (!banner) return;
  // Clear previous content
  while (banner.firstChild) banner.removeChild(banner.firstChild);
  if (!state.collapseGroup) {
    banner.classList.add("d-none");
    banner.classList.remove("d-flex");
    return;
  }
  banner.classList.remove("d-none");
  banner.classList.add("d-flex");
  const statusKey = COLLAPSE_STATUS_LABELS[((api.getConfig() || {}).features || {}).collapse_type] || COLLAPSE_STATUS_LABELS.minhash;
  banner.appendChild(el("span", { text: t(statusKey) }));
  const closeBtn = el("button", {
    className: "btn-close ms-2",
    attrs: { type: "button", "aria-label": t(statusKey) }
  });
  closeBtn.addEventListener("click", () => {
    state.collapseGroup = "";
    state.start = 0;
    state.offset = 0;
    syncUrlParams(true);
    runSearch();
  });
  banner.appendChild(closeBtn);
}

/**
 * C.3: Render current-selection badge row (sort / num / lang / label).
 */
function renderCurrentFilters() {
  const ul = document.getElementById("current-filters");
  if (!ul) return;
  while (ul.firstChild) ul.removeChild(ul.firstChild);

  const cfg = api.getConfig() || {};
  const badges = [];

  // Sort
  if (state.sort) {
    const opt = (cfg.sort_options || []).find(o => o.value === state.sort);
    const name = opt ? t(opt.label_key || opt.value) : state.sort;
    badges.push({ name, targetId: "sortSearchOption" });
  }

  // Num (only show when it differs from the server's default page size)
  const defaultNum = Number(cfg.page_size_default) > 0 ? Number(cfg.page_size_default)
    : (cfg.num_options && cfg.num_options.length > 0 ? cfg.num_options[0] : 10);
  if (state.num !== Number(defaultNum)) {
    badges.push({ name: t("search.num_format", { num: state.num }), targetId: "numSearchOption" });
  }

  // Lang
  const selected = Array.isArray(state.lang) ? state.lang : (state.lang ? [state.lang] : []);
  selected.forEach(langVal => {
    const opt = (cfg.lang_options || []).find(o => o.value === langVal);
    const name = opt
      ? (t(opt.label_key || "labels.lang_" + opt.value) || opt.label || langVal)
      : langVal;
    badges.push({ name, targetId: "langSearchOption" });
  });

  // Label field filter
  (state.fields.label || []).forEach(val => {
    const opt = (cfg.label_options || []).find(o => o.value === val);
    const name = opt ? (opt.name || opt.value) : val;
    badges.push({ name, targetId: "labelSearchOption" });
  });

  if (badges.length === 0) return;

  badges.forEach(badge => {
    const li = el("li", { className: "list-inline-item" });
    const btn = el("button", {
      className: "badge bg-secondary border-0",
      text: badge.name,
      attrs: { type: "button" }
    });
    btn.classList.add("cursor-pointer");
    btn.addEventListener("click", () => {
      const target = document.getElementById(badge.targetId);
      if (target) target.focus();
    });
    li.appendChild(btn);
    ul.appendChild(li);
  });
}

function renderResults(env) {
  const list = document.getElementById("results");
  const meta = document.getElementById("results-meta");
  const empty = document.getElementById("empty-state");
  list.innerHTML = "";   // empty-string literal — clears children, no untrusted data
  const data = env.data || [];
  // C.2: always refresh similar-doc banner (hides when state.collapseGroup is cleared)
  renderSimilarDocBanner();
  // related_query / related_contents ship with EVERY search response
  // (SearchHandler.java:156-157) and the standalone /related-queries and
  // /related-content endpoints just re-invoke the same helpers. Reading them
  // from the response we already hold removes two round-trips per search.
  // Rendered unconditionally (before the zero-result branch below) because
  // they are populated regardless of hit count — same as the old loadRelated()
  // call, which ran after renderResults() no matter how many hits came back.
  renderRelatedQueries(env.related_query || []);
  renderBestBet(env);
  if (data.length === 0) {
    const dnm = document.getElementById("empty-did-not-match");
    if (dnm) {
      // A filter-only search (a category tile, ?fields.label=x) has no keyword to quote: name its
      // categories, or say plainly that nothing was found when there is nothing to name either.
      const subject = resultsStatusSubject();
      dnm.textContent = subject ? t("search.did_not_match", [subject]) : t("search.no_results");
    }
    // A partial result with no hit (e.g. the search engine could not be reached) says nothing about
    // whether a document matches: the warning above the results is shown alone, not "did not match".
    empty.classList.toggle("d-none", !!env.partial);
    // Nothing to count and nothing to sort: the toolbar goes with the results.
    const toolbar = document.getElementById("subheader");
    if (toolbar) toolbar.classList.add("d-none");
    // The hidden status region says what the visible empty state says, so it is announced.
    meta.textContent = env.partial || !dnm ? "" : dnm.textContent;
    const statusEl = document.getElementById("results-status");
    if (statusEl) statusEl.textContent = "";
    // The popular words of the empty state are fetched here, when it is shown: the home view has
    // its own request, and the pages that never show this state need none. A partial result with no
    // hit does not show the state.
    if (!env.partial) loadPopularWords();
    return;
  }
  empty.classList.add("d-none");
  // C.1: populate the result-status banner
  renderResultsStatus(env);
  const toolbarEl = document.getElementById("subheader");
  if (toolbarEl) toolbarEl.classList.remove("d-none");
  // #results-meta is intentionally left empty on success; status line (#results-status)
  // is the canonical count display. Error/network paths below still write to it.
  meta.textContent = "";
  // Reflect the server queryId / requestedTime into the hidden #queryId / #rt
  // fields (JSP parity: searchResults.jsp hidden inputs).
  const queryIdEl = document.getElementById("queryId");
  if (queryIdEl) queryIdEl.value = env.query_id || "";
  const rtEl = document.getElementById("rt");
  if (rtEl) rtEl.value = String(state.requestedTime || "");
  // Pass 1-based order; buildResultCard derives the 0-based data-order and
  // /go/ order from it.
  data.forEach((d, idx) => list.appendChild(buildResultCard(d, env.query_id, idx + 1)));
  list.querySelectorAll("li[data-doc-id]").forEach(li => {
    const btn = li.querySelector(".favorite-btn");
    const docId = li.dataset.docId;
    if (!btn || !docId) return;
    btn.addEventListener("click", () => addFavorite(docId, btn, li.dataset.queryId || ""));
  });
  // Bulk-sync the *per-user* favorited state (solid vs outline star) for all result cards in
  // one request (Feature 5). Only logged-in users can own favorites (adding requires login),
  // so gate this on api.isAuthenticated() — a guest has nothing to sync. The star itself and
  // its count are still rendered for guests above; this only flips already-favorited stars to
  // the solid icon for the signed-in user.
  const favEnabled = !!(api.getConfig()?.features?.user_favorite) && api.isAuthenticated();
  if (favEnabled && env.query_id) syncFavorites(env.query_id);
}

/**
 * Take the previous search's output off the page, leaving what a fresh load of the same
 * URL shows when the server rejects the request: no result cards, status line, featured
 * answer, pager, facet sidebar or related searches. The error banner is the caller's.
 */
function clearResultsView() {
  summary.cancel();
  ["results", "results-status", "pagination",
    "facet-body", "facet-body-mobile", "active-chips"].forEach(id => {
    const node = document.getElementById(id);
    if (node) while (node.firstChild) node.removeChild(node.firstChild);
  });
  ["subfooter", "empty-state", "results-warning", "subheader",
    "facet-toggle-wrap", "active-chips"].forEach(id => {
    const node = document.getElementById(id);
    if (node) node.classList.add("d-none");
  });
  const facetBody = document.getElementById("facet-body");
  if (facetBody) facetBody.classList.remove("d-md-block");
  const facetAside = document.getElementById("facet-aside");
  if (facetAside) facetAside.hidden = true;
  renderRelatedQueries([]);
  renderBestBet({});
}

/**
 * Empties the results view for a search that is starting, before its first await: the previous
 * search's results, counts, pages, filters and featured answer are never shown under the new
 * heading while the answer is awaited. The toolbar (with the sort), the filter column and the open
 * filter drawer stay where they are, empty, so nothing jumps and the focus is not lost.
 */
function resetResultsView() {
  const drawer = document.getElementById("facetOffcanvas");
  if (drawer && drawer.classList.contains("show") && drawer.contains(document.activeElement)) {
    drawer.focus({ preventScroll: true });
  }
  for (const id of ["results", "results-status", "results-meta", "pagination", "facet-body",
    "facet-body-mobile", "active-chips", "current-filters", "popular-words"]) {
    const node = document.getElementById(id);
    if (node) node.replaceChildren();
  }
  for (const id of ["subfooter", "empty-state", "results-warning", "search-error",
    "facet-toggle-wrap", "active-chips"]) {
    const node = document.getElementById(id);
    if (node) node.classList.add("d-none");
  }
  const facetBody = document.getElementById("facet-body");
  if (facetBody) facetBody.classList.remove("d-md-block");
  // renderSimilarDocBanner() draws the banner of the new search when its answer is in.
  const banner = document.getElementById("similar-doc-banner");
  if (banner) {
    banner.replaceChildren();
    banner.classList.remove("d-flex");
    banner.classList.add("d-none");
  }
  for (const id of ["queryId", "rt"]) {
    const node = document.getElementById(id);
    if (node) node.value = "";
  }
  state.highlightParams = "";
  renderRelatedQueries([]);
  renderBestBet({});
}

/** The results view is being left: what the search under way answers belongs to no page. */
export function cancelSearch() {
  searchGeneration++;
  if (currentSearchAbort) currentSearchAbort.abort();
  summary.cancel();
  showSearchLoading(false);
}

/**
 * Toggle the in-flight search loading indicator (#search-loading).
 * Gives sighted users visible feedback during a /search request; cache and chat
 * already have loading states, search did not.
 */
function showSearchLoading(show) {
  const el = document.getElementById("search-loading");
  if (el) el.classList.toggle("d-none", !show);
  // The regions waiting for the answer are dimmed by the stylesheet (after a short delay, so a
  // quick search does not flicker) and cannot be clicked.
  document.body.classList.toggle("hd-busy", show);
}

/**
 * The ex_q clauses of the current filters, in request order: facet field selections
 * (label:<value>), facet query views, then the clauses that came with the URL.
 *
 * @returns {string[]}
 */
function exQClauses() {
  const clauses = [];
  for (const [field, values] of Object.entries(state.facets)) {
    (values || []).forEach(v => clauses.push(field + ":" + v));
  }
  if (Array.isArray(state.facetQueries)) clauses.push(...state.facetQueries);
  if (Array.isArray(state.exQ)) clauses.push(...state.exQ);
  return clauses;
}

/**
 * A non-negative integer, else 0: the paging offset a response or a URL carries.
 * @param {*} v
 * @returns {number}
 */
function nonNegativeInt(v) {
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

/**
 * Keep the address bar's start=, offset= and ex_q= in step with state.start and the facet
 * selections, as the JSP paging and facet links did, so reload, back/forward and a
 * shared link land on the same page with the same filters (runFromUrl reads them
 * back).
 *
 * @param {boolean} push - add a history entry (paging) instead of correcting the
 *                         current one (a filter change resetting to the first page)
 */
function syncUrlParams(push) {
  const params = new URLSearchParams(location.search);
  const clauses = exQClauses();
  const current = params.getAll("ex_q");
  const sameExQ = current.length === clauses.length && current.every((v, i) => v === clauses[i]);
  // offset= rides along with a deep start only: it is what makes that page exact.
  const urlOffset = state.start > 0 ? state.offset : 0;
  // fields.* the URL names follow state.fields too: removing a category chip or resetting the filters
  // clears state.fields, and a URL that still named the category would bring it back on reload,
  // Back or a shared link. A default label that is only in state (not in the URL) is left out.
  const urlFields = [...new Set([...params.keys()].filter(k => k.startsWith("fields.")))];
  const wantFields = name => (state.fields[name] || []).filter(v => v !== "");
  const sameFields = urlFields.every(key => {
    const have = params.getAll(key).filter(v => v !== "");
    const want = wantFields(key.slice("fields.".length));
    return have.length === want.length && have.every((v, i) => v === want[i]);
  });
  // The similar-documents group is in the URL the same way (runFromUrl reads it back).
  const sameGroup = (params.get("collapse_group") || "") === (state.collapseGroup || "");
  // So are the language and location filters, which the filter chips can remove.
  const wantLang = (Array.isArray(state.lang) ? state.lang : []).filter(v => v !== "");
  const haveLang = params.getAll("lang").filter(v => v !== "");
  const sameLang = haveLang.length === wantLang.length && haveLang.every((v, i) => v === wantLang[i]);
  const wantPoint = state.geo.lat && state.geo.lon && state.geo.distance ? state.geo.lat + "," + state.geo.lon : "";
  const havePoint = (params.get("geo.location.point") || "").split(",").map(v => v.trim()).join(",");
  const sameGeo = havePoint === wantPoint
    && (params.get("geo.location.distance") || "").trim() === (wantPoint ? state.geo.distance : "");
  if ((Number(params.get("start")) || 0) === state.start && nonNegativeInt(params.get("offset")) === urlOffset
    && sameExQ && sameFields && sameGroup && sameLang && sameGeo) return;
  if (!sameLang) {
    params.delete("lang");
    wantLang.forEach(v => params.append("lang", v));
  }
  if (!sameGeo) {
    if (wantPoint) {
      params.set("geo.location.point", wantPoint);
      params.set("geo.location.distance", state.geo.distance);
    } else {
      params.delete("geo.location.point");
      params.delete("geo.location.distance");
    }
  }
  if (!sameGroup) {
    if (state.collapseGroup) params.set("collapse_group", state.collapseGroup); else params.delete("collapse_group");
  }
  if (state.start > 0) params.set("start", String(state.start)); else params.delete("start");
  if (urlOffset > 0) params.set("offset", String(urlOffset)); else params.delete("offset");
  if (!sameFields) {
    urlFields.forEach(key => {
      params.delete(key);
      wantFields(key.slice("fields.".length)).forEach(v => params.append(key, v));
    });
  }
  if (!sameExQ) {
    params.delete("ex_q");
    clauses.forEach(v => params.append("ex_q", v));
  }
  const qs = params.toString();
  const url = location.pathname + (qs ? "?" + qs : "");
  if (push) history.pushState(historyState(null), "", url); else history.replaceState(historyState(null), "", url);
}

/**
 * Rendering a search replaces the pager, the facet entries and the results. A keyboard user who
 * pressed one of them (Enter on Next or on a facet entry) is left with the focus on <body>: the next
 * Tab starts at the top of the page and a screen reader says nothing. The focus goes to the count
 * line, which tells what the new page holds, or to the view when there is no count line (no hits).
 * Only a focus that sat on an element the render has removed is restored: a page opened by its
 * address has the focus on <body> from the start, and moving it would make the first Tab skip the
 * skip link and the header.
 *
 * @param {Element|null} before the element that had the focus when the search started
 */
function restoreLostFocus(before, drawerIndex = -1) {
  if (!before || before.isConnected) return;
  // Below 768px the filters are in the open drawer, which stays open for the next pick: the focus
  // stays in it, on the entry now in the place of the one pressed, never on the page behind it.
  const drawer = document.getElementById("facetOffcanvas");
  if (drawerIndex >= 0 && drawer && drawer.classList.contains("show")) {
    const entries = drawer.querySelectorAll("#facet-body-mobile a");
    const target = entries[Math.min(drawerIndex, entries.length - 1)] || drawer;
    if (!target.hasAttribute("href") && !target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
    target.focus({ preventScroll: true });
    return;
  }
  const active = document.activeElement;
  if (active && active !== document.body && active !== document.documentElement) return;
  const status = document.getElementById("results-status");
  const target = status && status.textContent ? status : document.getElementById("results-view");
  if (!target) return;
  if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
  target.focus({ preventScroll: true });
}

/**
 * True when the state holds something to search for: a keyword, a field filter, a geo
 * circle, an ex_q clause or an advanced-search condition. sort/num/lang are query modifiers,
 * not a search on their own.
 */
function hasSearchCondition() {
  // Removing the last value of a field leaves an empty list under its name: no filter.
  const hasFields = Object.values(state.fields).some(v => Array.isArray(v) && v.some(x => x !== ""));
  const hasGeo = !!(state.geo.lat && state.geo.lon && state.geo.distance);
  const hasExQ = exQClauses().length > 0;
  // JSP parity (SearchRequestParams.hasConditionQuery): these advanced-search conditions
  // are a search on their own; as.occt only narrows one.
  const hasConditions = ["q", "epq", "oq", "nq", "timestamp", "sitesearch", "filetype"]
    .some(name => (state.as[name] || []).length > 0);
  return !!(state.q || hasFields || hasGeo || hasExQ || hasConditions);
}

async function runSearch() {
  // Resetting or removing the last filter of a filter-only search leaves nothing to search for:
  // go to the top page instead of asking the server for an empty query (which finds nothing
  // and prints "no match for ''" under a URL that still names the old filter).
  if (!hasSearchCondition()) {
    navigate("./");
    return;
  }
  const focusBefore = document.activeElement;
  const drawerIndex = [...document.querySelectorAll("#facet-body-mobile a")].indexOf(focusBefore);
  syncUrlParams(false);
  // Cancel any in-flight request before issuing a new one.
  if (currentSearchAbort) currentSearchAbort.abort();
  currentSearchAbort = new AbortController();
  const signal = currentSearchAbort.signal;
  const gen = ++searchGeneration;
  // The previous search's AI summary describes a query that is no longer on screen.
  summary.cancel();
  // Record the request time before the call so /go/ URLs embedded in result
  // cards carry the correct rt parameter (mirrors JSP #rt hidden field).
  state.requestedTime = Date.now();
  // WCAG 2.4.2: the tab title names the search: the query or, for a blank-query category
  // browse (a home tile), the category names the status line also uses, else the site title.
  const titleSubject = resultsStatusSubject();
  document.title = pageTitle(titleSubject, siteNameOf(api.getConfig()), t);
  // The h1 of the page names the search too. Set here, synchronously, so the focus that a route
  // change moves to the first heading announces this search and not the previous one.
  renderResultsHeading(titleSubject);
  // Synchronous, before the first await: the previous search's results are never painted for the new one.
  resetResultsView();
  showSearchLoading(true);
  try {
    const params = { q: state.q, start: state.start, num: state.num };
    // The deep pages of a fused query are exact only with the offset the previous response returned.
    if (state.start > 0 && state.offset > 0) params.offset = state.offset;
    if (state.sort) params.sort = state.sort;
    // state.lang is string[] — send as repeated lang= params (empty array → omit).
    if (Array.isArray(state.lang) && state.lang.length > 0) {
      params.lang = state.lang;
    }
    if (state.collapseGroup) params.collapse_group = state.collapseGroup;
    for (const [name, values] of Object.entries(state.as)) params["as." + name] = values;
    // Explicit field filters (state.fields: the URL, the label dropdown, the default labels)
    // become one deduplicated fields.* param per field; the API ORs the values of a field.
    // Facet selections (state.facets) are sent as ex_q clauses instead, which AND: facet
    // counts are computed within the current filters, so a facet click must narrow the
    // search (JSP parity: searchResults.jsp facet links add ex_q=label:<value>). Merging
    // them into fields.* would widen the search to "default label OR clicked label".
    const fieldSets = {};
    for (const [field, values] of Object.entries(state.fields)) {
      if (Array.isArray(values)) {
        values.forEach(v => { (fieldSets[field] = fieldSets[field] || new Set()).add(v); });
      }
    }
    for (const [field, valueSet] of Object.entries(fieldSets)) {
      valueSet.forEach(v => { (params["fields." + field] = params["fields." + field] || []).push(v); });
    }
    // Facet selections, facet query views (SRCH-4) and the URL's other ex_q clauses
    // (ADV-2, e.g. an advanced-search time range).
    const exQ = exQClauses();
    if (exQ.length > 0) params["ex_q"] = exQ;
    // GEO-1: emit geo params when all three are present
    if (state.geo && state.geo.lat !== "" && state.geo.lon !== "" && state.geo.distance !== "") {
      params["geo.location.point"] = state.geo.lat + "," + state.geo.lon;
      params["geo.location.distance"] = state.geo.distance;
    }
    // Request the same facets the JSP sidebar renders: the "label" field facet plus
    // every configured facet-query view (timestamp / size / filetype ranges). Without
    // these the API returns no facet data, so the query-view groups render empty and
    // the sidebar is effectively dead (JSP parity: query.facet.fields + .queries).
    const cfgFacet = api.getConfig() || {};
    params["facet.field"] = ["label"];
    const facetQueryValues = [];
    (cfgFacet.facet_views || []).forEach(v =>
      (v.queries || []).forEach(qy => { if (qy && qy.value) facetQueryValues.push(qy.value); }));
    if (facetQueryValues.length > 0) params["facet.query"] = facetQueryValues;
    // The label names of the place line come with the search, not after it: the cards are built
    // from the response, so the names are asked for in parallel (loadLabels() never rejects).
    const searchPromise = api.get("/search", params, { signal });
    const labelsPromise = loadLabels();
    const env = await searchPromise;
    const labels = await labelsPromise;
    // A response that outlived its search (superseded, or the results view was left) changes nothing.
    if (!isCurrentSearch(gen)) return;
    labelNames.clear();
    labels.forEach(l => { if (l && l.value) labelNames.set(l.value, l.label || ""); });
    // The offset belongs to the query: the latest response is authoritative, and the address
    // bar and the page links below follow it.
    const prevOffset = state.offset;
    state.offset = nonNegativeInt(env.offset);
    if (state.offset !== prevOffset) syncUrlParams(false);
    // Prefer the server-supplied requested_time when available (more accurate).
    if (env.requested_time) state.requestedTime = env.requested_time;
    // A.5: store server-supplied highlight params for cache link construction.
    state.highlightParams = (typeof env.highlight_params === "string" && env.highlight_params) ? env.highlight_params : "";
    // A.6: show/hide the warning banner above the results. JSP parity
    // (FessSearchAction.hookBefore): say so when the user's group and role permissions are
    // still loading or failed to load, since the results may then be incomplete. A timeout
    // and a failed shard are different causes; a partial result that names neither is not
    // called a timeout.
    const warningEl = document.getElementById("results-warning");
    if (warningEl) {
      const warnings = [];
      if (env.permission_state === "PENDING") warnings.push(t("errors.user_permissions_loading"));
      else if (env.permission_state === "FAILED") warnings.push(t("errors.user_permissions_unavailable"));
      if (env.partial) {
        if (env.timed_out) warnings.push(t("labels.process_time_is_exceeded"));
        if (env.shard_failed || !env.timed_out) warnings.push(t("labels.search_partially_failed"));
      }
      if (warnings.length > 0) {
        warningEl.textContent = warnings.join(" ");
        warningEl.classList.remove("d-none");
      } else {
        warningEl.classList.add("d-none");
      }
    }
    renderResults(env);
    // The AI summary starts only now, so the results never wait for it. It is a no-op unless
    // features.ai_summary_enabled is on, and it asks for nothing the visible list is not
    // made of: no later page, language filter, sort, collapse group, advanced or geo condition.
    summary.start({
      q: state.q,
      hits: (env.data || []).length,
      firstPage: state.start === 0,
      plain: !state.collapseGroup && !state.sort && !(Array.isArray(state.lang) && state.lang.length > 0)
        && Object.keys(state.as).length === 0
        && !(state.geo && (state.geo.lat !== "" || state.geo.lon !== "" || state.geo.distance !== "")),
      fields: state.fields,
      extraQueries: exQClauses()
    });
    renderPagination(env);
    renderFacets(env, labels);
    renderActiveChips();
    renderCurrentFilters();
    restoreLostFocus(focusBefore, drawerIndex);
    // Hide inline validation error box on successful results.
    const eb = document.getElementById("search-error");
    if (eb) eb.classList.add("d-none");
    document.dispatchEvent(new CustomEvent("fess:search:after", { detail: env }));
  } catch (e) {
    if (!isCurrentSearch(gen)) return; // superseded or left: the newer search (or the other view) owns the UI
    if (e && e.name === "AbortError") return;
    const errBox = document.getElementById("search-error");
    // A failed search has nothing to show, whatever the failure (rejected, server error, network):
    // the toolbar and the filter column go as well.
    clearResultsView();
    // The facet entry or pager link the user pressed went with it: the focus goes to the view.
    restoreLostFocus(focusBefore, drawerIndex);
    if (e && (e.code === "invalid_request" || e.code === "INVALID_REQUEST" || e.httpStatus === 400)) {
      if (errBox) { errBox.textContent = e.message || t("error.invalid_request"); errBox.classList.remove("d-none"); }
      else { document.getElementById("results-meta").textContent = e.message || t("error.invalid_request"); }
      return;
    }
    // Network/server/auth failures: surface in the VISIBLE banner too. Previously these wrote
    // only to the screen-reader-only #results-meta sink, so a sighted user saw nothing when a
    // search failed with a 500 or a dropped connection. Fall back to #results-meta when a
    // theme has no visible banner.
    const msg = (e && e.name === "NetworkError") ? t("error.network")
              : (e && (e.code === "auth_required" || e.code === "AUTH_REQUIRED")) ? t("error.auth_required")
              : t("error.server");
    if (errBox) { errBox.textContent = msg; errBox.classList.remove("d-none"); }
    else { const meta = document.getElementById("results-meta"); if (meta) meta.textContent = msg; }
    // The session is gone: app.js asks for login again when the site requires it.
    if (e && (e.code === "auth_required" || e.code === "AUTH_REQUIRED")) {
      document.dispatchEvent(new CustomEvent("fess:auth:required"));
    }
  } finally {
    // Only the latest search clears the spinner; a newer search keeps its own running.
    if (isCurrentSearch(gen)) showSearchLoading(false);
  }
}

let suggestTimer = null;
/** Bumped whenever a suggest answer still to come must not open the list (see cancelPendingSuggest). */
let suggestSeq = 0;
let suggestIndex = -1;
/** Guard: prevent duplicate fess:route:change listener registration. */
let routeListenerAttached = false;

function renderSuggestItems(items) {
  const dropdown = document.getElementById("suggest-dropdown");
  // Clear by removing child nodes — avoids innerHTML with any dynamic string.
  while (dropdown.firstChild) dropdown.removeChild(dropdown.firstChild);
  items.forEach((it, i) => {
    const li = el("li", {
      className: "list-group-item",
      text: it.text || "",
      attrs: { role: "option", id: "suggest-item-" + i, "aria-selected": "false" },
      dataset: { idx: i, text: it.text || "" }
    });
    dropdown.appendChild(li);
  });
}

/**
 * @param {string} q - the trimmed query
 * @param {() => boolean} [isCurrent] - asked once the response is in; false drops the response
 */
async function showSuggest(q, isCurrent = () => true) {
  const dropdown = document.getElementById("suggest-dropdown");
  const inp = document.getElementById("query");
  if (!q || q.length < 1) {
    dropdown.classList.add("d-none");
    while (dropdown.firstChild) dropdown.removeChild(dropdown.firstChild);
    if (inp) inp.setAttribute("aria-expanded", "false");
    return;
  }
  try {
    const suggestParams = { q, num: 10, fn: ["_default", "content", "title"] };
    if (Array.isArray(state.lang) && state.lang.length > 0) suggestParams.lang = state.lang;
    const labelFilters = (state.fields && state.fields.label) || [];
    if (labelFilters.length > 0) suggestParams.label = labelFilters;
    const env = await api.get("/suggest-words", suggestParams);
    if (!isCurrent()) return;
    const items = env.suggest_words || [];
    if (items.length === 0) {
      dropdown.classList.add("d-none");
      if (inp) inp.setAttribute("aria-expanded", "false");
      return;
    }
    renderSuggestItems(items);
    dropdown.classList.remove("d-none");
    if (inp) inp.setAttribute("aria-expanded", "true");
    suggestIndex = -1;
  } catch { /* swallow — suggest is best-effort */ }
}

function hideSuggest() {
  const dropdown = document.getElementById("suggest-dropdown");
  const inp = document.getElementById("query");
  dropdown.classList.add("d-none");
  if (inp) { inp.setAttribute("aria-expanded", "false"); inp.removeAttribute("aria-activedescendant"); }
  suggestIndex = -1;
}

/**
 * Drop the fetch that typing scheduled and make the answer of one already sent stale, so that
 * neither opens the list after Escape, after the box lost focus or after a newer keystroke.
 */
function cancelPendingSuggest() {
  if (suggestTimer) { clearTimeout(suggestTimer); suggestTimer = null; }
  suggestSeq++;
}

/** Unmark the highlighted entry of a suggest list that stays on screen. */
function dropHighlight(input, dropdown) {
  dropdown.querySelectorAll('[role="option"]').forEach(it => {
    it.classList.remove("active");
    it.setAttribute("aria-selected", "false");
  });
  input.removeAttribute("aria-activedescendant");
}

/** How long after a header search the same search submitted again counts as a double submit. */
const REPEAT_SUBMIT_MS = 3000;
let lastSubmitAt = 0;

/**
 * Double-submit guard of the header search form (a double click, a held Enter): true when `query`
 * is exactly the query string of the page that is shown and a header search ran less than 3 s ago,
 * so submitting again would only push the same entry onto the history and repeat the request.
 * Any other submit (another query or option, or the same one once the page has moved on) is let through.
 *
 * The JSP page disabled the submit button for 3 s (BUTTON_DISABLE_DURATION). Here the page does not
 * reload, and a disabled default button makes the browser skip the implicit submission, so Enter in the
 * query box did nothing for 3 s after every search, whatever was typed. The button stays enabled.
 *
 * @param {string} query - the query string of the search about to run, with its leading "?"
 * @returns {boolean}
 */
export function isRepeatedSubmit(query) {
  const now = Date.now();
  if (now - lastSubmitAt < REPEAT_SUBMIT_MS && location.search === query) return true;
  lastSubmitAt = now;
  return false;
}

/**
 * ADV-4: Reusable suggest wiring — attach autocomplete to any text input and dropdown list.
 * Calls /suggest-words with the same shape as showSuggest; renders with createElement/textContent only.
 *
 * @param {HTMLInputElement} input    - the text field to attach to
 * @param {HTMLElement}      dropdown - a <ul> that will be populated with <li> suggestions
 * @param {{ lang?: string[] | { length: number } }} [opts] - options; opts.lang can be a getter
 */
export function attachSuggest(input, dropdown, opts = {}) {
  if (!input || !dropdown) return;
  let timer = null;
  let seq = 0; // bumped whenever an answer still to come must not open the list
  let active = -1;
  // Drop the fetch that typing scheduled and make the answer of one already sent stale.
  const cancelPending = () => {
    if (timer) { clearTimeout(timer); timer = null; }
    seq++;
  };
  const clear = () => {
    while (dropdown.firstChild) dropdown.removeChild(dropdown.firstChild);
    dropdown.classList.add("d-none");
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
    active = -1;
  };
  const choose = (text) => {
    input.value = text;
    clear();
    // submitOnSelect: opt-in flag — submit the form after filling the input, matching
    // default-JSP suggestor.js and the results-page header suggest behavior.
    // Advanced search does not pass this flag and keeps the fill-only path.
    if (opts.submitOnSelect) {
      const form = input.form || input.closest("form");
      if (form) { form.dispatchEvent(new Event("submit")); }
      return;
    }
    input.focus();
  };
  const render = async (q, isCurrent) => {
    if (!q || q.length < 1) { clear(); return; }
    try {
      const params = { q, num: 10, fn: ["_default", "content", "title"] };
      const lang = typeof opts.lang === "function" ? opts.lang() : opts.lang;
      if (Array.isArray(lang) && lang.length > 0) params.lang = lang;
      const env = await api.get("/suggest-words", params);
      if (!isCurrent()) return;
      const items = env.suggest_words || [];
      while (dropdown.firstChild) dropdown.removeChild(dropdown.firstChild);
      if (items.length === 0) { clear(); return; }
      items.forEach((it, i) => {
        const li = document.createElement("li");
        li.className = "list-group-item";
        li.setAttribute("role", "option");
        li.id = input.id + "-suggest-" + i;
        li.textContent = it.text || "";
        li.addEventListener("mousedown", (e) => { e.preventDefault(); choose(it.text || ""); });
        dropdown.appendChild(li);
      });
      dropdown.classList.remove("d-none");
      input.setAttribute("aria-expanded", "true");
      input.removeAttribute("aria-activedescendant");
      active = -1;
    } catch { /* best-effort */ }
  };
  input.addEventListener("input", () => {
    // An answer for the text before this keystroke must not replace the list of this one.
    cancelPending();
    active = -1;
    dropHighlight(input, dropdown);
    const v = input.value.trim();
    const mine = seq;
    timer = setTimeout(() => render(v, () => mine === seq), 150);
  });
  // ArrowDown/ArrowUp walk the list (aria-selected + aria-activedescendant), Enter takes the
  // highlighted entry and Escape closes the list; without a highlighted entry Enter submits as usual.
  input.addEventListener("keydown", ev => {
    // An IME conversion owns these keys until it is confirmed (Safari reports the confirming
    // Enter with isComposing already false, but still keyCode 229).
    if (ev.isComposing || ev.keyCode === 229) return;
    // Shift+Tab, Shift+arrows and other modified keys keep the browser's meaning.
    if (ev.ctrlKey || ev.metaKey || ev.shiftKey) return;
    const items = dropdown.querySelectorAll(".list-group-item");
    const listShown = items.length > 0 && !dropdown.classList.contains("d-none");
    if (ev.key === "Escape") {
      // A fetch that typing scheduled, or one already on the wire, would open the list after
      // Escape, also when no list is shown yet.
      cancelPending();
      if (!listShown) return;
      // type=search clears the box on Escape unless the key is prevented.
      ev.preventDefault();
      clear();
      return;
    }
    if (!listShown) return;
    if (ev.key === "Enter" && active >= 0) { ev.preventDefault(); choose(items[active].textContent); return; }
    if (ev.key !== "ArrowDown" && ev.key !== "ArrowUp") return;
    ev.preventDefault();
    active = ev.key === "ArrowDown" ? (active + 1) % items.length : (active <= 0 ? items.length - 1 : active - 1);
    items.forEach((it, i) => {
      it.classList.toggle("active", i === active);
      it.setAttribute("aria-selected", i === active ? "true" : "false");
    });
    input.setAttribute("aria-activedescendant", items[active].id);
  });
  // Leaving the box drops what is still to come at once; the list itself closes after a delay.
  input.addEventListener("blur", () => { cancelPending(); setTimeout(clear, 120); });
}

/**
 * H.4: Subscribe once to the fess:route:change event so that navigating away
 * from the search view (/, /search, /index) cancels any pending suggest timer
 * and collapses the dropdown.  The guard prevents double-registration if
 * attach() is ever called a second time (the `attached` flag above normally
 * stops that, but the guard is cheap insurance).
 */
function ensureRouteListener() {
  if (routeListenerAttached) return;
  routeListenerAttached = true;
  document.addEventListener("fess:route:change", (e) => {
    const path = (e.detail?.path || "").replace(/\/+$/, "") || "/";
    const inSearch = path === "/" || path === "/search" || path === "/index";
    if (!inSearch) {
      cancelPendingSuggest();
      const dropdown = document.getElementById("suggest-dropdown");
      if (dropdown) dropdown.classList.add("d-none");
    }
  });
}

// ─── Phase 3: Search option selects ──────────────────────────────────────────

/**
 * Task 3.1 — Populate the sort <select> from api config sort_options.
 * Uses fess_label-compatible keys directly as i18n keys (no mapping needed).
 */
function renderSortOptions() {
  const sel = document.getElementById("sortSearchOption");
  if (!sel) return;
  while (sel.firstChild) sel.removeChild(sel.firstChild);
  const cfg = api.getConfig() || {};
  const rawOpts = cfg.sort_options && cfg.sort_options.length > 0
    ? cfg.sort_options
    : [{ value: "score.desc", label_key: "labels.search_result_sort_score_desc" }];
  // The sort select of the results toolbar: the first entry is the default order, which the
  // server's sort_options already supplies as a leading value="" entry (labelled "Score"); a
  // list without one gets "Score" in front, so the select never reads "- Sort -".
  const opts = (rawOpts.length > 0 && (rawOpts[0].value == null || rawOpts[0].value === ""))
    ? rawOpts
    : [{ value: "", label_key: "search.menu_score" }, ...rawOpts];
  // "score.desc" is the default order under another name: one "Score" entry, not two.
  for (const o of opts.filter(o => o.value !== "score.desc")) {
    const opt = document.createElement("option");
    opt.value = o.value != null ? o.value : "";
    opt.textContent = t(o.label_key || o.value || "");
    sel.appendChild(opt);
  }
  sel.value = state.sort === "score.desc" ? "" : (state.sort || "");
}

/**
 * Task 3.2 — Populate the num <select> from api config num_options.
 */
function renderNumOptions() {
  const sel = document.getElementById("numSearchOption");
  if (!sel) return;
  while (sel.firstChild) sel.removeChild(sel.firstChild);
  const cfg = api.getConfig() || {};
  const nums = cfg.num_options && cfg.num_options.length > 0
    ? cfg.num_options
    : [10, 20, 50];
  for (const n of nums) {
    const opt = document.createElement("option");
    opt.value = String(n);
    opt.textContent = t("search.num_format", { num: n });
    sel.appendChild(opt);
  }
  sel.value = String(state.num || 10);
}

/**
 * Task 3.3 — Populate the lang <select multiple> from api config lang_options.
 * Parity with JSP: the lang select is multi-select so users can choose several
 * languages simultaneously. state.lang is string[] and is serialised as repeated
 * lang= query parameters.
 */
function renderLangOptions() {
  const sel = document.getElementById("langSearchOption");
  if (!sel) return;
  while (sel.firstChild) sel.removeChild(sel.firstChild);

  // Promote to multi-select with a visible size.
  sel.setAttribute("multiple", "");
  sel.setAttribute("size", "4");

  const cfg = api.getConfig() || {};
  const langs = cfg.lang_options || [];

  const selected = Array.isArray(state.lang) ? state.lang : (state.lang ? [state.lang] : []);

  // C.15: the server already prepends an "all" sentinel (value="all" or value="").
  // Add our own "All Languages" option only when the server does NOT provide one.
  const serverHasAll = langs.some(l => l.value === "all" || l.value === "" || l.value == null);
  if (!serverHasAll) {
    const allOpt = document.createElement("option");
    allOpt.value = "";
    allOpt.textContent = t("labels.searchoptions_all_langs");
    allOpt.selected = selected.length === 0;
    sel.appendChild(allOpt);
  }

  for (const lang of langs) {
    const rawVal = lang.value != null ? lang.value : "";
    // Treat server's "all" sentinel as the empty-state — map to value="" so it
    // behaves the same as our locally-added "All Languages" option.
    const optVal = rawVal === "all" ? "" : rawVal;
    const opt = document.createElement("option");
    opt.value = optVal;
    if (rawVal === "all" || rawVal === "") {
      opt.textContent = t("labels.searchoptions_all_langs");
      opt.selected = selected.length === 0;
    } else {
      opt.textContent = languageLabel(rawVal, lang.label || rawVal || "");
      opt.selected = selected.includes(optVal);
    }
    sel.appendChild(opt);
  }
}

/**
 * Task 3.4 — Build the label filter dropdown (checkbox list) using createElement only.
 * label_options: [{ value, name }] from api config.
 */
function renderLabelOptions() {
  // Parity with searchOptions.jsp label fieldset: a multi-select #labelSearchOption
  // shown only when display_label_type is enabled and label options exist.
  const sel = document.getElementById("labelSearchOption");
  const fieldset = document.getElementById("labelSearchOptionFieldset");
  if (!sel) return;
  labelsPicked = false; // the select is about to show the search on screen again
  const cfg = api.getConfig() || {};
  const labelOpts = cfg.label_options || [];
  const show = !!(cfg.features && cfg.features.display_label_type) && labelOpts.length > 0;
  if (fieldset) fieldset.classList.toggle("d-none", !show);
  while (sel.firstChild) sel.removeChild(sel.firstChild);
  if (!show) return;

  const selected = state.fields.label || [];
  for (const lo of labelOpts) {
    const opt = document.createElement("option");
    opt.value = lo.value != null ? lo.value : "";
    opt.textContent = lo.name || lo.value || "";
    opt.selected = selected.includes(opt.value);
    sel.appendChild(opt);
  }
}

/**
 * (Re-)initialise all search option selects from config. Safe to call multiple times.
 * Listeners are attached once in attach(); this only repopulates the options.
 */
function renderSearchOptions() {
  renderSortOptions();
  renderNumOptions();
  renderLangOptions();
  renderLabelOptions();
}

// ─────────────────────────────────────────────────────────────────────────────

/**
 * Trigger a fresh search with the current state without registering additional
 * event listeners. Safe to call from app.js after auth changes.
 */
export function refresh() {
  runSearch();
}

/**
 * C.16: Keep header and home search inputs in sync.
 * Call with the new query value whenever a view transition changes the canonical query.
 */
function syncSearchInputs(q) {
  const header = document.getElementById("query");
  const home   = document.getElementById("contentQuery");
  if (header) header.value = q;
  if (home)   home.value   = q;
}

/**
 * A.8: Read URL search parameters into state and run a fresh search.
 * Called by app.js on every route dispatch (including popstate / back-forward)
 * so the results always reflect the current URL.
 */
export function runFromUrl() {
  const params = new URLSearchParams(location.search);
  const q = params.get("q");
  // A keyword of spaces only is no keyword (the search box trims it before it navigates).
  state.q = (q || "").trim();
  state.start = Number(params.get("start")) || 0;
  state.offset = nonNegativeInt(params.get("offset"));
  // JSP parity (SearchAction, session attribute resultsPerPage): an explicit num is
  // remembered for this tab; a URL without one uses the remembered or default size.
  const numVal = Number(params.get("num"));
  if (numVal > 0) {
    state.num = numVal;
    rememberNum(numVal);
  } else {
    state.num = initialNum();
  }
  state.sort = params.get("sort") || "";
  // C.16: sync both inputs to reflect the URL query.
  syncSearchInputs(state.q);
  // GEO-1: hydrate geo state from URL params
  const geoPoint = params.get("geo.location.point") || "";
  const geoDistance = params.get("geo.location.distance") || "";
  if (geoPoint && geoDistance) {
    const [lat, lon] = geoPoint.split(",");
    state.geo = { lat: (lat || "").trim(), lon: (lon || "").trim(), distance: geoDistance.trim() };
    const latEl = document.getElementById("geo-lat"); if (latEl) latEl.value = state.geo.lat;
    const lonEl = document.getElementById("geo-lon"); if (lonEl) lonEl.value = state.geo.lon;
    const distEl = document.getElementById("geo-distance"); if (distEl) distEl.value = state.geo.distance;
  } else { state.geo = { lat: "", lon: "", distance: "" }; }
  // ADV-2: hydrate lang / fields.* / ex_q from URL (forwarded by advance search submit)
  state.lang = params.getAll("lang").filter(v => v !== "");
  // Facet selections (sidebar label facets and facet query views) travel in the URL as
  // ex_q clauses (see syncUrlParams), so every navigation re-derives them from the URL;
  // a URL without them (e.g. a search-options submit) clears them.
  state.facets = {};
  state.facetQueries = [];
  // The collapse group (collapse_group) is merged into the request. The SPA keeps it in memory,
  // but JSP result and paging links carry it in the URL, so take it from there and clear
  // it when the URL has none.
  state.collapseGroup = params.get("collapse_group") || "";
  state.fields = {};
  // Advanced-search conditions (as.q, as.epq, ...) arrive in URLs made by the JSP pages;
  // pass them to the API unchanged.
  state.as = {};
  for (const [key, value] of params.entries()) {
    if (value === "") continue;
    if (key.startsWith("fields.")) {
      const field = key.slice("fields.".length);
      (state.fields[field] = state.fields[field] || []).push(value);
    } else if (key.startsWith("as.")) {
      const name = key.slice("as.".length);
      (state.as[name] = state.as[name] || []).push(value);
    }
  }
  // Sort each ex_q clause back into the store its facet group reads, so the group shows it
  // active and a click removes it; any other clause (e.g. from advanced search) is kept as is.
  const facetQueryValues = new Set();
  ((api.getConfig() || {}).facet_views || []).forEach(v =>
    (v.queries || []).forEach(qy => { if (qy && qy.value) facetQueryValues.add(qy.value); }));
  state.exQ = [];
  for (const v of new Set(params.getAll("ex_q"))) {
    if (v === "") continue;
    if (v.startsWith("label:") && v.length > "label:".length) {
      (state.facets.label = state.facets.label || []).push(v.slice("label:".length));
    } else if (facetQueryValues.has(v)) {
      state.facetQueries.push(v);
    } else {
      state.exQ.push(v);
    }
  }
  // Run a search when a keyword OR any active filter is present in the URL (label /
  // other fields, geo, or ex_q). The classic JSP theme issues the request for
  // filter-only URLs such as /search?fields.label=fess, so mirror that here instead
  // of bailing on an empty keyword. sort/num/lang are query modifiers, not a search
  // on their own. Hydrating state above before this check also sets state.q to "" for
  // a filter-only URL, so a previous keyword can't leak into the next search:
  // runSearch() reads state.q, and the option-drawer Search button omits an empty q.
  if (!hasSearchCondition()) {
    // A blank query with no conditions (e.g. a sort/num/lang-only URL such as
    // /search?num=10) is not a search. JSP parity: SearchAction.doSearch() redirects
    // such requests to the top page via redirectToRoot(), so mirror that here. Without
    // this, the results view keeps showing the PREVIOUS query's results, because the
    // results DOM is re-rendered only when runSearch() runs and neither showView() nor
    // resetSearchState() clears it. Use replace: true so the empty /search entry does
    // not linger in history (matching the server-side redirect).
    navigate("./", { replace: true });
    return;
  }
  const cfg = api.getConfig();
  if (cfg) {
    // JSP parity (FessSearchAction.buildFormParams): apply the user's default labels when
    // the URL has no fields.label, and the default sort when it names no sort. This runs
    // after the empty-search check, so the defaults never turn an empty URL into a search.
    if (!params.has("fields.label") && Array.isArray(cfg.default_label_values) && cfg.default_label_values.length > 0) {
      state.fields.label = [...cfg.default_label_values];
    }
    if (!state.sort && cfg.default_sort) state.sort = cfg.default_sort;
    // Re-sync the search-options drawer selects (sort / num / lang / label) to the
    // freshly hydrated state. attach() renders them only once, so without this a
    // navigation (link click, back/forward, facet submit) would leave the selects
    // showing stale values. That matters now that the selects are applied on the
    // Search button: a stale displayed value would otherwise be written back into the
    // URL on the next submit, silently reverting the user's actual sort/num/lang.
    // Guarded on config so the option lists exist before we re-render them.
    renderSearchOptions();
  }
  runSearch();
}

/**
 * Reset all search state and the option-drawer DOM controls to their defaults.
 * Called when the SPA lands on the home view (logo click / "/") so that keyword,
 * label, language, count, sort and geo values from the previous search do not carry
 * over into the next one — JSP parity: returning to the search top clears the form.
 * Does NOT dispatch change events (unlike the drawer "Clear" button), so it never
 * triggers a search on the home view.
 */
export function resetSearchState() {
  // JSP parity (RootAction → buildFormParams): the home page starts from the remembered or
  // default page size and pre-selects the user's default labels and sort.
  const cfg = api.getConfig();
  const defaultLabels = cfg && Array.isArray(cfg.default_label_values) ? cfg.default_label_values : [];
  state.q = "";
  state.start = 0;
  state.offset = 0;
  state.num = initialNum();
  state.sort = (cfg && cfg.default_sort) || "";
  state.lang = [];
  state.collapseGroup = "";
  state.as = {};
  state.facets = {};
  state.fields = defaultLabels.length > 0 ? { label: [...defaultLabels] } : {};
  state.facetQueries = [];
  state.exQ = [];
  state.geo = { lat: "", lon: "", distance: "" };
  // Keep both keyword inputs (header #query / home #contentQuery) in sync and empty.
  syncSearchInputs("");
  // Drawer geo inputs + option selects (searchOptions.jsp).
  ["geo-lat", "geo-lon", "geo-distance"].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.value = "";
  });
  ["numSearchOption", "sortSearchOption", "langSearchOption", "labelSearchOption"].forEach(id => {
    const sel = document.getElementById(id);
    if (!sel) return;
    if (sel.multiple) {
      Array.from(sel.options).forEach(o => { o.selected = false; });
    } else {
      sel.selectedIndex = 0;
    }
  });
  // Show the defaults in the drawer selects once the option lists can be built. Reading the
  // selects back instead would turn the default sort into the empty placeholder.
  if (cfg) renderSearchOptions();
}

/** sessionStorage key of the page size last searched with (JSP: session attribute resultsPerPage). */
const NUM_STORAGE_KEY = "fess.search.num";

/**
 * Page size for a search whose URL has no num: the size remembered for this tab, capped at
 * page_size_max and rounded down to an offered num option (the smallest option when it is
 * below all of them); otherwise page_size_default; otherwise 10.
 */
export function initialNum() {
  const cfg = api.getConfig() || {};
  const pageSizeDefault = Number(cfg.page_size_default);
  const fallback = pageSizeDefault > 0 ? pageSizeDefault : 10;
  let stored = 0;
  try {
    stored = Math.trunc(Number(sessionStorage.getItem(NUM_STORAGE_KEY)));
  } catch { /* storage unavailable (e.g. blocked site data) */ }
  if (!(stored > 0)) return fallback;
  const max = Number(cfg.page_size_max);
  const capped = max > 0 ? Math.min(stored, max) : stored;
  const options = (cfg.num_options || []).map(Number).filter(n => n > 0).sort((a, b) => a - b);
  if (options.length === 0) return capped;
  const lower = options.filter(n => n <= capped);
  return lower.length > 0 ? lower[lower.length - 1] : options[0];
}

/** Remember the page size of an explicit search for this tab. */
function rememberNum(num) {
  try {
    sessionStorage.setItem(NUM_STORAGE_KEY, String(num));
  } catch { /* storage unavailable */ }
}

/** Forget the remembered page size (on logout, as the JSP session attribute ended with the session). */
export function forgetNum() {
  try {
    sessionStorage.removeItem(NUM_STORAGE_KEY);
  } catch { /* storage unavailable */ }
}

/**
 * Take what the previous user searched for off the page and out of this module; app.js calls it when
 * the signed-in user changes. The results view stays in the page while another view is shown, so
 * hiding it is not enough. The next search draws it again from the address.
 */
export function dropUserData() {
  cancelSearch(); // an answer still on its way must not bring any of it back
  // The names of that user's labels.
  labelNames.clear();
  // app.js has emptied the labels and defaults in the config: this takes them out of the state too.
  resetSearchState();
  resetResultsView();
  // The query in the no-result line.
  document.getElementById("empty-did-not-match")?.replaceChildren();
  // The header box suggestions were asked for as that user: drop an answer still to come, and the list.
  cancelPendingSuggest();
  hideSuggest();
  document.getElementById("suggest-dropdown")?.replaceChildren();
}

function ensureOsddLink() {
  const cfg = api.getConfig();
  // JSP parity (osddLink): emit the link only when the server serves the OpenSearch
  // description document (OsddHelper#hasOpenSearchFile).
  if (!cfg || !(cfg.features || {}).osdd_link) return;
  if (document.querySelector('link[rel="search"]')) return;
  const link = document.createElement("link");
  link.setAttribute("rel", "search");
  link.setAttribute("type", "application/opensearchdescription+xml");
  link.setAttribute("title", cfg.site_name || "Fess");
  link.setAttribute("href", "osdd");
  document.head.appendChild(link);
}

export function attach() {
  // Called from both main() (to wire the header form early) and the results route;
  // the second call is expected and idempotent, so return quietly (no warning noise).
  if (attached) {
    return;
  }
  attached = true;
  ensureOsddLink();
  ensureRouteListener(); // H.4: cancel suggest timer when navigating away
  const form = document.getElementById("search-form");
  const input = document.getElementById("query");
  const dropdown = document.getElementById("suggest-dropdown");
  if (form) {
    form.addEventListener("submit", ev => {
      ev.preventDefault();
      const q = input.value.trim();
      // A new query from the header search box starts a fresh search, so any facet
      // filters applied to the previous query are reset (they no longer apply).
      state.facets = {};
      state.fields = {};
      state.facetQueries = [];
      // A fetch that typing scheduled just before Enter would open the list over the results.
      cancelPendingSuggest();
      hideSuggest();
      // C.16: keep home-search-input in sync when submitting from the header
      syncSearchInputs(q);
      // Reflect the query in the address bar: build the /search URL from the new
      // query, carrying over current options (num/sort/lang/geo) while dropping the
      // previous query's page offset and facet/field filters, then navigate().
      // navigate() pushes history and runFromUrl() runs the search, so the URL's q=
      // param always matches what was searched (and back/forward works).
      const params = new URLSearchParams(location.search);
      if (q) params.set("q", q); else params.delete("q");
      params.delete("start");
      params.delete("offset");
      for (const key of [...params.keys()]) {
        // JSP parity (header.jsp): the header form holds neither the collapse group nor
        // advanced-search conditions, so a new query drops them.
        if (key.startsWith("fields.") || key.startsWith("as.") || key === "ex_q" || key === "collapse_group") params.delete(key);
      }
      // JSP parity: apply the current sort / num / lang drawer selections rather
      // than only carrying over the previous URL values, so a manual change to these
      // selects takes effect when the header Search button is pressed (the selects no
      // longer auto-run a search on change). Guarded on config so the selects are
      // populated before we read them.
      if (api.getConfig()) {
        const sortSel = document.getElementById("sortSearchOption");
        if (sortSel) { if (sortSel.value) params.set("sort", sortSel.value); else params.delete("sort"); }
        const numSel = document.getElementById("numSearchOption");
        // Unlike sort, the num select has no empty placeholder option, so its value is always
        // present; there is no empty case to delete here.
        if (numSel && numSel.value) params.set("num", numSel.value);
        const langSel = document.getElementById("langSearchOption");
        if (langSel) {
          params.delete("lang");
          Array.from(langSel.selectedOptions).map(o => o.value).filter(Boolean).forEach(v => params.append("lang", v));
        }
        // The labels the user picked in the drawer ride along too: on the JSP page they sit
        // inside the header form. A label that merely came with the URL does not (the
        // select shows it, but nobody chose it for this query), or a home category tile
        // would stay on for every query typed afterwards.
        const labelSel = document.getElementById("labelSearchOption");
        if (labelSel && labelsPicked) Array.from(labelSel.selectedOptions).map(o => o.value).filter(Boolean).forEach(v => params.append("fields.label", v));
      }
      // JSP parity: a double submit of the same search within 3 s runs once.
      const query = "?" + params.toString();
      if (isRepeatedSubmit(query)) return;
      navigate("search" + query);
    });
  }
  const labelSelect = document.getElementById("labelSearchOption");
  if (labelSelect) labelSelect.addEventListener("change", () => { labelsPicked = true; });
  // The sort select of the results toolbar re-runs the search at once: the page the user is on is
  // dropped (the order changed), everything else in the address stays.
  const sortSelect = document.getElementById("sortSearchOption");
  if (sortSelect && sortSelect.closest(".hd-sort")) {
    sortSelect.addEventListener("change", () => {
      const params = new URLSearchParams(location.search);
      if (sortSelect.value) params.set("sort", sortSelect.value); else params.delete("sort");
      params.delete("start");
      params.delete("offset");
      navigate("search?" + params.toString());
      // The route change moved the focus to the view's heading. Where the arrow keys change the
      // value of a closed select (Windows, Linux) each press runs a search; the focus stays on the
      // select so that the next press goes on, and the status line announces the new count.
      setTimeout(() => sortSelect.focus({ preventScroll: true }), 0);
    });
  }
  // Search-options "Clear" button (searchOptions.jsp #searchOptionsClearButton):
  // reset the drawer option controls (num/sort/lang/label + geo) to their defaults.
  // JSP parity: this is a purely visual reset — it does NOT re-run the search.
  // The reset values are applied on the next Search-button press, matching searchOptions.jsp
  // whose Clear button only resets the select indices and never submits the form. (The geo
  // inputs are cleared visually here too; the geo filter is dropped only when the drawer's own
  // Search button is pressed and reads the now-empty inputs. A header-form submit instead
  // preserves the geo params already in the URL, matching the JSP theme whose header form
  // carries geo forward via hidden inputs.)
  const optClearBtn = document.getElementById("searchOptionsClearButton");
  if (optClearBtn) {
    optClearBtn.addEventListener("click", () => {
      ["geo-lat", "geo-lon", "geo-distance"].forEach(id => { const el = document.getElementById(id); if (el) el.value = ""; });
      ["numSearchOption", "sortSearchOption", "langSearchOption", "labelSearchOption"].forEach(id => {
        const sel = document.getElementById(id);
        if (!sel) return;
        if (sel.multiple) {
          Array.from(sel.options).forEach(o => { o.selected = false; });
        } else {
          sel.selectedIndex = 0;
        }
      });
    });
  }
  // Search-options drawer "Search" button. It is form="search-form" (the header form),
  // but on the home view the header form is hidden and the query lives in #contentQuery,
  // so a plain submit does nothing. Build the search URL from the active query + drawer
  // options and navigate — works from both the home and results views.
  const optSearchBtn = document.querySelector('#searchOptions button[type="submit"]');
  if (optSearchBtn) {
    optSearchBtn.addEventListener("click", ev => {
      ev.preventDefault();
      const homeActive = !document.getElementById("home-view")?.hasAttribute("hidden");
      const qInput = homeActive ? document.getElementById("contentQuery") : document.getElementById("query");
      const q = ((qInput && qInput.value) || "").trim();
      const params = new URLSearchParams();
      if (q) params.set("q", q);
      const sortSel = document.getElementById("sortSearchOption");
      if (sortSel && sortSel.value) params.set("sort", sortSel.value);
      const numSel = document.getElementById("numSearchOption");
      if (numSel && numSel.value) params.set("num", numSel.value);
      const langSel = document.getElementById("langSearchOption");
      if (langSel) Array.from(langSel.selectedOptions).map(o => o.value).filter(Boolean).forEach(v => params.append("lang", v));
      const labelSel = document.getElementById("labelSearchOption");
      if (labelSel) Array.from(labelSel.selectedOptions).map(o => o.value).filter(Boolean).forEach(v => params.append("fields.label", v));
      // Geo filter (migrated into the drawer): include only when all three inputs
      // are set, matching the geo.location.point/distance pair runSearch() emits.
      const geoLat = (document.getElementById("geo-lat")?.value || "").trim();
      const geoLon = (document.getElementById("geo-lon")?.value || "").trim();
      const geoDist = (document.getElementById("geo-distance")?.value || "").trim();
      if (geoLat && geoLon && geoDist) {
        params.set("geo.location.point", geoLat + "," + geoLon);
        params.set("geo.location.distance", geoDist);
      }
      // The drawer changes how the results are shown, not what they were narrowed to: keep the
      // URL's ex_q clauses (sidebar facet selections and advanced-search conditions) so that
      // changing the sort does not silently drop a selected label. Only a new query from the
      // header form starts over without them.
      new URLSearchParams(location.search).getAll("ex_q").forEach(v => params.append("ex_q", v));
      navigate("search?" + params.toString());
    });
  }
  if (input) {
    input.addEventListener("input", () => {
      // An answer for the text before this keystroke must not replace the list of this one.
      cancelPendingSuggest();
      // The list on screen is for the text before this keystroke: Enter must not take from it.
      suggestIndex = -1;
      dropHighlight(input, dropdown);
      const v = input.value.trim();
      const seq = suggestSeq;
      suggestTimer = setTimeout(() => showSuggest(v, () => seq === suggestSeq), 150);
    });
    input.addEventListener("keydown", ev => {
      // An IME conversion owns the arrows, Enter, Tab and Escape until it is confirmed. (Safari
      // reports the confirming Enter with isComposing already false, but still keyCode 229.)
      if (ev.isComposing || ev.keyCode === 229) return;
      // Shift+Tab, Shift+arrows and other modified keys keep the browser's meaning.
      if (ev.ctrlKey || ev.metaKey || ev.shiftKey) return;
      const items = dropdown.querySelectorAll(".list-group-item");
      const listShown = items.length > 0 && !dropdown.classList.contains("d-none");
      if (ev.key === "Escape") {
        // A fetch that typing scheduled, or one already on the wire, would open the list after
        // Escape, also when no list is shown yet.
        cancelPendingSuggest();
        if (!listShown) return;
        // type=search clears the box on Escape unless the key is prevented. Closing the list is
        // what this Escape does; with no list shown the browser's own Escape goes on.
        ev.preventDefault();
        hideSuggest();
        return;
      }
      if (!listShown) return;
      if (ev.key === "ArrowDown") {
        ev.preventDefault();
        suggestIndex = suggestIndex >= items.length - 1 ? 0 : suggestIndex + 1;
      } else if (ev.key === "ArrowUp") {
        ev.preventDefault();
        suggestIndex = suggestIndex <= 0 ? items.length - 1 : suggestIndex - 1;
      } else if (ev.key === "Enter" && suggestIndex >= 0) {
        ev.preventDefault();
        input.value = items[suggestIndex].dataset.text;
        hideSuggest();
        form.dispatchEvent(new Event("submit"));
        return;
      } else if (ev.key === "Tab" && suggestIndex >= 0) {
        // H.3: Google-style Tab-to-accept — commit the highlighted suggestion
        // and prevent Tab from moving focus away.
        ev.preventDefault();
        input.value = items[suggestIndex].dataset.text;
        hideSuggest();
        form.dispatchEvent(new Event("submit"));
        return;
      }
      items.forEach((it, i) => {
        const active = i === suggestIndex;
        it.classList.toggle("active", active);
        it.setAttribute("aria-selected", active ? "true" : "false");
      });
      if (suggestIndex >= 0 && items[suggestIndex]) {
        input.setAttribute("aria-activedescendant", items[suggestIndex].id);
      } else {
        input.removeAttribute("aria-activedescendant");
      }
    });
    // Leaving the box drops what is still to come at once; the list itself closes after a delay.
    input.addEventListener("blur", () => { cancelPendingSuggest(); setTimeout(hideSuggest, 150); });
  }
  if (dropdown) {
    dropdown.addEventListener("mousedown", ev => {
      const li = ev.target.closest(".list-group-item");
      if (!li) return;
      ev.preventDefault();
      if (input) input.value = li.dataset.text;
      hideSuggest();
      form.dispatchEvent(new Event("submit"));
    });
  }
  // Geo filter apply/clear is handled by the drawer's main Search / Clear buttons
  // (geo inputs were migrated into #searchOptions); no separate geo buttons.

  // JSP parity: the sort / num / lang drawer selects do NOT auto-run a search on
  // change. The default JSP search screen only applies these options when a Search button
  // is pressed, so changing a select here is a no-op until the user submits — either via
  // the header form (#search-form, which reads these selects in its submit handler above)
  // or the drawer's own Search button (#searchOptions button[type="submit"], wired above).
  // Re-introducing a `change -> runSearch()` handler here would resurrect the reported bug
  // where results changed before the Search button was pressed.

  // Populate search option selects once config is available.
  // api.init() is awaited by app.js before attach() is called, so getConfig()
  // should already be populated, but guard against timing edge cases.
  if (api.getConfig()) {
    renderSearchOptions();
  }

  // A.8: URL-driven search is handled by runFromUrl() called from app.js route
  // handlers on every dispatch (including popstate). attach() only wires DOM
  // listeners and populates the input once — it no longer triggers a search itself.
  const urlQ = new URLSearchParams(location.search).get("q");
  if (urlQ && input) { input.value = urlQ; state.q = urlQ; }
}

/**
 * (Re-)render search option dropdowns. Call this after api.init() completes
 * if attach() ran before config was available.
 */
export function initSearchOptions() {
  renderSearchOptions();
}

async function loadLabels() {
  try {
    const env = await api.get("/labels");
    return env.labels || [];
  } catch { return []; }
}

/** The title row of a facet group: an h3 inside the list's first item, so the group has a heading. */
function facetTitleItem(title) {
  const li = el("li", { className: "list-group-item hd-facet-title" });
  li.appendChild(el("h3", { className: "hd-facet-heading", text: title }));
  return li;
}

/**
 * Build a generic facet group for field-value facets (label, dynamic fields).
 * Each entry click toggles the value in state.facets[fieldKey].
 */
function buildFacetGroup(title, entries, fieldKey) {
  // Tag-parity with searchResults.jsp facet group:
  //   ul.list-group.mb-2 > li.list-group-item.text-uppercase(title)
  //                      + li.list-group-item > a > span.badge.rounded-pill.text-bg-secondary.float-end
  const ul = el("ul", { className: "list-group hd-facet" });
  ul.appendChild(facetTitleItem(title));
  entries.forEach(entry => {
    const active = (state.facets[fieldKey] || []).includes(entry.value);
    const li = el("li", { className: "list-group-item" + (active ? " active" : "") });
    const a = el("a", { attrs: { href: "#" } });
    if (active) a.setAttribute("aria-current", "true");
    a.appendChild(el("span", { className: "hd-facet-name", text: entry.labelText }));
    if (entry.count != null) {
      a.appendChild(el("span", { className: "hd-count", text: String(entry.count) }));
    }
    a.addEventListener("click", ev => {
      ev.preventDefault();
      state.facets[fieldKey] = state.facets[fieldKey] || [];
      const arr = state.facets[fieldKey];
      const idx = arr.indexOf(entry.value);
      if (idx >= 0) arr.splice(idx, 1); else arr.push(entry.value);
      state.start = 0;
      state.offset = 0;
      runSearch();
    });
    li.appendChild(a);
    ul.appendChild(li);
  });
  return ul;
}

/**
 * Render server-driven facet query views (SRCH-4).
 * Consumes cfg.facet_views (group/query definitions) and env.facet_query (counts).
 * Where the response carried counts for a group, entries with no results are
 * zero-suppressed (an active one always stays, or it could never be deselected);
 * where it carried none, the group keeps its full count-free option list rather
 * than losing every row. Selections toggle in state.facetQueries.
 *
 * @param {Element} body - the facet-body container element
 * @param {Object} env  - the search response envelope
 */
function renderFacetQueryViews(body, env) {
  const cfg = api.getConfig() || {};
  const views = cfg.facet_views || [];
  const countByValue = {};
  (env.facet_query || []).forEach(fq => { countByValue[fq.value] = fq.count; });
  // A count of 0 and a MISSING count mean opposite things — "nothing matches" versus
  // "the server never told us" — and only the first is grounds for hiding a row. The v2
  // payload omits facet_query entirely whenever the search produced no facet response
  // (rank fusion whose main searcher is not the default one, or any query that comes back
  // without aggregations), so reading a missing count as 0 suppresses every row and leaves
  // the group a bare header with nothing to click. A group therefore takes counts and
  // zero-suppression together or neither; the fallback is count-free rows that still
  // filter. hasOwnProperty rather than a truthiness test: a real count of 0 is falsy, and
  // countByValue is a plain object keyed by config strings, so an inherited
  // (`__proto__`-ish) key must not pass for a count we were sent.
  const hasCountsFor = queries =>
    queries.length > 0 && queries.every(qy => Object.prototype.hasOwnProperty.call(countByValue, qy.value));
  views.forEach(view => {
    const groupTitleKey = view.group_name || "";
    const title = groupTitleKey.startsWith("labels.") ? t(groupTitleKey) : groupTitleKey;
    const allQueries = view.queries || [];
    const withCounts = hasCountsFor(allQueries);
    // Zero-suppress only a fully counted group, where 0 really does mean "nothing
    // matches". An active option is kept whatever its count: selecting one drives its
    // siblings — and, once the selection is narrow enough, itself — to 0, and suppressing
    // it would strand the user with a filter they can no longer switch off.
    const queries = withCounts
      ? allQueries.filter(qy => Number(countByValue[qy.value]) > 0
        || (state.facetQueries || []).includes(qy.value))
      : allQueries;
    // ul.list-group.mb-2 > li.list-group-item.text-uppercase(title) + entries.
    // A group with no matching results still renders its title li (JSP parity:
    // the sidebar keeps the group header even when empty).
    const ul = el("ul", { className: "list-group hd-facet" });
    ul.appendChild(facetTitleItem(title));
    queries.forEach(qy => {
      const active = (state.facetQueries || []).includes(qy.value);
      const li = el("li", { className: "list-group-item" + (active ? " active" : "") });
      const a = el("a", { attrs: { href: "#" } });
      if (active) a.setAttribute("aria-current", "true");
      const label = qy.label_key && qy.label_key.startsWith("labels.") ? t(qy.label_key) : (qy.label_key || qy.value);
      a.appendChild(el("span", { className: "hd-facet-name", text: label }));
      if (withCounts) {
        a.appendChild(el("span", { className: "hd-count", text: String(Number(countByValue[qy.value]) || 0) }));
      }
      a.addEventListener("click", ev => {
        ev.preventDefault();
        const arr = state.facetQueries ? [...state.facetQueries] : [];
        const i = arr.indexOf(qy.value);
        if (i >= 0) arr.splice(i, 1); else arr.push(qy.value);
        state.facetQueries = arr;
        state.start = 0;
        state.offset = 0;
        runSearch();
      });
      li.appendChild(a);
      ul.appendChild(li);
    });
    body.appendChild(ul);
  });
}

function renderFacets(env, labels) {
  const body = document.getElementById("facet-body");
  if (!body) return;
  // Clear existing children without innerHTML = ""
  while (body.firstChild) body.removeChild(body.firstChild);

  // ZERO-RESULT: hide the whole facet sidebar (desktop aside + mobile filter button)
  // only when the search returned no documents AND no filter is applied — there is
  // nothing to refine, so an empty sidebar would be just noise. With a filter applied
  // the zero may well have been CAUSED by it, and the sidebar carries the only controls
  // that undo it (the active option itself, plus the reset link at its foot), so it
  // stays mounted. #facet-body keeps its base "d-none" (mobile-hidden) class; toggling
  // "d-md-block" controls its desktop visibility. The mobile filter toggle
  // (#facet-toggle-wrap) is hidden outright with "d-none".
  const mobileBody = document.getElementById("facet-body-mobile");
  const toggleWrap = document.getElementById("facet-toggle-wrap");
  const hasResults = (env.data || []).length > 0;
  const anyActive =
    Object.values(state.facets).some(arr => Array.isArray(arr) && arr.length > 0) ||
    Object.values(state.fields).some(arr => Array.isArray(arr) && arr.length > 0) ||
    (Array.isArray(state.facetQueries) && state.facetQueries.length > 0);
  const showFacets = hasResults || anyActive;
  body.classList.toggle("d-md-block", showFacets);
  // The landmark around the sidebar (its "Narrow down" heading) goes with the sidebar.
  const aside = document.getElementById("facet-aside");
  if (aside) aside.hidden = !showFacets;
  if (toggleWrap) toggleWrap.classList.toggle("d-none", !showFacets);
  if (!showFacets) {
    if (mobileBody) while (mobileBody.firstChild) mobileBody.removeChild(mobileBody.firstChild);
    return;
  }

  // 1. Label facet — built from env.facet_field where name === "label" with per-label counts,
  //    zero-count suppressed, de-duplicated against the /labels list (SRCH-3).
  const facetField = env.facet_field || [];
  const labelValueSet = new Set((labels || []).map(l => l.value));
  const labelTitleByValue = new Map((labels || []).map(l => [l.value, l.label]));
  const labelField = facetField.find(f => f.name === "label");
  if (labelField) {
    const entries = (labelField.result || [])
      .filter(r => Number(r.count) > 0 && labelValueSet.has(r.value))
      .map(r => ({ labelText: labelTitleByValue.get(r.value) || r.value, value: r.value, count: r.count }));
    if (entries.length > 0) {
      body.appendChild(buildFacetGroup(t("labels.facet_label_title"), entries, "label"));
    }
  }

  // 2. Dynamic facet fields from API (excluding filetype and label — rendered separately)
  for (const field of facetField) {
    if (field.name === "filetype" || field.name === "label") continue;
    const entries = (field.result || []).map(r => ({ labelText: r.value, value: r.value, count: r.count }));
    if (entries.length > 0) {
      body.appendChild(buildFacetGroup(field.name, entries, field.name));
    }
  }

  // 3. Server-driven facet query views (timestamp ranges, size ranges, filetype
  //    ranges, etc.) (SRCH-4). The filetype group is one of these query views
  //    (filetype:html, filetype:word, …), matching the JSP sidebar — so there is
  //    no separate field-based filetype group (that produced a duplicate
  //    "ファイル種別" with no counts).
  renderFacetQueryViews(body, env);

  // Mirror the rendered facet groups into the mobile offcanvas (#facet-body-mobile).
  // The desktop aside (#facet-body) is the source of truth; clone its <ul> groups and
  // forward clone-anchor clicks to the originals so the offcanvas drives the same
  // searches. Re-rendered after each search (idempotent).
  const mobile = document.getElementById("facet-body-mobile");
  if (mobile) {
    while (mobile.firstChild) mobile.removeChild(mobile.firstChild);
    body.querySelectorAll("ul.list-group").forEach(ul => {
      const clone = ul.cloneNode(true);
      const srcAnchors = ul.querySelectorAll("li.list-group-item a");
      clone.querySelectorAll("li.list-group-item a").forEach((ca, i) => {
        const src = srcAnchors[i];
        if (src) ca.addEventListener("click", ev => { ev.preventDefault(); src.click(); });
      });
      mobile.appendChild(clone);
    });
  }

  // JSP parity (searchResults.jsp): when any facet filter is applied, show a
  // "reset" link at the foot of the facet sidebar that clears all facet selections.
  if (anyActive) {
    const buildReset = () => {
      const wrap = el("div", { className: "d-flex justify-content-end" });
      const link = el("a", {
        className: "btn btn-link btn-sm facet-reset",
        text: t("labels.facet_label_reset"),
        attrs: { href: "#", role: "button" }
      });
      link.addEventListener("click", ev => {
        ev.preventDefault();
        state.facets = {};
        state.fields = {};
        state.facetQueries = [];
        state.start = 0;
        state.offset = 0;
        runSearch();
      });
      wrap.appendChild(link);
      return wrap;
    };
    body.appendChild(buildReset());
    if (mobile) mobile.appendChild(buildReset());
  }
}

/**
 * Render the "Active filters" chip row above the results list.
 * Chips for: label facets, dynamic facets, filetype, facetQueries.
 * Each chip has a remove button that clears that specific filter.
 */
function renderActiveChips() {
  const container = document.getElementById("active-chips");
  if (!container) return;

  // Clear previous chips
  while (container.firstChild) container.removeChild(container.firstChild);

  const chips = [];

  // Build a deduplicated chip list for field-value filters.
  // state.facets and state.fields can both carry the same field (e.g. "label");
  // merging into a Set per field before building chips prevents duplicate entries.
  const chipFieldSets = {};
  for (const [field, values] of Object.entries(state.facets)) {
    (values || []).forEach(v => { (chipFieldSets[field] = chipFieldSets[field] || new Set()).add(v); });
  }
  for (const [field, values] of Object.entries(state.fields)) {
    if (field === "filetype") continue; // filetype handled separately below
    (Array.isArray(values) ? values : []).forEach(v => { (chipFieldSets[field] = chipFieldSets[field] || new Set()).add(v); });
  }

  // A label chip shows the label's display name (label_options), as the options bar and the
  // drawer do, falling back to its value; the value is what the URL and the request carry.
  const labelOptions = (api.getConfig() || {}).label_options || [];
  const chipText = (field, v) => {
    if (field !== "label") return field + ": " + v;
    const opt = labelOptions.find(o => o.value === v);
    return t("labels.facet_label_title") + ": " + (opt ? (opt.name || opt.value) : v);
  };
  for (const [field, valueSet] of Object.entries(chipFieldSets)) {
    valueSet.forEach(v => chips.push({
      label: chipText(field, v),
      remove: () => {
        // Remove from whichever store(s) hold this value.
        if (state.facets[field]) {
          const arr = state.facets[field];
          const idx = arr.indexOf(v);
          if (idx >= 0) arr.splice(idx, 1);
        }
        if (Array.isArray(state.fields[field])) {
          const arr = state.fields[field];
          const idx = arr.indexOf(v);
          if (idx >= 0) arr.splice(idx, 1);
        }
        state.start = 0;
        state.offset = 0;
        runSearch();
      }
    }));
  }

  // The language and location filters have no control of their own on this page (they come from the
  // advanced search or a link): a chip shows each one, and removes it.
  (Array.isArray(state.lang) ? state.lang : []).filter(v => v !== "" && v !== "all").forEach(v => chips.push({
    label: t("advance.lang") + ": " + languageLabel(v),
    remove: () => {
      state.lang = state.lang.filter(x => x !== v);
      state.start = 0;
      state.offset = 0;
      runSearch();
    }
  }));
  if (state.geo.lat && state.geo.lon && state.geo.distance) {
    chips.push({
      label: t("search.geo") + ": " + state.geo.lat + "," + state.geo.lon + " (" + state.geo.distance + ")",
      remove: () => {
        state.geo = { lat: "", lon: "", distance: "" };
        state.start = 0;
        state.offset = 0;
        runSearch();
      }
    });
  }

  // Filetype chips from state.fields.filetype
  (state.fields.filetype || []).forEach(v => chips.push({
    label: t("labels.facet_filetype_title") + ": " + t("labels.facet_filetype_" + v),
    remove: () => {
      const arr = state.fields.filetype ? [...state.fields.filetype] : [];
      const idx = arr.indexOf(v);
      if (idx >= 0) arr.splice(idx, 1);
      state.fields.filetype = arr;
      state.start = 0;
      state.offset = 0;
      runSearch();
    }
  }));

  // Facet query view chips (SRCH-4) — derive chip labels from cfg.facet_views value→label
  if (Array.isArray(state.facetQueries) && state.facetQueries.length > 0) {
    const cfg = api.getConfig() || {};
    const views = cfg.facet_views || [];
    // Build a flat value→label map from all facet_views queries
    const facetQueryLabelByValue = new Map();
    views.forEach(view => {
      const groupTitleKey = view.group_name || "";
      const groupTitle = groupTitleKey.startsWith("labels.") ? t(groupTitleKey) : groupTitleKey;
      (view.queries || []).forEach(qy => {
        const qLabel = qy.label_key && qy.label_key.startsWith("labels.") ? t(qy.label_key) : (qy.label_key || qy.value);
        facetQueryLabelByValue.set(qy.value, groupTitle ? groupTitle + ": " + qLabel : qLabel);
      });
    });
    state.facetQueries.forEach(v => chips.push({
      label: facetQueryLabelByValue.get(v) || v,
      remove: () => {
        const arr = state.facetQueries ? [...state.facetQueries] : [];
        const idx = arr.indexOf(v);
        if (idx >= 0) arr.splice(idx, 1);
        state.facetQueries = arr;
        state.start = 0;
        state.offset = 0;
        runSearch();
      }
    }));
  }

  if (chips.length === 0) {
    container.classList.add("d-none");
    return;
  }

  container.classList.remove("d-none");

  const label = el("span", { className: "hd-list-label", text: t("facet.active_filters") });
  container.appendChild(label);

  chips.forEach(chip => {
    const badge = el("span", { className: "badge rounded-pill active-chip me-1" });
    badge.appendChild(el("span", { text: chip.label }));

    const btn = el("button", {
      className: "btn-close btn-close-sm active-chip-remove",
      attrs: {
        type: "button",
        "aria-label": t("facet.remove") + " " + chip.label
      }
    });
    btn.addEventListener("click", chip.remove);
    badge.appendChild(btn);
    container.appendChild(badge);
  });
}

/**
 * Unified popular-words renderer — shared by home, empty-state, and results header slots.
 * JSP parity: first 3 words are always visible; index ≥ 3 carry class d-sm-inline-block
 * (hidden on xs, visible on sm+). No fixed upper-limit slice (was slice(0,5)).
 *
 * @param {string[]} words    - array of popular word strings
 * @param {Element}  targetEl - the container element to render into
 */
export function renderPopularWords(words, targetEl) {
  if (!targetEl) return;
  while (targetEl.firstChild) targetEl.removeChild(targetEl.firstChild);
  if (!words || words.length === 0) {
    targetEl.classList.add("d-none");
    return;
  }
  targetEl.classList.remove("d-none");
  const label = el("span", { className: "hd-list-label", text: t("labels.search_popular_word_word") });
  targetEl.appendChild(label);
  words.forEach((w, i) => {
    // data-spa anchor: the router intercepts the click and navigates to
    // /search?q=w, which runFromUrl() turns into a full search (syncs inputs,
    // resets start, pushes history). No inline click handler — parity-r3 review:
    // an inline runSearch() here double-fired the search alongside the router.
    const a = el("a", {
      className: "hd-chip" + (i >= 3 ? " d-sm-inline-block d-none" : ""),
      text: w,
      attrs: {
        href: "search?q=" + encodeURIComponent(w),
        "data-spa": ""
      }
    });
    targetEl.appendChild(a);
  });
}

async function loadPopularWords() {
  const target = document.getElementById("popular-words");
  if (!target) return;
  const cfg = api.getConfig() || {};
  if (!cfg.features || !cfg.features.popular_word) return;
  const gen = searchGeneration;
  try {
    const env = await api.get("/popular-words");
    if (!isCurrentSearch(gen)) return;
    const words = env.popular_words || [];
    if (words.length === 0) return;
    target.classList.remove("d-none");
    renderPopularWords(words, target);
  } catch { /* best-effort */ }
}

/**
 * Render related query buttons above the results list (Feature 1).
 * Queries come from /api/v2/related-query (key: `queries`).
 *
 * @param {string[]} queries
 */
function renderRelatedQueries(queries) {
  const container = document.getElementById("related-queries");
  if (!container) return;
  while (container.firstChild) container.removeChild(container.firstChild);
  if (!queries || queries.length === 0) {
    container.classList.add("d-none");
    return;
  }
  container.classList.remove("d-none");
  const label = el("span", { className: "hd-list-label", text: t("search.related_queries") });
  container.appendChild(label);
  queries.forEach(q => {
    // data-spa anchor, like the popular words: the router intercepts the click and
    // navigates to /search?q=…, which runFromUrl() turns into the search, so the address
    // bar carries the query (reload, share and Back keep it) and the link opens in a new
    // tab. The href is relative to <base href>, so it needs the "search" path.
    const btn = el("a", {
      className: "hd-chip",
      text: q,
      attrs: { href: "search?q=" + encodeURIComponent(q), "data-spa": "" }
    });
    container.appendChild(btn);
  });
}

/**
 * Render featured answers ("best bets") from the search response.
 *
 * SECURITY: these snippets are admin-authored raw HTML and are NOT escaped by
 * core (RelatedContentHelper encodes the user's *query* before substituting it
 * into the template, but the template body itself is trusted through). Each one
 * goes through sanitizeAdminHtml(), which parses into an inert <template> and walks
 * an allow-list, returning a DocumentFragment.
 *
 * @param {object} env - the unwrapped /api/v2/search envelope
 */
function renderBestBet(env) {
  const host = document.getElementById("related-content");
  const body = document.getElementById("best-bet-body");
  if (!host || !body) return;

  while (body.firstChild) body.removeChild(body.firstChild);

  for (const html of bestBets(env)) {
    body.appendChild(sanitizeAdminHtml(html)); // DocumentFragment
  }
  // Un-hide only if something SURVIVED sanitization. We test for meaningful
  // content (non-whitespace text or at least one element) rather than node
  // count, since sanitizeNode keeps whitespace-only text nodes. An admin
  // pasting a disallowed tag (e.g. <script>) with a trailing newline would leave
  // a lone "\n" node, rendering a visible, empty card — the exact case we want to
  // prevent. The check here (after sanitizing, not before) avoids the old problem.
  const survived = body.textContent.trim() !== "" || body.querySelector("*") !== null;
  host.classList.toggle("d-none", !survived);
}

/**
 * Bulk-sync favorite state for all result cards in a single request (Feature 5).
 * Calls GET /api/v2/favorites?query_id=<queryId> and updates each card's button.
 * On 401/AUTH_REQUIRED (unauthenticated) the function exits silently.
 *
 * @param {string} queryId
 */
async function syncFavorites(queryId) {
  if (!queryId) return;
  const gen = searchGeneration;
  try {
    const env = await api.get("/favorites", { query_id: queryId });
    if (!isCurrentSearch(gen)) return;
    const favoriteSet = new Set((env.data || []).map(item => String(item.doc_id || item)));
    const list = document.getElementById("results");
    if (!list) return;
    list.querySelectorAll("li[data-doc-id]").forEach(li => {
      const btn = li.querySelector(".favorite-btn");
      if (!btn) return;
      const docId = li.dataset.docId;
      if (!docId) return;
      setFavoriteUi(btn, favoriteSet.has(docId), Number(btn.dataset.count) || 0);
    });
  } catch (e) {
    if (e && (e.code === "auth_required" || e.code === "AUTH_REQUIRED" || e.httpStatus === 401)) return; // unauthenticated — silent
    // other errors: ignore, favorites are best-effort
  }
}

function renderPagination(env) {
  // Tag-parity with searchResults.jsp pagination:
  //   nav#subfooter.mx-auto > ul.pagination.justify-content-center
  //     > li.page-item[.disabled] > a.page-link > span[aria-hidden] + span.visually-hidden (prev)
  //     > li.page-item[.active] > a.page-link (numbers; far pages get d-none d-sm-inline-block)
  //     > li.page-item > a.page-link > span.visually-hidden + span[aria-hidden] (next)
  const nav = document.getElementById("subfooter");
  const ul = document.getElementById("pagination");
  if (!nav || !ul) return;
  ul.innerHTML = "";
  // C.6: use prev_page / next_page flags — handles estimated counts correctly
  if (!env.prev_page && !env.next_page) { nav.classList.add("d-none"); return; }
  nav.classList.remove("d-none");

  const makeLi = (cls) => el("li", { className: cls });
  // Each link is the URL of its page, so it can be opened in a new tab and read as a link;
  // a plain click still pages in place. A disabled end (no previous / next page) has no href.
  const pageHref = (start) => {
    const params = new URLSearchParams(location.search);
    if (start > 0) params.set("start", String(start)); else params.delete("start");
    if (start > 0 && state.offset > 0) params.set("offset", String(state.offset)); else params.delete("offset");
    const qs = params.toString();
    return location.pathname + (qs ? "?" + qs : "");
  };
  const makeLink = (start) => start == null
    ? el("a", { className: "page-link", attrs: { "aria-disabled": "true" } })
    : el("a", { className: "page-link", attrs: { href: pageHref(Math.max(0, start)) } });
  const onPlainClick = (go) => ev => {
    if (ev.button !== 0 || ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey) return;
    ev.preventDefault();
    go();
  };

  // Navigate to a page and scroll back to the top so the new results start in view.
  const goToPage = (start) => {
    state.start = Math.max(0, start);
    syncUrlParams(true);
    runSearch();
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  // Prev
  {
    const li = makeLi("page-item" + (env.prev_page ? "" : " disabled"));
    const a = makeLink(env.prev_page ? state.start - state.num : null);
    a.appendChild(el("span", { attrs: { "aria-hidden": "true" }, text: "‹ " }));
    a.appendChild(document.createTextNode(t("pagination.prev")));
    a.addEventListener("click", onPlainClick(() => { if (env.prev_page) goToPage(state.start - state.num); }));
    li.appendChild(a);
    ul.appendChild(li);
  }

  // Page numbers
  (env.page_numbers || []).forEach(n => {
    // page_numbers come back as strings ("1") while page_number is a number (1),
    // so coerce before comparing — otherwise the current page never gets .active.
    const pageNum = Number(n);
    const isFar = Math.abs(pageNum - env.page_number) > 2;
    const li = makeLi("page-item" + (pageNum === env.page_number ? " active" : "") + (isFar ? " d-none d-sm-inline-block" : ""));
    const a = makeLink((pageNum - 1) * state.num);
    a.textContent = String(pageNum);
    a.setAttribute("aria-label", t("pagination.page", [pageNum]));
    if (pageNum === env.page_number) a.setAttribute("aria-current", "page");
    a.addEventListener("click", onPlainClick(() => goToPage((pageNum - 1) * state.num)));
    li.appendChild(a);
    ul.appendChild(li);
  });

  // Next
  {
    const li = makeLi("page-item" + (env.next_page ? "" : " disabled"));
    const a = makeLink(env.next_page ? state.start + state.num : null);
    a.appendChild(document.createTextNode(t("pagination.next")));
    a.appendChild(el("span", { attrs: { "aria-hidden": "true" }, text: " ›" }));
    a.addEventListener("click", onPlainClick(() => { if (env.next_page) goToPage(state.start + state.num); }));
    li.appendChild(a);
    ul.appendChild(li);
  }
}

async function refreshFavorite(docId, btn) {
  try {
    const env = await api.get("/documents/" + encodeURIComponent(docId) + "/favorite");
    setFavoriteUi(btn, !!env.favorite, env.count || 0);
  } catch (e) {
    if (e.code === "auth_required" || e.code === "AUTH_REQUIRED" || e.httpStatus === 401) btn.classList.add("d-none");
  }
}

/**
 * The star's state. /api/v2 can only add a favorite (POST .../favorite; there is no way to remove
 * one), so a favorited star says it is a favorite and offers nothing: it is not a toggle that a
 * second click could undo.
 */
function setFavoriteUi(btn, on, count) {
  const label = on ? t("result.favorite_added") : t("result.favorite_add");
  btn.setAttribute("aria-pressed", on ? "true" : "false");
  btn.setAttribute("aria-label", label);
  btn.title = label;
  // aria-disabled, not disabled: a button that disables itself under the keyboard drops the focus.
  if (on) btn.setAttribute("aria-disabled", "true"); else btn.removeAttribute("aria-disabled");
  const icon = btn.querySelector("i");
  // Font Awesome 5+: solid star when favorited, regular (outline) when not.
  // (fa-star-o is FA4 syntax and renders nothing with this theme's FA build.)
  if (icon) icon.className = on ? "fas fa-star" : "far fa-star";
  btn.dataset.count = String(count);
  // Show or hide the count badge next to the star icon
  let countEl = btn.querySelector(".favorite-count");
  if (count > 0) {
    if (!countEl) {
      countEl = el("span", { className: "favorite-count" });
      btn.appendChild(countEl);
    }
    countEl.textContent = String(count);
  } else if (countEl) {
    btn.removeChild(countEl);
  }
}

async function addFavorite(docId, btn, queryId) {
  if (btn.getAttribute("aria-pressed") === "true") return;
  // The card may be gone by the time the answer arrives.
  const gen = searchGeneration;
  try {
    // #3 (parity js/search.js:137): include query_id so the click is attributed to its query.
    const env = await api.post("/documents/" + encodeURIComponent(docId) + "/favorite", { query_id: queryId || "" });
    setFavoriteUi(btn, !!env.favorite, env.count || 0);
    setFavoriteNote(btn, "");
  } catch (e) {
    // 403: the CSRF token went stale with the session; it is checked before the sign-in.
    if (isCurrentSearch(gen) && (e.code === "auth_required" || e.code === "AUTH_REQUIRED" || e.httpStatus === 401 || e.httpStatus === 403)) {
      if (!window.bootstrap || !bootstrap.Modal) {
        console.warn("[fess] bootstrap not loaded; skipping modal show");
      } else {
        bootstrap.Modal.getOrCreateInstance(document.getElementById("login-modal")).show();
      }
    }
    setFavoriteNote(btn, e?.details?.reason === "rebuild_in_progress" ? t("error.rebuild_in_progress") : "");
  }
}

/** Why a favorite was not added, in a line under the row of the star; an empty message takes it away. */
function setFavoriteNote(btn, message) {
  const row = btn.parentElement;
  if (row.nextElementSibling?.classList.contains("favorite-error")) row.nextElementSibling.remove();
  if (message) row.after(el("div", { className: "favorite-error small text-danger mt-1", text: message, attrs: { role: "alert" } }));
}

// Exported for later tasks (facets, pagination, etc.) to mutate state and re-run.
export const _state = state;
// renderPopularWords is exported inline at its declaration (line ~1515); do NOT
// re-export it here — a duplicate export is a module-level SyntaxError that aborts
// the entire SPA bootstrap (app.js never runs, so the home view never renders).
export { runSearch, el, buildResultCard, buildGoUrl, renderSearchOptions, syncSearchInputs, renderFacetQueryViews, ensureOsddLink };
