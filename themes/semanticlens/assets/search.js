// SPDX-License-Identifier: Apache-2.0
import * as api from "./api.js";
import { t, languageLabel, getLocale } from "./i18n.js";
import { escapeHtml, formatFileSize, formatDate, renderHighlightedSnippet, renderSnippetText, sanitizeAdminHtml } from "./format.js";
import { historyState, navigate } from "./router.js";

/** Guard: prevent duplicate event-listener registration on hot-reload. */
let attached = false;

/** AbortController for the most-recent in-flight search; null when idle. */
let currentSearchAbort = null;

/** AbortController for in-flight related-queries/content requests; null when idle. */
let currentRelatedAbort = null;

/**
 * Bumped when a search starts and when the results view is left (cancelSearch). A step that began
 * under an older value belongs to a search nobody waits for any more and must not touch the page.
 */
let searchGeneration = 0;

function isCurrentSearch(gen) {
  return gen === searchGeneration;
}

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

/**
 * Return the plain-text title for a result document: entities decoded and the
 * server-injected highlight markup removed. The result is the same text the
 * h3 below paints, so it is safe to use in aria-label and other text-only
 * contexts.
 *
 * @param {Object} d - result document object
 * @returns {string}
 */
function plainTitle(d) {
  // content_title is server-escaped HTML with the highlight tags spliced in, so
  // run it through the same parse path the visible title uses and the accessible
  // name cannot diverge from what is on screen. title and url are raw index
  // fields the server never escapes: parsing them would decode entities it never
  // wrote, so a title literally reading "AT&amp;T" must be left alone. The
  // branch mirrors buildResultCard()'s, down to an empty content_title falling
  // through to title.
  if (d.content_title) return renderSnippetText(d.content_title);
  return d.title || d.url || "";
}

// --- Searcher provenance (semantic vs keyword vs hybrid) ----------------------
// d.searcher is the rank-fusion provenance field Fess exposes when
// query.additional.api.response.fields=searcher is set (docker-semanticsearch).
// Value is an array (or comma string) of searcher names: "default" (BM25/keyword)
// and/or the vector searcher. Absent on deployments that don't expose it →
// no badge is rendered (graceful degradation: stays a valid general-purpose theme).
//
// The vector searcher is named "semantic_chunk" in Fess 15.8, where semantic search
// is part of core. "semantic" was the name registered by the fess-webapp-semantic-search
// plugin on 15.7 and earlier; it is still accepted so the theme reads correctly against
// an older deployment.
const SEMANTIC_SEARCHER_NAMES = ["semantic_chunk", "semantic"];
const SEARCHER_BADGES = {
  semantic: { label: "searcher.semantic", title: "searcher.title_semantic", icon: "fa fa-magic" },
  keyword:  { label: "searcher.keyword",  title: "searcher.title_keyword",  icon: "fa fa-search" },
  hybrid:   { label: "searcher.hybrid",   title: "searcher.title_hybrid",   icon: "fa fa-bolt" }
};

/** Normalize d.searcher to a lowercased array of searcher names, or null. */
function searcherKinds(d) {
  let s = d.searcher;
  if (s == null) return null;
  if (typeof s === "string") s = s.split(",");
  if (!Array.isArray(s)) return null;
  const set = s.map(x => String(x).trim().toLowerCase()).filter(Boolean);
  return set.length ? set : null;
}

/** Map a searcher-name set to a single badge kind: hybrid | semantic | keyword | other | null. */
function searcherBadgeKind(kinds) {
  if (!kinds) return null;
  const hasDefault = kinds.includes("default");
  const hasSemantic = SEMANTIC_SEARCHER_NAMES.some(n => kinds.includes(n));
  if (hasDefault && hasSemantic) return "hybrid";
  if (hasSemantic) return "semantic";
  if (hasDefault) return "keyword";
  return "other"; // unknown searcher name(s) — neutral badge with the raw name(s)
}

/** Build the searcher badge span for a hit, or null when no searcher data. */
function buildSearcherBadge(d) {
  const kinds = searcherKinds(d);
  const kind = searcherBadgeKind(kinds);
  if (!kind) return null;
  const badge = el("span", { className: "searcher-badge searcher-badge--" + kind });
  if (kind === "other") {
    const raw = kinds.join(", ");
    badge.setAttribute("title", raw);
    badge.setAttribute("aria-label", raw);
    badge.appendChild(el("i", { className: "fa fa-tag", attrs: { "aria-hidden": "true" } }));
    badge.appendChild(el("span", { className: "searcher-badge__label", text: raw }));
    return badge;
  }
  const spec = SEARCHER_BADGES[kind];
  badge.setAttribute("title", t(spec.title));
  badge.setAttribute("aria-label", t(spec.title));
  badge.appendChild(el("i", { className: spec.icon, attrs: { "aria-hidden": "true" } }));
  badge.appendChild(el("span", { className: "searcher-badge__label", text: t(spec.label) }));
  return badge;
}

/**
 * Read-only tally of a result page's searcher provenance kinds. Display-only —
 * its result is used solely to drive the composition band's bar/verdict and the
 * sidebar caption. It is NEVER used to build filters (honors the "no client-side
 * facet computation" rule). Returns { hybrid, semantic, keyword, total }.
 *
 * @param {Object[]} data - the search response hit array (env.data)
 */
function tallyKinds(data) {
  const counts = { hybrid: 0, semantic: 0, keyword: 0 };
  (data || []).forEach(d => {
    const kind = searcherBadgeKind(searcherKinds(d));
    if (kind === "hybrid" || kind === "semantic" || kind === "keyword") counts[kind]++;
  });
  counts.total = counts.hybrid + counts.semantic + counts.keyword;
  return counts;
}

/**
 * SemanticLens Search Composition band. Shows the server's record_count total, a
 * plain-language verdict (balanced / mostly meaning / mostly keyword), a
 * proportional 3-segment bar, and a count-free legend. The proportions/verdict
 * come from a read-only page tally (tallyKinds) — display only, never numbers per
 * source. Hidden gracefully when no hit carries known searcher provenance.
 *
 * @param {Object} env - the search response envelope
 */
function renderComposition(env) {
  const box = document.getElementById("search-composition");
  if (!box) return;
  while (box.firstChild) box.removeChild(box.firstChild);
  const tally = tallyKinds(env.data || []);
  if (tally.total === 0) { box.classList.add("d-none"); return; }

  // Verdict by 60% thresholds of the visible page.
  let verdictKey = "composition.balanced";
  if (tally.semantic / tally.total >= 0.6) verdictKey = "composition.mostly_semantic";
  else if (tally.keyword / tally.total >= 0.6) verdictKey = "composition.mostly_keyword";

  // Left cluster: server total + "results" label.
  const lead = el("div", { className: "comp-lead" });
  const total = env.record_count != null ? env.record_count : tally.total;
  lead.appendChild(el("span", { className: "comp-count", text: total.toLocaleString() }));
  lead.appendChild(el("span", { className: "comp-count-label", text: t("composition.results") }));
  box.appendChild(lead);

  // Middle: verdict + proportional bar (segment widths set inline).
  const mid = el("div", { className: "comp-mid" });
  mid.appendChild(el("div", { className: "comp-verdict", text: t(verdictKey) }));
  const bar = el("div", { className: "comp-bar" });
  const addSeg = (kind, n) => {
    if (n <= 0) return;
    const seg = el("i", { className: "comp-seg comp-seg--" + kind });
    seg.style.width = (n / tally.total * 100) + "%";
    bar.appendChild(seg);
  };
  addSeg("hybrid", tally.hybrid);
  addSeg("semantic", tally.semantic);
  addSeg("keyword", tally.keyword);
  mid.appendChild(bar);
  box.appendChild(mid);

  // Legend: count-free dots + labels.
  const legend = el("div", { className: "comp-legend" });
  [["hybrid", "searcher.hybrid"], ["semantic", "searcher.semantic"], ["keyword", "searcher.keyword"]].forEach(([kind, key]) => {
    const item = el("span", { className: "comp-legend__item" });
    item.appendChild(el("span", { className: "comp-dot comp-dot--" + kind, attrs: { "aria-hidden": "true" } }));
    item.appendChild(el("span", { text: t(key) }));
    legend.appendChild(item);
  });
  box.appendChild(legend);

  box.classList.remove("d-none");
}

function buildResultCard(d, queryId, order) {
  // Tag-parity with searchResults.jsp result item:
  //   li#result{n}
  //     h3.title.text-truncate > a.link[data-uri,data-id,data-order]
  //     div.body > (div.me-3 > a.link.d-none.d-sm-flex > img.thumbnail)? + div.description
  //     div.site.text-truncate > (button.url-copy-btn > i.far.fa-copy.url-copy)? + cite
  //     div.more > a
  //     div.info > date + (size) + (cache)
  // Deliberate divergence on the copy control: the JSP still emits it as a bare
  // <i aria-hidden="true">, which is absent from the accessibility tree and
  // unreachable by keyboard. This theme wraps the glyph in a real <button>, so
  // a11y wins over tag-parity for that one row.
  const cfg = api.getConfig() || {};
  const features = cfg.features || {};
  const idx0 = order - 1;

  const li = el("li", {
    attrs: { id: "result" + idx0 },
    dataset: { docId: d.doc_id || "", queryId: queryId || "" }
  });

  // SemanticLens: source-of-match kind drives the colored left spine + microcopy.
  // Absent searcher field → no kind → card renders unchanged (graceful degradation).
  const kind = searcherBadgeKind(searcherKinds(d));
  if (kind === "hybrid" || kind === "semantic" || kind === "keyword") {
    li.classList.add("result--" + kind);
  }

  // Build /go/ URL so click-logging + server-side redirect work for all click types.
  const originalUrl = d.url_link || d.url || "";
  const goHref = buildGoUrl(originalUrl, d.doc_id, queryId, idx0, state.requestedTime);

  // --- h3.title > a.link ---
  const h3 = el("h3", { className: "title text-truncate", attrs: { dir: "auto" } });
  const a = el("a", {
    className: "link",
    attrs: {
      href: goHref,
      "data-uri": safeHref(originalUrl) !== "#" ? originalUrl : "",
      "data-id": d.doc_id || "",
      "data-order": String(idx0),
      title: safeHref(originalUrl) !== "#" ? originalUrl : ""
    }
  });
  if (d.content_title) {
    a.innerHTML = renderHighlightedSnippet(d.content_title);
  } else {
    a.textContent = d.title || d.url || "";
  }
  h3.appendChild(a);
  // SemanticLens: when the hit carries searcher provenance, wrap the title in a
  // flex row so the badge sits to the right of the (truncating) title. When the
  // field is absent, append the h3 exactly as before (zero visual change).
  const searcherBadge = buildSearcherBadge(d);
  if (searcherBadge) {
    const head = el("div", { className: "result-head" });
    head.appendChild(h3);
    head.appendChild(searcherBadge);
    li.appendChild(head);
  } else {
    li.appendChild(h3);
  }
  // SemanticLens: one-line "Matched by …" microcopy, colored by source. Only when
  // the hit carries a known searcher kind (textContent only).
  if (kind === "hybrid" || kind === "semantic" || kind === "keyword") {
    li.appendChild(el("div", { className: "result-why result-why--" + kind, text: t("searcher.why_" + kind) }));
  }

  // --- div.body > (thumbnail)? + div.description ---
  const body = el("div", { className: "body" });
  if (d.thumbnail && features.thumbnail_enabled) {
    const thumbWrap = el("div", { className: "me-3" });
    const thumbA = el("a", {
      className: "link d-none d-sm-flex",
      attrs: { href: goHref, "aria-hidden": "true", tabindex: "-1" }
    });
    const img = document.createElement("img");
    img.className = "thumbnail";
    img.setAttribute("loading", "lazy");
    img.setAttribute("alt", "");
    img.setAttribute("src",
      "thumbnail/?docId=" + encodeURIComponent(d.doc_id || "") +
      "&queryId=" + encodeURIComponent(queryId || ""));
    img.addEventListener("error", () => { thumbWrap.classList.add("d-none"); });
    thumbA.appendChild(img);
    thumbWrap.appendChild(thumbA);
    body.appendChild(thumbWrap);
  }
  const description = el("div", { className: "description", attrs: { dir: "auto" } });
  // content_description is server-escaped HTML; digest is the raw index field,
  // so escape it here to meet the contract renderHighlightedSnippet() expects.
  // Without that, a digest like "Michael Froh <msfroh@example.com>" would have
  // the address parsed as a tag and dropped.
  description.innerHTML = renderHighlightedSnippet(
    d.content_description || escapeHtml(d.digest || ""));
  body.appendChild(description);
  li.appendChild(body);

  // --- div.site.text-truncate > (copy icon)? + cite ---
  const site = el("div", { className: "site text-truncate" });
  if (features.clipboard_copy_icon) {
    const rawUrl = d.url_link || d.url || "";
    // A real <button>, not an <i> carrying role="button": the element that takes
    // focus has to be the one that carries the role and the accessible name, and
    // only a button gets keyboard activation (Enter/Space) without hand-rolling a
    // keydown handler. The previous markup also set aria-hidden="true" on the same
    // element as role/aria-label, which removed the control from the accessibility
    // tree entirely — so it was both invisible to assistive tech and unreachable by
    // keyboard. The glyph inside stays aria-hidden and keeps the url-copy /
    // url-copied classes, so each theme's existing colour rules apply unchanged.
    const copyIcon = el("i", {
      className: "far fa-copy url-copy",
      attrs: { "aria-hidden": "true" }
    });
    const copyBtn = el("button", {
      className: "url-copy-btn d-print-none",
      attrs: { type: "button", "data-clipboard-text": rawUrl, "aria-label": t("result.copy_url") + ": " + rawUrl }
    });
    copyBtn.appendChild(copyIcon);
    copyBtn.addEventListener("click", () => {
      copyToClipboard(rawUrl).then(() => {
        // JSP parity (js/search.js): swap the copy icon to a green checkmark for ~2s.
        copyIcon.classList.remove("url-copy", "far", "fa-copy");
        copyIcon.classList.add("url-copied", "fas", "fa-check");
        copyBtn.setAttribute("aria-label", t("result.copied"));
        setTimeout(() => {
          copyIcon.classList.remove("url-copied", "fas", "fa-check");
          copyIcon.classList.add("url-copy", "far", "fa-copy");
          copyBtn.setAttribute("aria-label", t("result.copy_url") + ": " + rawUrl);
        }, 2000);
      }).catch(() => { /* clipboard not available */ });
    });
    site.appendChild(copyBtn);
    // JSP has whitespace between the copy icon and the cite — keep them from touching.
    site.appendChild(document.createTextNode(" "));
  }
  site.appendChild(el("cite", { text: d.site_path || d.site || d.url || "" }));
  li.appendChild(site);

  // --- div.more > a (hidden on desktop via #result .more{display:none}) ---
  const more = el("div", { className: "more" });
  const moreLink = el("a", {
    text: t("labels.search_result_more"),
    attrs: { href: "#result" + idx0, "aria-label": t("labels.search_result_more") + " - " + plainTitle(d) }
  });
  // Phones hide the info line (styles.css) until it is asked for, as the JSP pages did.
  moreLink.addEventListener("click", ev => {
    ev.preventDefault();
    li.classList.add("show-info");
    // The link goes away with its row: move to what it opened.
    const details = li.querySelector(".info");
    details.setAttribute("tabindex", "-1");
    details.focus();
  });
  more.appendChild(moreLink);
  li.appendChild(more);

  // --- div.info > date + (size) + (cache) + (similar) + (favorite) ---
  const info = el("div", { className: "info" });
  const dateStr = formatDate(d.last_modified || d.created);
  if (dateStr) info.appendChild(document.createTextNode(dateStr + " "));

  const appendNbspSpacer = () => {
    info.appendChild(el("div", { className: "d-sm-none" }));
    const sp = el("span", { className: "d-none d-sm-inline-block" });
    sp.appendChild(document.createTextNode(" "));
    info.appendChild(sp);
  };

  const sizeStr = formatFileSize(d.content_length, getLocale());
  if (sizeStr) {
    appendNbspSpacer();
    info.appendChild(document.createTextNode(sizeStr + " "));
  }

  // view count (JSP parity, searchResults.jsp: between the size and the cache link,
  // only while search logging is on)
  const clickCount = Number(d.click_count);
  if (features.search_log_enabled && clickCount > 0) {
    appendNbspSpacer();
    info.appendChild(document.createTextNode(t(viewCountKey(clickCount), { n: clickCount }) + " "));
  }

  // cache link
  if (d.has_cache === "true" || d.has_cache === true) {
    appendNbspSpacer();
    const hlParam = state.highlightParams || ("&hq=" + encodeURIComponent(state.q || ""));
    info.appendChild(el("a", {
      className: "cache d-print-none",
      text: t("result.cache"),
      attrs: { href: `cache/?docId=${encodeURIComponent(d.doc_id || "")}${hlParam}`, target: "_blank", rel: "noopener" }
    }));
  }

  // collapsed docs link (theme extra; same .info row): the documents the hit stands for
  const collapsedCount = Number(d.collapsed_docs_count);
  if (collapsedCount > 1 && d.collapsed_docs_group) {
    appendNbspSpacer();
    const simLink = el("a", {
      className: "similar d-print-none",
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
    info.appendChild(simLink);
  }

  // favorite button (theme extra; same .info row). Config flag is features.user_favorite
  // (searchResults.jsp favoriteSupport / FessConfig.isUserFavorite), not features.favorite.
  // The star + favorite count are shown to EVERYONE (guests included) when the feature is on
  // — matching the legacy searchResults.jsp, which renders the star purely on ${favoriteSupport}
  // — so the count acts as a popularity / social-proof signal. Adding a favorite, however,
  // requires login: a guest click hits FavoritePostHandler's AUTH_REQUIRED gate and
  // addFavorite() opens the login modal. So gate display only on features.user_favorite; do
  // NOT add an api.isAuthenticated() check here (that would hide the count from guests).
  if (features.user_favorite) {
    // Spacer before the star (searchResults.jsp puts an &nbsp; before the favorite).
    appendNbspSpacer();
    const favBtn = el("button", {
      className: "btn btn-link btn-sm favorite-btn p-0",
      attrs: { type: "button", "aria-pressed": "false", "aria-label": t("result.favorite_add") }
    });
    const favIcon = el("i", { className: "far fa-star", attrs: { "aria-hidden": "true" } });
    favBtn.appendChild(favIcon);
    favBtn.dataset.count = String(d.favorite_count || 0);
    setFavoriteUi(favBtn, false, d.favorite_count || 0);
    info.appendChild(favBtn);
  }

  li.appendChild(info);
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
  if (env.exec_time != null) {
    // The v2 API sends exec_time as a decimal string ("0.06"); a number is accepted too.
    // Anything that does not parse falls back to query_time (milliseconds).
    const execTime = typeof env.exec_time === "string" && env.exec_time.trim() !== ""
      ? Number(env.exec_time)
      : env.exec_time;
    const execSec = Number.isFinite(execTime)
      ? execTime.toFixed(2)
      : (typeof env.query_time === "number" ? (env.query_time / 1000).toFixed(2) : null);
    if (execSec !== null) {
      statusEl.appendChild(document.createTextNode(" " + t("labels.search_result_time", [execSec])));
    }
  }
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

/**
 * JSP parity (search.jsp always-visible options bar): populate #options-bar with
 * list-inline items showing current sort / num / lang / label (when enabled).
 * Each value badge is an <a> that toggles the #searchOptions drawer collapse
 * (JSP parity: searchResults.jsp options links open header.jsp #searchOptions).
 */
function renderOptionsBar() {
  const bar = document.getElementById("options-bar");
  if (!bar) return;
  while (bar.firstChild) bar.removeChild(bar.firstChild);

  const cfg = api.getConfig() || {};

  const makeItem = (labelText, valueText) => {
    const li = el("li", { className: "list-inline-item" });
    li.appendChild(document.createTextNode(labelText + " "));
    const a = el("a", {
      className: "badge text-bg-primary text-decoration-none",
      text: valueText,
      attrs: { href: "#searchOptions", "data-bs-toggle": "collapse" }
    });
    li.appendChild(a);
    return li;
  };

  // Sort
  const sortOpts = cfg.sort_options || [];
  let sortLabel;
  if (state.sort) {
    const found = sortOpts.find(o => o.value === state.sort);
    sortLabel = found ? t(found.label_key || found.value || "") : state.sort;
  } else {
    sortLabel = t("search.menu_score");
  }
  bar.appendChild(makeItem(t("search.menu_sort"), sortLabel));

  // Num
  const numNums = cfg.num_options && cfg.num_options.length > 0 ? cfg.num_options : [10, 20, 50];
  const numText = t("search.menu_num_format", { num: state.num || (numNums[0] || 10) });
  bar.appendChild(makeItem(t("search.menu_num"), numText));

  // Lang
  const selected = Array.isArray(state.lang) ? state.lang : (state.lang ? [state.lang] : []);
  let langText;
  if (selected.length === 0) {
    langText = t("search.all");
  } else {
    langText = selected.map(langVal => {
      const opt = (cfg.lang_options || []).find(o => o.value === langVal);
      if (opt) {
        const key = opt.label_key || ("labels.lang_" + langVal);
        const resolved = t(key);
        return (resolved !== key) ? resolved : (opt.label || langVal);
      }
      return langVal;
    }).join(", ");
  }
  bar.appendChild(makeItem(t("search.menu_lang"), langText));

  // Label (only when display_label_type is enabled)
  if (cfg.features && cfg.features.display_label_type) {
    const activeLabels = state.fields.label || [];
    let labelText;
    if (activeLabels.length === 0) {
      labelText = t("search.all");
    } else {
      labelText = activeLabels.map(val => {
        const opt = (cfg.label_options || []).find(o => o.value === val);
        return opt ? (opt.name || opt.value) : val;
      }).join(", ");
    }
    bar.appendChild(makeItem(t("search.menu_labels"), labelText));
  }
}

function renderResults(env) {
  const list = document.getElementById("results");
  const meta = document.getElementById("results-meta");
  const empty = document.getElementById("empty-state");
  list.innerHTML = "";   // empty-string literal — clears children, no untrusted data
  const data = env.data || [];
  renderComposition(env); // SemanticLens: show search-composition band when hits carry provenance
  // C.2: always refresh similar-doc banner (hides when state.collapseGroup is cleared)
  renderSimilarDocBanner();
  if (data.length === 0) {
    const dnm = document.getElementById("empty-did-not-match");
    if (dnm) {
      dnm.textContent = t("search.did_not_match", [state.q || ""]);
    }
    // A partial result with no hit (e.g. the search engine could not be reached) says nothing about
    // whether a document matches: the warning above the results is shown alone, not "did not match".
    empty.classList.toggle("d-none", !!env.partial);
    meta.textContent = "";
    const statusEl = document.getElementById("results-status");
    if (statusEl) statusEl.textContent = "";
    // ZERO-RESULT: do NOT clear related queries/content here — loadRelated() (called
    // after renderResults in runSearch) will populate them. Clearing here would race
    // against the async loadRelated and wipe its output (parity-r3 A2).
    const rpw = document.getElementById("results-popular-words");
    if (rpw) rpw.classList.add("d-none");
    // The popular words of the empty state are fetched here, when it is shown: the home view has
    // its own request, and the pages that never show this state need none. A partial result with no
    // hit does not show the state.
    if (!env.partial) loadPopularWords();
    return;
  }
  empty.classList.add("d-none");
  // C.1: populate the result-status banner
  renderResultsStatus(env);
  // Load popular words for the results header slot (JSP parity: #1).
  loadResultsPopularWords();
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
 * URL shows when the server rejects the request: no result cards, composition band,
 * status line, pager, facet sidebar or related searches. The error banner is the
 * caller's.
 */
function clearResultsView() {
  ["results", "results-status", "search-composition", "results-popular-words",
    "pagination", "facet-body", "facet-body-mobile", "options-bar"].forEach(id => {
    const node = document.getElementById(id);
    if (node) while (node.firstChild) node.removeChild(node.firstChild);
  });
  ["search-composition", "results-popular-words", "subfooter", "empty-state", "results-warning"].forEach(id => {
    const node = document.getElementById(id);
    if (node) node.classList.add("d-none");
  });
  renderRelatedQueries([]);
  renderRelatedContent("");
}

/**
 * Empties the results view for a search that is starting, before its first await: the previous
 * search's results, counts, pages and filters are never shown under the new query while the answer
 * is awaited.
 */
function resetResultsView() {
  clearResultsView();
  for (const id of ["results-meta", "popular-words", "active-chips", "current-filters"]) {
    const node = document.getElementById(id);
    if (node) node.replaceChildren();
  }
  for (const id of ["active-chips", "facet-toggle-wrap", "search-error"]) {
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
  closeMobileFacetPanel();
  // The bar names the conditions of the search that is starting; it does not depend on the answer.
  renderOptionsBar();
}

/** The filter panel of a narrow screen lists the filters of the results that are going away. */
function closeMobileFacetPanel() {
  const panel = document.getElementById("facetOffcanvas");
  if (panel && panel.classList.contains("show") && window.bootstrap && window.bootstrap.Offcanvas) {
    window.bootstrap.Offcanvas.getOrCreateInstance(panel).hide();
  }
}

/** The results view is being left: what the search under way answers belongs to no page. */
export function cancelSearch() {
  searchGeneration++;
  if (currentSearchAbort) currentSearchAbort.abort();
  if (currentRelatedAbort) currentRelatedAbort.abort();
  closeMobileFacetPanel();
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
  const sameGroup = (params.get("collapse_group") || "") === state.collapseGroup;
  if ((Number(params.get("start")) || 0) === state.start && nonNegativeInt(params.get("offset")) === urlOffset && sameExQ && sameGroup) return;
  if (state.collapseGroup) params.set("collapse_group", state.collapseGroup); else params.delete("collapse_group");
  if (state.start > 0) params.set("start", String(state.start)); else params.delete("start");
  if (urlOffset > 0) params.set("offset", String(urlOffset)); else params.delete("offset");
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
function restoreLostFocus(before) {
  if (!before || before.isConnected) return;
  const active = document.activeElement;
  if (active && active !== document.body && active !== document.documentElement) return;
  const status = document.getElementById("results-status");
  const target = status && status.textContent ? status : document.getElementById("results-view");
  if (!target) return;
  if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
  target.focus({ preventScroll: true });
}

async function runSearch() {
  const focusBefore = document.activeElement;
  syncUrlParams(false);
  // Cancel any in-flight request before issuing a new one.
  if (currentSearchAbort) currentSearchAbort.abort();
  currentSearchAbort = new AbortController();
  const signal = currentSearchAbort.signal;
  const gen = ++searchGeneration;
  // Cancel any in-flight related queries/content requests.
  if (currentRelatedAbort) currentRelatedAbort.abort();
  currentRelatedAbort = new AbortController();
  // Record the request time before the call so /go/ URLs embedded in result
  // cards carry the correct rt parameter (mirrors JSP #rt hidden field).
  state.requestedTime = Date.now();
  // t() fills {0} from a replacer function, so a `$&` or `$$` in the query stays literal.
  document.title = state.q ? t("page.search_title", [state.q]) : "Fess";
  // Synchronous, before the first await: the previous search's results are never painted for the new one.
  resetResultsView();
  showSearchLoading(true);
  try {
    // The query text is sent verbatim — parity with every other theme. (Up to theme
    // version 1.0.7 a multi-word query was collapsed into one quoted phrase whenever a
    // filter was active, to dodge an HTTP 400 in fess-webapp-semantic-search. Fess 15.8
    // replaced that plugin with core semantic search, where the 400 no longer exists and
    // the added quotes would be actively harmful: a quote makes the query count as search
    // syntax, and Fess skips the semantic branch entirely for any query containing it.)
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
    for (const [field, values] of Object.entries(state.facets)) {
      (values || []).forEach(v => { (params["ex_q"] = params["ex_q"] || []).push(field + ":" + v); });
    }
    // facet query views — active ex_q clauses from server-driven facet_views (SRCH-4).
    // The sidebar rows are checkboxes, so checked rows on one field are alternatives
    // (Word + Excel = either), while different fields still narrow each other.
    if (Array.isArray(state.facetQueries) && state.facetQueries.length > 0) {
      params["ex_q"] = params["ex_q"] || [];
      if (!Array.isArray(params["ex_q"])) params["ex_q"] = [params["ex_q"]];
      params["ex_q"].push(...orByField(state.facetQueries));
    }
    // ADV-2: extra ex_q clauses forwarded from advance search (e.g. time range)
    if (Array.isArray(state.exQ) && state.exQ.length > 0) {
      params["ex_q"] = params["ex_q"] || [];
      if (!Array.isArray(params["ex_q"])) params["ex_q"] = [params["ex_q"]];
      params["ex_q"].push(...state.exQ);
    }
    // GEO-1: emit geo params when all three are present
    if (state.geo && state.geo.lat !== "" && state.geo.lon !== "" && state.geo.distance !== "") {
      params["geo.location.point"] = state.geo.lat + "," + state.geo.lon;
      params["geo.location.distance"] = state.geo.distance;
    }
    // Request only the cheap "label" field facet; renderFacets shows its buckets, with
    // counts, as the label group. The File type / Updated / Size groups are count-free and
    // come from /api/v2/ui/config, so no facet.query counts are requested. What the label
    // buckets count depends on how Fess fuses the searchers: with engine-side fusion
    // (rank.fusion.mode=hybrid or fusion) they describe the fused result set, semantic
    // matches included; with Fess-side fusion (legacy, the 15.8 behaviour) they come from
    // the keyword searcher alone, so a semantic-only result has none and the label group
    // is not rendered.
    params["facet.field"] = ["label"];
    const env = await api.get("/search", params, { signal });
    // A response that outlived its search (superseded, or the results view was left) changes nothing.
    if (!isCurrentSearch(gen)) return;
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
    renderPagination(env);
    // In the same task as the results, so no frame shows the loading line and the results together.
    showSearchLoading(false);
    const labels = await loadLabels();
    if (!isCurrentSearch(gen)) return;
    renderFacets(env, labels);
    renderActiveChips();
    renderCurrentFilters();
    restoreLostFocus(focusBefore);
    // Hide inline validation error box on successful results.
    const eb = document.getElementById("search-error");
    if (eb) eb.classList.add("d-none");
    // Fetch related queries and content concurrently (abortable on next search).
    loadRelated(state.q, currentRelatedAbort.signal);
    document.dispatchEvent(new CustomEvent("fess:search:after", { detail: env }));
  } catch (e) {
    if (!isCurrentSearch(gen)) return; // superseded or left: the newer search (or the other view) owns the UI
    if (e && e.name === "AbortError") return;
    const errBox = document.getElementById("search-error");
    if (e && (e.code === "invalid_request" || e.code === "INVALID_REQUEST" || e.httpStatus === 400)) {
      // A refused search has nothing to show, not even the bar of its conditions.
      clearResultsView();
      if (errBox) { errBox.textContent = e.message || t("error.invalid_request"); errBox.classList.remove("d-none"); }
      else { document.getElementById("results-meta").textContent = e.message || t("error.invalid_request"); }
      restoreLostFocus(focusBefore);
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
    restoreLostFocus(focusBefore);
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
  // JSP parity (searchOptions.jsp): a single empty-value placeholder heads the
  // sort list, followed by the real sort options. The server's sort_options
  // already supplies a leading value="" entry (labelled "Score"); drop it before
  // prepending the placeholder so the list does not show a duplicate empty
  // option + "Score"/"スコア順" pair.
  const body = (rawOpts.length > 0 && (rawOpts[0].value == null || rawOpts[0].value === ""))
    ? rawOpts.slice(1)
    : rawOpts;
  const opts = [
    { value: "", label_key: "labels.advance_search_sort_default" },
    ...body,
  ];
  for (const o of opts) {
    const opt = document.createElement("option");
    opt.value = o.value != null ? o.value : "";
    opt.textContent = t(o.label_key || o.value || "");
    sel.appendChild(opt);
  }
  sel.value = state.sort || "";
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
  state.q = q || "";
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
  // The sidebar's File type group is built from filetype_options, not from facet_views.
  ((api.getConfig() || {}).filetype_options || []).forEach(o => {
    if (o && o.value) facetQueryValues.add("filetype:" + o.value);
  });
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
  const hasFields = Object.keys(state.fields).length > 0;
  const hasGeo = !!(state.geo.lat && state.geo.lon && state.geo.distance);
  const hasExQ = exQClauses().length > 0;
  // JSP parity (SearchRequestParams.hasConditionQuery): these advanced-search conditions
  // are a search on their own; as.occt only narrows one.
  const hasConditions = ["q", "epq", "oq", "nq", "timestamp", "sitesearch", "filetype"]
    .some(name => (state.as[name] || []).length > 0);
  if (!state.q && !hasFields && !hasGeo && !hasExQ && !hasConditions) {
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
  // app.js has emptied the labels and defaults in the config, so this takes them out of the state
  // and the label select too.
  resetSearchState();
  resetResultsView();
  // The query in the no-result line stays through a new search.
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
        // The drawer's labels ride along too: on the JSP page they sit inside the header form.
        const labelSel = document.getElementById("labelSearchOption");
        if (labelSel) Array.from(labelSel.selectedOptions).map(o => o.value).filter(Boolean).forEach(v => params.append("fields.label", v));
      }
      // JSP parity: a double submit of the same search within 3 s runs once.
      const query = "?" + params.toString();
      if (isRepeatedSubmit(query)) return;
      navigate("search" + query);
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

/**
 * Build a generic facet group for field-value facets (label, dynamic fields).
 * Each entry click toggles the value in state.facets[fieldKey].
 */
function buildFacetGroup(title, entries, fieldKey) {
  // Tag-parity with searchResults.jsp facet group:
  //   ul.list-group.mb-2 > li.list-group-item.text-uppercase(title)
  //                      + li.list-group-item > a > span.badge.rounded-pill.text-bg-secondary.float-end
  const ul = el("ul", { className: "list-group mb-2" });
  ul.appendChild(el("li", { className: "list-group-item text-uppercase", text: title }));
  entries.forEach(entry => {
    const active = (state.facets[fieldKey] || []).includes(entry.value);
    const li = el("li", { className: "list-group-item" + (active ? " active" : "") });
    const a = el("a", { attrs: { href: "#" } });
    a.appendChild(document.createTextNode(entry.labelText + " "));
    if (entry.count != null) {
      a.appendChild(el("span", { className: "badge rounded-pill text-bg-secondary float-end", text: String(entry.count) }));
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
 * Joins filter clauses on the same field into one `a OR b` clause; each ex_q the API
 * receives is ANDed with the others. A clause with no leading `field:` (a negation, a
 * compound query) is kept on its own.
 *
 * @param {string[]} clauses - e.g. ["filetype:word", "filetype:excel", "content_length:[0 TO 9999]"]
 * @returns {string[]} e.g. ["(filetype:word) OR (filetype:excel)", "content_length:[0 TO 9999]"]
 */
function orByField(clauses) {
  const groups = new Map();
  clauses.forEach(c => {
    const m = /^([A-Za-z0-9_.]+):/.exec(c);
    const key = m ? m[1] : "\u0000" + c;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(c);
  });
  return Array.from(groups.values(), g => (g.length === 1 ? g[0] : g.map(c => "(" + c + ")").join(" OR ")));
}

/**
 * SemanticLens: build the count-free, always-present filter groups from
 * /api/v2/ui/config (NOT from result tallies — honors "no client-side facet
 * computation"). File type options come from cfg.filetype_options; Updated and
 * Size from the cfg.facet_views timestamp & content_length groups. Every option
 * toggles its ex_q clause in state.facetQueries and re-queries the server; runSearch
 * ORs the checked options of one field together (see orByField). No counts,
 * no zero-suppression — the option set is stable for every search, which is why it is
 * sourced from the config rather than from result buckets.
 *
 * On Fess 15.9 these clauses are applied to the vector search as a filter too, so a
 * filtered search keeps its semantic matches. The sidebar caption says so
 * (sidebar.caption_*).
 *
 * @param {Element} body - the facet-body container element
 */
function renderFilterGroups(body) {
  const cfg = api.getConfig() || {};

  const buildGroup = (title, options) => {
    if (!options.length) return;
    const group = el("div", { className: "filter-group" });
    group.appendChild(el("div", { className: "filter-group__title", text: title }));
    const ul = el("ul", { className: "filter-opts list-unstyled mb-0" });
    options.forEach(opt => {
      const active = (state.facetQueries || []).includes(opt.value);
      const li = el("li", {
        className: "filter-opt" + (active ? " is-active" : ""),
        attrs: { role: "button", tabindex: "0", "aria-pressed": active ? "true" : "false" }
      });
      li.appendChild(el("span", { className: "filter-chk", attrs: { "aria-hidden": "true" } }));
      li.appendChild(el("span", { className: "filter-opt__label", text: opt.label }));
      const toggle = () => {
        const arr = state.facetQueries ? [...state.facetQueries] : [];
        const i = arr.indexOf(opt.value);
        if (i >= 0) arr.splice(i, 1); else arr.push(opt.value);
        state.facetQueries = arr;
        state.start = 0;
        state.offset = 0;
        runSearch();
      };
      li.addEventListener("click", ev => { ev.preventDefault(); toggle(); });
      li.addEventListener("keydown", ev => {
        if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); toggle(); }
      });
      ul.appendChild(li);
    });
    group.appendChild(ul);
    body.appendChild(group);
  };

  // File type — from filetype_options; each value becomes a `filetype:<value>` ex_q
  // clause (same format the facet_views filetype group would use).
  const fileTypeOptions = (cfg.filetype_options || []).map(o => ({
    value: "filetype:" + o.value,
    label: o.label_key ? t(o.label_key) : o.value
  }));
  buildGroup(t("labels.facet_filetype_title"), fileTypeOptions);

  // Updated + Size — from the facet_views timestamp & content_length groups. Skip the
  // facet_views filetype group (File type already comes from filetype_options).
  (cfg.facet_views || []).forEach(view => {
    const gname = view.group_name || "";
    if (gname !== "labels.facet_timestamp_title" && gname !== "labels.facet_contentLength_title") return;
    const options = (view.queries || []).map(qy => ({
      value: qy.value,
      label: qy.label_key && qy.label_key.startsWith("labels.") ? t(qy.label_key) : (qy.label_key || qy.value)
    }));
    buildGroup(gname.startsWith("labels.") ? t(gname) : gname, options);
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
  if (toggleWrap) toggleWrap.classList.toggle("d-none", !showFacets);
  if (!showFacets) {
    if (mobileBody) while (mobileBody.firstChild) mobileBody.removeChild(mobileBody.firstChild);
    return;
  }

  // SemanticLens: mode-aware caption from a read-only page tally (display only) —
  // says how this page was matched and that filters apply to both kinds of match.
  // Skipped gracefully when no hit carries searcher provenance.
  const tally = tallyKinds(env.data || []);
  if (tally.total > 0) {
    const semanticDominant = tally.semantic / tally.total >= 0.6;
    body.appendChild(el("div", {
      className: "facet-cap " + (semanticDominant ? "cap--semantic" : "cap--mixed"),
      text: t(semanticDominant ? "sidebar.caption_semantic" : "sidebar.caption_mixed")
    }));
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

  // 3. Count-free filter groups (File type / Updated / Size) built from
  //    /api/v2/ui/config — always present and functional, whatever the facet buckets
  //    hold: with Fess-side fusion (rank.fusion.mode=legacy) a semantic-only
  //    result has no buckets, and these are then the only groups. Clicking a row
  //    re-queries the server with the clause appended.
  renderFilterGroups(body);

  // Mirror the rendered sidebar (caption + label facet + count-free filter groups)
  // into the mobile offcanvas (#facet-body-mobile). The desktop aside (#facet-body)
  // is the source of truth; clone each top-level group and forward clone clicks to
  // the originals so the offcanvas drives the same searches. Rewires both the legacy
  // list-group anchors and the new .filter-opt rows. Re-rendered after each search.
  const mobile = document.getElementById("facet-body-mobile");
  if (mobile) {
    while (mobile.firstChild) mobile.removeChild(mobile.firstChild);
    Array.from(body.children).forEach(child => {
      const clone = child.cloneNode(true);
      const srcAnchors = child.querySelectorAll("li.list-group-item a");
      clone.querySelectorAll("li.list-group-item a").forEach((ca, i) => {
        const src = srcAnchors[i];
        if (src) ca.addEventListener("click", ev => { ev.preventDefault(); src.click(); });
      });
      const srcOpts = child.querySelectorAll("li.filter-opt");
      clone.querySelectorAll("li.filter-opt").forEach((co, i) => {
        const src = srcOpts[i];
        if (src) {
          co.addEventListener("click", ev => { ev.preventDefault(); src.click(); });
          co.addEventListener("keydown", ev => {
            if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); src.click(); }
          });
        }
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

  for (const [field, valueSet] of Object.entries(chipFieldSets)) {
    valueSet.forEach(v => chips.push({
      label: field + ": " + v,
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
    // SemanticLens: File type sidebar options come from filetype_options (value
    // `filetype:<v>`), which may not appear in facet_views — map them too so the
    // chip reads "File type: PDF" rather than the raw clause.
    const fileTypeTitle = t("labels.facet_filetype_title");
    (cfg.filetype_options || []).forEach(o => {
      const v = "filetype:" + o.value;
      if (!facetQueryLabelByValue.has(v)) {
        facetQueryLabelByValue.set(v, fileTypeTitle + ": " + (o.label_key ? t(o.label_key) : o.value));
      }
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

  const label = el("span", { className: "active-chips-label text-muted small me-2", text: t("facet.active_filters") + ":" });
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
  const label = el("span", { className: "me-2", text: t("labels.search_popular_word_word") });
  targetEl.appendChild(label);
  words.forEach((w, i) => {
    // data-spa anchor: the router intercepts the click and navigates to
    // /search?q=w, which runFromUrl() turns into a full search (syncs inputs,
    // resets start, pushes history). No inline click handler — parity-r3 review:
    // an inline runSearch() here double-fired the search alongside the router.
    const a = el("a", {
      className: "me-1" + (i >= 3 ? " d-sm-inline-block d-none" : ""),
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
 * Load popular words and render them into #results-popular-words when
 * features.popular_word is enabled (JSP parity for non-empty results page).
 */
async function loadResultsPopularWords() {
  const target = document.getElementById("results-popular-words");
  if (!target) return;
  const cfg = api.getConfig() || {};
  if (!cfg.features || !cfg.features.popular_word) {
    target.classList.add("d-none");
    return;
  }
  const gen = searchGeneration;
  try {
    const env = await api.get("/popular-words");
    if (!isCurrentSearch(gen)) return;
    const words = env.popular_words || [];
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
  const label = el("span", { className: "related-queries-label text-muted small me-2", text: t("search.related_queries") + ":" });
  container.appendChild(label);
  queries.forEach(q => {
    const btn = el("a", {
      className: "btn btn-sm btn-outline-secondary me-1 mb-1",
      text: q,
      attrs: { href: "?q=" + encodeURIComponent(q) }
    });
    btn.addEventListener("click", ev => {
      ev.preventDefault();
      const input = document.getElementById("query");
      if (input) input.value = q;
      state.q = q;
      state.start = 0;
      state.offset = 0;
      runSearch();
    });
    container.appendChild(btn);
  });
}

/**
 * Render related content HTML above the active-chips row (Feature 2).
 * Content comes from /api/v2/related-content (key: `content`).
 * The HTML is written by an administrator, so it goes through sanitizeAdminHtml
 * from format.js: images, class and style survive as they did on the JSP page,
 * script does not.
 *
 * @param {string} html
 */
function renderRelatedContent(html) {
  const container = document.getElementById("related-content");
  if (!container) return;
  while (container.firstChild) container.removeChild(container.firstChild);
  if (!html || !html.trim()) {
    container.classList.add("d-none");
    return;
  }
  container.classList.remove("d-none");
  container.appendChild(sanitizeAdminHtml(html));
}

/**
 * Fetch related queries and content concurrently for the given query string.
 * Aborts on the provided signal so superseded requests are discarded cleanly.
 *
 * @param {string} q - current search query
 * @param {AbortSignal} signal
 */
async function loadRelated(q, signal) {
  const gen = searchGeneration;
  if (!q) {
    renderRelatedQueries([]);
    renderRelatedContent("");
    return;
  }
  try {
    const [qEnv, cEnv] = await Promise.all([
      api.get("/related-queries", { q }, { signal }),
      api.get("/related-content", { q }, { signal })
    ]);
    if (!isCurrentSearch(gen)) return;
    renderRelatedQueries(qEnv.queries || []);
    renderRelatedContent(cEnv.content || "");
  } catch (e) {
    if (e && e.name === "AbortError") return; // superseded — ignore
    if (!isCurrentSearch(gen)) return;
    // best-effort: hide both sections on error
    renderRelatedQueries([]);
    renderRelatedContent("");
  }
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
    li.setAttribute("aria-label", t("pagination.prev"));
    const a = makeLink(env.prev_page ? state.start - state.num : null);
    const s1 = el("span", { attrs: { "aria-hidden": "true" } });
    s1.appendChild(document.createTextNode("«"));
    a.appendChild(s1);
    a.appendChild(document.createTextNode(" "));
    a.appendChild(el("span", { className: "visually-hidden", text: t("pagination.prev") }));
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
    li.setAttribute("aria-label", t("pagination.next"));
    const a = makeLink(env.next_page ? state.start + state.num : null);
    a.appendChild(el("span", { className: "visually-hidden", text: t("pagination.next") }));
    a.appendChild(document.createTextNode(" "));
    const s2 = el("span", { attrs: { "aria-hidden": "true" } });
    s2.appendChild(document.createTextNode("»"));
    a.appendChild(s2);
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
export { runSearch, el, buildResultCard, buildGoUrl, renderSearchOptions, syncSearchInputs, plainTitle, renderFilterGroups, ensureOsddLink };
