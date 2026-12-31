// SPDX-License-Identifier: Apache-2.0
// The file-search SPA's search view: search state and its address-bar round trip, the
// request/response pipeline, the header and drawer wiring. Everything that has a screen
// of its own lives in a module: the folder tree (treeview.js, tree.js, treesource.js,
// scope.js, paths.js), the result list (listview.js), the preview pane (preview.js,
// previewload.js), the filter panel (filterpanel.js, filters.js), sorting (sorting.js),
// keyboard decisions (keynav.js), and the small persisted preferences (viewmode.js,
// recent.js). This file keeps the strings the scheme test looks for ("file:", "smb:",
// "go/?rt=") because it builds every link to the original.
import * as api from "./api.js";
import { getCurrentUser, isCsrfRefusal, renewCsrfForSameUser } from "./auth.js";
import { t, languageLabel } from "./i18n.js";
import { sanitizeAdminHtml } from "./format.js";
import { historyState, navigate } from "./router.js";
import { el, clear, copyText, iconButton } from "./dom.js";
import { uiIcon } from "./icons.js";
import { scopeClause, scopeKey, withBrowseAll } from "./scope.js";
import { breadcrumb, parentScope, scopeOfDocParent, scopeDisplayPath, fitScope } from "./paths.js";
import { composeExQ, classifyExQ, facetQueryClauses, DATE_PRESETS, SIZE_PRESETS, presetFor } from "./filters.js";
import {
  effectiveSort, describeSort, nextSort, firstSort, sortFallback, markUnsupported, isSortSupported,
} from "./sorting.js";
import { VIEW_MODES, loadViewMode, saveViewMode } from "./viewmode.js";
import { getRecent, pushRecent, clearRecent } from "./recent.js";
import { globalKey, isEditable } from "./keynav.js";
import { createListView, buildRow, plainTitle } from "./listview.js";
import { createTreeView } from "./treeview.js";
import { configuredRoots } from "./roots.js";
import { createPreview } from "./preview.js";
import { renderFilterPanel, renderChips, typeName } from "./filterpanel.js";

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

/** The document selected when a search started: selected again if the new results list it. */
let carriedDocId = "";

const state = {
  q: "",
  start: 0,
  offset: 0,            // rank-fusion offset the server returned for this query; echoed with start > 0
  num: 10,
  sort: "",
  sortDirty: false,     // the user chose a sort: syncUrlParams writes it to the address bar
  lang: [],             // string[] — zero or more language codes; serialised as repeated lang= params
  collapseGroup: "",    // collapsed_docs_group of a hit: lists the documents of that collapse group
  as: {},               // advanced-search conditions from JSP URLs: name -> [values], sent as as.<name>
  scope: null,          // the folder the list is narrowed to: {type:"host",host} | {type:"url",prefix}
  facets: {},           // field -> [values]: label and filetype selections, sent as ex_q
  fields: {},           // extra field filters (e.g. label)
  facetQueries: [],     // string[] — the modified-date / size preset clauses that are active
  exQ: [],              // string[] — every other ex_q clause (advanced search, a shared link)
  geo: { lat: "", lon: "", distance: "" }, // GEO-1: geo search state
  requestedTime: 0,     // epoch ms of the most-recent search; used in /go/ click-log URL
  highlightParams: ""   // server-supplied highlight_params string (e.g. "&hl.q=...&hl.fragsize=...")
};

// What the collapsed hits of a search stand for (features.collapse_type): the banner shown while
// one group is listed.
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


// ─── result rows ─────────────────────────────────────────────────────────────────

/** What a row (and the preview pane) can do with the document it shows. */
const rowActions = {
  openGroup(group) {
    state.collapseGroup = group;
    state.start = 0;
    state.offset = 0;
    // A history entry of its own: Back returns to the folded results.
    syncUrlParams(true);
    runSearch();
  },
  /** Move the folder scope to the folder the document sits in. */
  showInFolder(doc) {
    const scope = scopeOfDocParent(doc.url || doc.url_link);
    if (scope) setScope(scope);
  },
  /** Copy the path and say so. */
  copyPath(text, btn) {
    copyText(text).then(() => flashCopied(btn, t("fs.path_copied")), () => announce(t("fs.copy_failed")));
  },
};

/** What building a row needs: how to reach the original, and what the row may do. */
function rowContext(queryId) {
  return {
    queryId, requestedTime: state.requestedTime, buildGoUrl,
    features: (api.getConfig() || {}).features || {},
    view: ui.view, actions: rowActions, highlightParams: state.highlightParams, q: state.q,
  };
}

/** One result row on its own (order is 1-based, as the card builders of the other themes take it). */
function buildResultCard(d, queryId, order) {
  return buildRow(d, order - 1, rowContext(queryId));
}

/** Say something to screen readers (the polite live region), without moving focus. */
function announce(text) {
  const live = document.getElementById("fs-live");
  if (!live) return;
  live.textContent = "";
  // A changed text node is what makes the region read again, so set it on the next turn.
  setTimeout(() => { live.textContent = text; }, 30);
}

/** Show a check mark on a button for a moment, and tell screen readers. */
function flashCopied(btn, label) {
  announce(label);
  const icon = btn && btn.firstElementChild;
  if (!icon || !btn.isConnected) return;
  btn.classList.add("is-copied");
  const check = uiIcon("check");
  btn.replaceChild(check, icon);
  setTimeout(() => {
    btn.classList.remove("is-copied");
    if (check.parentNode === btn) btn.replaceChild(icon, check);
  }, 1500);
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



function renderResults(env) {
  ensureUi();
  const list = document.getElementById("results");
  const meta = document.getElementById("results-meta");
  const empty = document.getElementById("empty-state");
  const data = env.data || [];
  ui.queryId = env.query_id || "";
  // C.2: always refresh similar-doc banner (hides when state.collapseGroup is cleared)
  renderSimilarDocBanner();
  if (data.length === 0) {
    if (ui.list) ui.list.render([], rowContext(env.query_id));
    else if (list) clear(list);
    if (ui.preview) ui.preview.clear();
    carriedDocId = "";
    const dnm = document.getElementById("empty-did-not-match");
    if (dnm) dnm.textContent = hasKeyword() ? t("search.did_not_match", [state.q]) : t("fs.empty_scope");
    // A partial result with no hit (e.g. the search engine could not be reached) says nothing about
    // whether a document matches: the warning above the results is shown alone, not "did not match".
    if (empty) empty.classList.toggle("d-none", !!env.partial);
    // The empty state's popular words (searchNoResult.jsp parity). Loaded when the state is
    // shown, so a search opened from its address gets them too; the home view lists its own (app.js).
    if (!env.partial) loadPopularWords();
    if (meta) meta.textContent = "";
    const statusEl = document.getElementById("results-status");
    if (statusEl) statusEl.textContent = "";
    // ZERO-RESULT: do NOT clear related queries/content here — loadRelated() (called
    // after renderResults in runSearch) will populate them. Clearing here would race
    // against the async loadRelated and wipe its output (parity-r3 A2).
    return;
  }
  if (empty) empty.classList.add("d-none");
  // C.1: populate the result-status banner
  renderResultsStatus(env);
  // #results-meta is intentionally left empty on success; status line (#results-status)
  // is the canonical count display. Error/network paths below still write to it.
  if (meta) meta.textContent = "";
  // Reflect the server queryId / requestedTime into the hidden #queryId / #rt
  // fields (JSP parity: searchResults.jsp hidden inputs).
  const queryIdEl = document.getElementById("queryId");
  if (queryIdEl) queryIdEl.value = env.query_id || "";
  const rtEl = document.getElementById("rt");
  if (rtEl) rtEl.value = String(state.requestedTime || "");
  if (ui.list) {
    ui.list.renderHead({ sort: state.sort, hasKeyword: hasKeyword(), onSort: applySortColumn });
    const kept = ui.list.render(data, { ...rowContext(env.query_id), selectedDocId: carriedDocId });
    carriedDocId = "";
    // The document that was selected is on this page too: it stays selected, with its preview.
    // Otherwise what was kept of its preview goes.
    if (ui.preview) {
      if (kept >= 0) ui.preview.show(data[kept], { ...rowContext(env.query_id), index: kept });
      else ui.preview.clear();
    }
  }
  if (list) {
    list.querySelectorAll("li[data-doc-id]").forEach(li => {
      const btn = li.querySelector(".favorite-btn");
      const docId = li.dataset.docId;
      if (!btn || !docId) return;
      setFavoriteUi(btn, false, Number(btn.dataset.count) || 0);
      btn.addEventListener("click", () => addFavorite(docId, btn, li.dataset.queryId || ""));
    });
  }
  // Bulk-sync the *per-user* favorited state (solid vs outline star) for all rows in one
  // request. Only logged-in users can own favorites (adding requires login), so a guest has
  // nothing to sync; the star and its count are still drawn for guests above.
  const favEnabled = !!(api.getConfig()?.features?.user_favorite) && api.isAuthenticated();
  if (favEnabled && env.query_id) syncFavorites(env.query_id);
}

/**
 * Take the previous search's output off the page, leaving what a fresh load of the same URL
 * shows when the server rejects the request: no result rows or preview, status line, pager,
 * filter panel or related searches. The error banner is the caller's. `keepPreview` keeps what
 * the preview loaded, for a search that may list the same file again.
 */
function clearResultsView({ keepPreview = false } = {}) {
  ensureUi();
  ui.queryId = "";
  if (ui.list) ui.list.render([], rowContext(""));
  else { const list = document.getElementById("results"); if (list) clear(list); }
  if (ui.preview) ui.preview.clear({ keepContent: keepPreview });
  for (const id of ["results-status", "results-meta", "pagination", "fs-filters"]) {
    const node = document.getElementById(id);
    if (node) clear(node);
  }
  for (const id of ["subfooter", "empty-state", "results-warning", "fs-filter-count"]) {
    const node = document.getElementById(id);
    if (node) node.classList.add("d-none");
  }
  renderRelatedQueries([]);
  renderRelatedContent("");
}

/**
 * Empties the results screen for a search that is starting, before its first await: the previous
 * search's rows, preview, counts, pages and filters are never shown under the new query while the
 * answer is awaited.
 */
function resetResultsView() {
  ensureUi();
  const current = ui.preview ? ui.preview.currentDoc() : null;
  if (current) carriedDocId = current.doc_id;
  clearResultsView({ keepPreview: true });
  ui.typeFacet = null;
  for (const id of ["popular-words", "active-chips"]) {
    const node = document.getElementById(id);
    if (node) clear(node);
  }
  for (const id of ["active-chips", "search-error"]) {
    const node = document.getElementById(id);
    if (node) node.classList.add("d-none");
  }
  // renderSimilarDocBanner() draws the banner of the new search when its answer is in.
  const banner = document.getElementById("similar-doc-banner");
  if (banner) {
    clear(banner);
    banner.classList.remove("d-flex");
    banner.classList.add("d-none");
  }
  for (const id of ["queryId", "rt"]) {
    const node = document.getElementById(id);
    if (node) node.value = "";
  }
  state.highlightParams = "";
  // The location bar, the toolbar and the column headings name the conditions of the search that is
  // starting; they do not depend on the answer. The folder counts may be another search's.
  renderLocation();
  syncToolbar();
  if (ui.list) ui.list.renderHead({ sort: state.sort, hasKeyword: hasKeyword(), onSort: applySortColumn });
  if (ui.tree) ui.tree.forgetCounts(treeCountsKey());
}

/** The results view is being left: what the search under way answers belongs to no page. */
export function cancelSearch() {
  searchGeneration++;
  if (currentSearchAbort) currentSearchAbort.abort();
  if (currentRelatedAbort) currentRelatedAbort.abort();
  carriedDocId = "";
  if (ui.preview) ui.preview.clear();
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



/** The ex_q clauses of the current search: the folder scope, the filters, then what came with the URL. */
function exQClauses() {
  return composeExQ(state);
}

/** True when there is a keyword (the default order is relevance then, name otherwise). */
function hasKeyword() {
  return (state.q || "").trim() !== "";
}

/**
 * The conditions of the current search, without paging or sort. The folder tree asks about
 * every folder under the same conditions, so it calls this with withScope: false.
 */
function conditionParams({ withScope = true } = {}) {
  const params = { q: state.q };
  // state.lang is string[] — send as repeated lang= params (empty array → omit).
  if (Array.isArray(state.lang) && state.lang.length > 0) params.lang = state.lang;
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
  const exQ = composeExQ(state, { withScope });
  if (exQ.length > 0) params["ex_q"] = exQ;
  // GEO-1: emit geo params when all three are present
  if (state.geo && state.geo.lat !== "" && state.geo.lon !== "" && state.geo.distance !== "") {
    params["geo.location.point"] = state.geo.lat + "," + state.geo.lon;
    params["geo.location.distance"] = state.geo.distance;
  }
  return params;
}

/** The file-type facet under the current search with the file-type choice itself left out. */
function typeFacetParams() {
  const params = conditionParams();
  const exQ = composeExQ({ ...state, facets: { ...state.facets, filetype: undefined } });
  if (exQ.length > 0) params.ex_q = exQ; else delete params.ex_q;
  return { ...withBrowseAll(params), start: 0, num: 1, "facet.field": ["filetype"], "facet.size": 100 };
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
 * Keep the address bar's start=, offset=, ex_q= (folder scope and filters) and sort= in step with the
 * state, so reload, back/forward and a shared link land on the same page with the same
 * folder and filters (runFromUrl reads them back).
 *
 * @param {boolean} push - add a history entry (a user's move to another folder, filter or
 *                         page) instead of correcting the current one
 */
function syncUrlParams(push) {
  const params = new URLSearchParams(location.search);
  const clauses = exQClauses();
  const current = params.getAll("ex_q");
  const sameExQ = current.length === clauses.length && current.every((v, i) => v === clauses[i]);
  // offset= rides along with a deep start only: it is what makes that page exact.
  const urlOffset = state.start > 0 ? state.offset : 0;
  const sameStart = (Number(params.get("start")) || 0) === state.start
    && nonNegativeInt(params.get("offset")) === urlOffset;
  // The sort is written only after the user chose one: a server default stays out of the URL.
  const sameSort = !state.sortDirty || (params.get("sort") || "") === state.sort;
  const sameGroup = (params.get("collapse_group") || "") === state.collapseGroup;
  if (sameStart && sameExQ && sameSort && sameGroup) return;
  if (state.collapseGroup) params.set("collapse_group", state.collapseGroup); else params.delete("collapse_group");
  if (state.start > 0) params.set("start", String(state.start)); else params.delete("start");
  if (urlOffset > 0) params.set("offset", String(urlOffset)); else params.delete("offset");
  if (!sameExQ) {
    params.delete("ex_q");
    clauses.forEach(v => params.append("ex_q", v));
  }
  if (state.sortDirty) {
    if (state.sort) params.set("sort", state.sort); else params.delete("sort");
    state.sortDirty = false;
  }
  const qs = params.toString();
  const url = location.pathname + (qs ? "?" + qs : "");
  if (push) history.pushState(historyState(null), "", url); else history.replaceState(historyState(null), "", url);
}

/** A change the user made to the folder, filters or sort: back to the first page, a history entry, a new search. */
function commit() {
  state.start = 0;
  state.offset = 0;
  syncUrlParams(true);
  return runSearch();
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

async function runSearch(opts = {}) {
  // Only the run that follows a logout is left out of the history, whatever becomes of it.
  const skipRecord = unrecordedQ;
  unrecordedQ = null;
  const focusBefore = document.activeElement;
  ensureUi();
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
  if (!opts.retried) hideNotice();
  // Synchronous, before the first await: the previous search's results are never painted for the new one.
  resetResultsView();
  showSearchLoading(true);
  try {
    const params = { ...conditionParams(), start: state.start, num: state.num };
    // The deep pages of a fused query are exact only with the offset the previous response returned.
    if (state.start > 0 && state.offset > 0) params.offset = state.offset;
    // Relevance for a keyword, name order when browsing; an explicit choice always wins.
    const sort = effectiveSort(state.sort, hasKeyword());
    if (sort) params.sort = sort;
    if (state.collapseGroup) params.collapse_group = state.collapseGroup;
    // The file-type facet, and a count for every modified-date and size preset.
    params["facet.field"] = ["filetype", "label"];
    params["facet.query"] = facetQueryClauses();
    // With a file type chosen, the types are counted again without that choice, so the others
    // stay on offer (a failure of that side request costs only that).
    const mainRequest = api.get("/search", params, { signal });
    const typesToo = (state.facets.filetype || []).length > 0
      ? api.get("/search", typeFacetParams(), { signal }).catch(e => { if (e && e.name === "AbortError") throw e; return null; })
      : Promise.resolve(null);
    const [env, typeFacet] = await Promise.all([mainRequest, typesToo]);
    // Superseded, the results view left, or the user logged out meanwhile: the answer is no longer
    // anyone's to see.
    if (signal.aborted) return;
    // The offset belongs to the query: the latest response is authoritative, and the address
    // bar and the page links below follow it.
    const prevOffset = state.offset;
    state.offset = nonNegativeInt(env.offset);
    if (state.offset !== prevOffset) syncUrlParams(false);
    ui.typeFacet = typeFacet;
    // The server caps num at page_size_max and says what it served. The page links step by that
    // size, not by the one asked for: with num=500 capped to 100, page 2 starts at 100, not 500.
    const served = Number(env.page_size);
    if (served > 0 && served < state.num) state.num = served;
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
    if (signal.aborted) return;
    renderFilters(env, labels);
    renderLocation();
    syncToolbar();
    syncTree(env);
    restoreLostFocus(focusBefore);
    if (hasKeyword()) {
      if (state.q !== skipRecord) pushRecent(state.q);
      renderRecent();
    }
    // Hide inline validation error box on successful results.
    const eb = document.getElementById("search-error");
    if (eb) eb.classList.add("d-none");
    // Fetch related queries and content concurrently (abortable on next search).
    loadRelated(state.q, currentRelatedAbort.signal);
    document.dispatchEvent(new CustomEvent("fess:search:after", { detail: env }));
  } catch (e) {
    // Superseded or left: the newer search (or the other view) owns the UI.
    if (!isCurrentSearch(gen) || (e && e.name === "AbortError")) return;
    // A 400 while a sort was in effect is most likely the server refusing that sort (Type and
    // Location sort on fields query.additional.sort.fields has to list): say so, drop the sort
    // and show the default order instead of an empty page.
    const fallback = !opts.retried && sortFallback({ httpStatus: e && e.httpStatus, code: e && e.code, sort: state.sort });
    if (fallback) {
      if (fallback.column) markUnsupported(fallback.column);
      showNotice(t("fs.sort_unsupported", { column: fallback.column ? t("fs.sort_" + fallback.column) : state.sort }));
      state.sort = fallback.sort;
      state.sortDirty = true;
      syncUrlParams(false);
      return runSearch({ retried: true });
    }
    const errBox = document.getElementById("search-error");
    if (e && (e.code === "invalid_request" || e.code === "INVALID_REQUEST" || e.httpStatus === 400)) {
      // A refused search has nothing to show, not even the filters rendered for it.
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
    // 503 passes: the search engine is restarting, say. Not retried here: api.js does not pass on its Retry-After.
    const msg = (e && e.name === "NetworkError") ? t("error.network")
              : (e && (e.code === "auth_required" || e.code === "AUTH_REQUIRED")) ? t("error.auth_required")
              : (e && e.httpStatus === 503) ? t("error.body_503")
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

// ─── the screen: list, tree, preview, toolbar, location, filters ────────────────

/** Controllers and preferences of the results screen, created once its markup exists. */
const ui = { typeFacet: null, ready: false, view: loadViewMode(), workspace: null, list: null, tree: null, homeTree: null, preview: null, queryId: "" };

const $ = id => document.getElementById(id);

/** Narrow screens show the folder tree as a drawer and the preview as a sheet (900px, as styles.css). */
const isNarrow = () => !!(window.matchMedia && window.matchMedia("(max-width: 899.98px)").matches);

/** The folders the tree starts at, from the theme settings of the current /ui/config (none on Fess 15.9 and earlier). */
const getRoots = () => configuredRoots(api.getConfig());

function ensureUi() {
  if (ui.ready) return;
  const resultsEl = $("results");
  if (!resultsEl) return; // the screen is not mounted (home view, or a page without it)
  ui.ready = true;
  ui.workspace = $("fs-workspace");
  if ($("fs-preview") && $("fs-preview-body")) ui.preview = createPreview({ workspace: ui.workspace, root: $("fs-preview") });
  ui.list = createListView({
    list: resultsEl,
    head: $("fs-head"),
    onSelect: onRowSelect,
    onTogglePreview: () => { if (ui.preview) { ui.preview.toggle(); syncToolbar(); } },
    onFocusTree: () => { if (ui.tree) ui.tree.focus(); },
  });
  if ($("fs-tree")) {
    ui.tree = createTreeView({
      root: $("fs-tree"), status: $("fs-tree-status"), warning: $("fs-tree-warning"),
      getBase: () => conditionParams({ withScope: false }),
      getRoots,
      onSelect: scope => { if (isNarrow()) closeTreeDrawer(false); setScope(scope); },
      onFocusList: () => { if (ui.list) ui.list.focusActive(); },
    });
  }
  wireScreen();
  renderRecent();
  syncToolbar();
}

/** A row became the selected one: the preview pane follows (and a click opens the sheet on a narrow screen). */
function onRowSelect(doc, index, source) {
  if (!ui.preview) return;
  ui.preview.show(doc, { ...rowContext(ui.queryId), index }, { reveal: source === "click" });
  syncToolbar();
}

/** Narrow the results to a folder (or, with null, to every source); a history entry, a new search. */
function setScope(scope) {
  const wanted = scope && scopeKey(scope) ? scope : null;
  // A path too deep for an ex_q clause is searched from its nearest folder that fits.
  const fitted = wanted ? fitScope(wanted) : null;
  state.scope = fitted;
  const done = commit();
  if (wanted && scopeKey(wanted) !== scopeKey(fitted)) showNotice(t("fs.scope_too_long"));
  return done;
}

function applySortColumn(column) {
  state.sort = nextSort(state.sort, column, hasKeyword());
  state.sortDirty = true;
  return commit();
}

function setViewMode(mode) {
  if (!VIEW_MODES.includes(mode)) return;
  ui.view = mode;
  saveViewMode(mode);
  if (ui.list) ui.list.setView(mode, { queryId: ui.queryId });
  syncToolbar();
}

// ── notices (non-blocking) ──

function showNotice(text) {
  const box = $("fs-notice");
  if (!box) return;
  clear(box);
  box.appendChild(el("span", { text }));
  const close = iconButton({ icon: uiIcon("close"), label: t("fs.close"), onClick: hideNotice });
  box.appendChild(close);
  box.classList.remove("d-none");
}

function hideNotice() {
  const box = $("fs-notice");
  if (box) { clear(box); box.classList.add("d-none"); }
}

// ── the folder drawer on narrow screens ──

function treeDrawerOpen() {
  return !!(ui.workspace && ui.workspace.dataset.tree === "open");
}

function openTreeDrawer() {
  if (!ui.workspace) return;
  ui.workspace.dataset.tree = "open";
  const toggle = $("fs-tree-toggle");
  if (toggle) toggle.setAttribute("aria-expanded", "true");
  if (ui.tree) ui.tree.focus();
}

function closeTreeDrawer(restoreFocus) {
  if (!ui.workspace) return;
  ui.workspace.dataset.tree = "closed";
  const toggle = $("fs-tree-toggle");
  if (toggle) { toggle.setAttribute("aria-expanded", "false"); if (restoreFocus) toggle.focus(); }
}

// ── toolbar ──

const SORT_COLUMNS = ["relevance", "name", "modified", "size", "type", "location"];

/** The options drawer's name for a sort value (e.g. "by Date (desc)"); the value itself when it does not list it. */
function drawerSortLabel(sort) {
  const sel = $("sortSearchOption");
  const opt = sel && Array.from(sel.options).find(o => o.value === sort);
  return opt ? opt.textContent : sort;
}

/** Bring the sort control, view toggle, preview toggle and filter button in line with the state. */
function syncToolbar() {
  const keyword = hasKeyword();
  const current = describeSort(state.sort, keyword);
  const select = $("fs-sort-select");
  if (select) {
    clear(select);
    if (!current.column) {
      // A sort from the options drawer that no column sorts by (created, click_count, ...):
      // name it here rather than leave Name showing.
      const opt = el("option", { text: drawerSortLabel(state.sort), attrs: { value: "" } });
      opt.disabled = true;
      select.appendChild(opt);
    }
    for (const column of SORT_COLUMNS) {
      if (column === "relevance" && !keyword) continue;
      const opt = el("option", { text: t("fs.sort_" + column), attrs: { value: column } });
      if (!isSortSupported(column)) opt.disabled = true;
      select.appendChild(opt);
    }
    select.value = current.column;
  }
  const dir = $("fs-sort-dir");
  if (dir) {
    clear(dir);
    dir.appendChild(uiIcon(current.dir === "asc" ? "sort-asc" : "sort-desc"));
    const label = current.dir === "asc" ? t("fs.sort_asc") : t("fs.sort_desc");
    dir.setAttribute("aria-label", label);
    dir.title = label;
    dir.disabled = !current.column || current.column === "relevance";
  }
  document.querySelectorAll("#fs-view-toggle [data-view]").forEach(btn => {
    btn.setAttribute("aria-pressed", btn.dataset.view === ui.view ? "true" : "false");
  });
  const previewToggle = $("fs-preview-toggle");
  if (previewToggle) previewToggle.setAttribute("aria-pressed", ui.preview && ui.preview.isOpen() ? "true" : "false");
}

/** Wire the screen's static controls once. */
function wireScreen() {
  const on = (id, type, fn) => { const node = $(id); if (node) node.addEventListener(type, fn); };
  on("fs-sort-select", "change", ev => {
    const column = ev.target.value;
    if (column === describeSort(state.sort, hasKeyword()).column) return;
    state.sort = firstSort(column);
    state.sortDirty = true;
    commit();
  });
  on("fs-sort-dir", "click", () => applySortColumn(describeSort(state.sort, hasKeyword()).column));
  document.querySelectorAll("#fs-view-toggle [data-view]").forEach(btn => btn.addEventListener("click", () => setViewMode(btn.dataset.view)));
  on("fs-preview-toggle", "click", () => { if (ui.preview) { ui.preview.toggle(); syncToolbar(); } });
  on("fs-filter-toggle", "click", () => {
    const panel = $("fs-filters");
    if (!panel) return;
    const open = panel.classList.contains("d-none");
    panel.classList.toggle("d-none", !open);
    $("fs-filter-toggle").setAttribute("aria-expanded", open ? "true" : "false");
  });
  on("fs-tree-toggle", "click", () => (treeDrawerOpen() ? closeTreeDrawer(true) : openTreeDrawer()));
  on("fs-tree-close", "click", () => closeTreeDrawer(true));
  on("fs-scrim", "click", () => closeTreeDrawer(true));
  on("fs-up", "click", () => { if (state.scope) setScope(parentScope(state.scope)); });
  on("fs-copy-path", "click", ev => {
    if (!state.scope) return;
    const btn = ev.currentTarget;
    copyText(scopeDisplayPath(state.scope)).then(() => flashCopied(btn, t("fs.path_copied")), () => announce(t("fs.copy_failed")));
  });
  document.querySelectorAll("[data-fs-clear-recent]").forEach(btn => btn.addEventListener("click", () => { clearRecent(); renderRecent(); }));
  // The column headings stick just below the location bar and toolbar, whatever height those are.
  const sticky = document.querySelector(".fs-sticky");
  if (sticky && window.ResizeObserver) {
    new ResizeObserver(() => document.documentElement.style.setProperty("--fs-sticky-h", sticky.offsetHeight + "px")).observe(sticky);
  }
}

// ── location bar ──

function renderLocation() {
  const list = $("fs-crumbs");
  if (!list) return;
  clear(list);
  const scope = state.scope;
  const crumb = (label, target, current, title) => {
    const li = el("li", { className: "fs-crumb" });
    const btn = el("button", { className: "fs-crumb-btn", text: label, attrs: { type: "button", title: title || label } });
    if (current) btn.setAttribute("aria-current", "location");
    btn.addEventListener("click", () => { if (!current) setScope(target); });
    li.appendChild(btn);
    list.appendChild(li);
  };
  crumb(t("fs.scope_all"), null, !scope);
  const trail = breadcrumb(scope);
  trail.forEach((c, i) => crumb(c.label, c.scope, i === trail.length - 1, scopeDisplayPath(c.scope)));
  const path = scope ? scopeDisplayPath(scope) : "";
  list.classList.toggle("fs-crumbs--win", path.startsWith("\\\\"));
  const up = $("fs-up");
  if (up) up.disabled = !scope;
  const copy = $("fs-copy-path");
  if (copy) copy.disabled = !scope;
  const text = $("fs-pathtext");
  // A source on its own is already the whole breadcrumb; the path line is for folders.
  const showPath = !!scope && scope.type === "url";
  if (text) { text.textContent = showPath ? path : ""; text.title = path; text.classList.toggle("d-none", !showPath); }
}

// ── filters ──

/** Toggle `value` in an array stored under `key` of `store`, dropping the key when it empties. */
function toggleIn(store, key, value) {
  const arr = (store[key] = store[key] || []);
  const i = arr.indexOf(value);
  if (i >= 0) arr.splice(i, 1); else arr.push(value);
  if (arr.length === 0) delete store[key];
}

function toggleType(value) {
  toggleIn(state.facets, "filetype", value);
  return commit();
}

function toggleLabel(value) {
  toggleIn(state.facets, "label", value);
  return commit();
}

/** One date or size preset on; choosing the active one switches it off, another replaces it. */
function pickPreset(clause) {
  const group = presetFor(DATE_PRESETS, clause) ? DATE_PRESETS : SIZE_PRESETS;
  const inGroup = new Set(group.map(p => p.clause));
  const wasActive = state.facetQueries.includes(clause);
  state.facetQueries = state.facetQueries.filter(c => !inGroup.has(c));
  if (!wasActive) state.facetQueries.push(clause);
  return commit();
}

function clearFilters() {
  state.facets = {};
  state.fields = {};
  state.facetQueries = [];
  state.exQ = [];
  return commit();
}

/** The chips for every active filter (the folder is in the location bar, not here). */
function activeChips(labels) {
  const known = new Map((labels || []).map(l => [l.value, l.label]));
  const chips = [];
  (state.facets.filetype || []).forEach(v => chips.push({ label: t("fs.filter_type") + ": " + typeName(v), remove: () => toggleType(v) }));
  state.facetQueries.forEach(clause => {
    const date = presetFor(DATE_PRESETS, clause);
    const preset = date || presetFor(SIZE_PRESETS, clause);
    const title = t(date ? "fs.filter_modified" : "fs.filter_size");
    chips.push({ label: preset ? title + ": " + t(preset.labelKey) : clause, remove: () => pickPreset(clause) });
  });
  (state.facets.label || []).forEach(v => chips.push({ label: t("fs.filter_label") + ": " + (known.get(v) || v), remove: () => toggleLabel(v) }));
  // Explicit field filters (the drawer's label select, the user's default labels). A label is
  // shown by its name from label_options, as everywhere else a label is chosen.
  const labelOptions = (api.getConfig() || {}).label_options || [];
  for (const [field, values] of Object.entries(state.fields)) {
    (Array.isArray(values) ? values : []).forEach(v => {
      const option = field === "label" ? labelOptions.find(o => o.value === v) : null;
      chips.push({
        label: (field === "label" ? t("fs.filter_label") : field) + ": " + (option ? (option.name || option.value) : v),
        remove: () => { toggleIn(state.fields, field, v); return commit(); },
      });
    });
  }
  state.exQ.forEach(clause => chips.push({
    label: clause,
    remove: () => { state.exQ = state.exQ.filter(c => c !== clause); return commit(); },
  }));
  return chips;
}

function renderFilters(env, labels) {
  const panel = $("fs-filters");
  const cfg = api.getConfig() || {};
  let active = 0;
  if (panel) active = renderFilterPanel(panel, { env, typeFacet: ui.typeFacet, state, cfg, labels, onType: toggleType, onPreset: pickPreset, onLabel: toggleLabel });
  const chips = $("active-chips");
  if (chips) renderChips(chips, activeChips(labels), { onClearAll: clearFilters });
  const badge = $("fs-filter-count");
  if (badge) {
    badge.textContent = active ? String(active) : "";
    badge.classList.toggle("d-none", !active);
  }
}

// ── folder tree ──

/** The folder counts depend on the keyword and filters, not on the folder, the page or the sort. */
function treeCountsKey() {
  return JSON.stringify(conditionParams({ withScope: false }));
}

function syncTree(env) {
  if (!ui.tree) return;
  ui.tree.sync({
    key: treeCountsKey(),
    scope: state.scope,
    docs: env.data || [],
    count: env.record_count,
    relation: env.record_count_relation,
  });
}

/** The home view's folder browser: the sources, expandable, each leading into the results. */
export function renderHomeBrowse() {
  const root = $("home-tree");
  if (root) {
    if (!ui.homeTree) {
      ui.homeTree = createTreeView({
        root, status: $("home-tree-status"), warning: $("home-tree-warning"),
        getBase: () => ({ q: "" }),
        getRoots,
        browse: true,
        onSelect: scope => navigate("search?ex_q=" + encodeURIComponent(scopeClause(scope))),
      });
    }
    ui.homeTree.loadHome();
  }
  renderRecent();
}

// ── recent searches ──

export function renderRecent() {
  const items = getRecent();
  for (const id of ["fs-recent", "home-recent"]) {
    const section = $(id);
    if (!section) continue;
    const list = section.querySelector("ul");
    if (list) {
      clear(list);
      items.forEach(q => {
        const li = el("li");
        li.appendChild(el("a", { text: q, attrs: { href: "search?q=" + encodeURIComponent(q), "data-spa": "" } }));
        list.appendChild(li);
      });
    }
    section.classList.toggle("d-none", items.length === 0);
  }
}

// ── page-wide keys: / focuses the search box, Esc closes the preview or the folder drawer ──

function onGlobalKey(ev) {
  // The options drawer is a panel over the page: while it is open, the page-wide keys are its own
  // (app.js closes it on Escape), not the preview pane's or the search box's.
  const drawer = $("searchOptions");
  if (drawer && drawer.classList.contains("show")) return;
  const results = $("results-view");
  const home = $("home-view");
  const onResults = !!results && !results.hasAttribute("hidden");
  const onHome = !!home && !home.hasAttribute("hidden");
  if (!onResults && !onHome) return;
  const action = globalKey({
    key: ev.key, editable: isEditable(ev.target), ctrlKey: ev.ctrlKey, metaKey: ev.metaKey, altKey: ev.altKey,
    overlayOpen: onResults && (treeDrawerOpen() || !!(ui.preview && ui.preview.isOpen())),
  });
  if (!action) return;
  if (action.type === "focus-search") {
    const input = $(onHome ? "contentQuery" : "query");
    if (input) { ev.preventDefault(); input.focus(); if (input.select) input.select(); }
  } else if (action.type === "close") {
    ev.preventDefault();
    if (treeDrawerOpen()) closeTreeDrawer(true);
    else if (ui.preview) ui.preview.close();
    syncToolbar();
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
      // Leaving the results: stop any preview load and release its Blob; shut the folder drawer.
      if (ui.preview) ui.preview.clear();
      if (treeDrawerOpen()) closeTreeDrawer(false);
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
  state.scope = null;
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
  // Sort each ex_q clause back into the store its control reads (folder scope, file types,
  // modified / size presets, labels); any other clause (e.g. from advanced search) is kept as is.
  const classified = classifyExQ(params.getAll("ex_q"));
  state.scope = classified.scope;
  state.facets = classified.facets;
  state.facetQueries = classified.facetQueries;
  state.exQ = classified.exQ;
  state.sortDirty = false;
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
  state.scope = null;
  state.sortDirty = false;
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

/** The query on screen at a logout: it runs again for the guest and is not recorded. */
let unrecordedQ = null;
/** The same query, kept for the next login: that runs it once more, for someone else. */
let carriedQ = null;

/** Forget the recent searches (on logout: the next user of this browser must not see them). */
export function forgetRecent() {
  // A search still waiting for its answer belongs to the user who is leaving.
  if (currentSearchAbort) currentSearchAbort.abort();
  clearRecent();
  carriedQ = document.getElementById("results-view")?.hidden === false ? state.q : null;
  unrecordedQ = carriedQ;
  renderRecent();
}

/** Call before the route runs again after a login: a query left from the last logout stays out of the history. */
export function skipCarriedQuery() {
  // Not when the guest has left those results: nothing runs now, and the flag would wait for a later search.
  // The address is what runs again: the search state is empty after a change of user (dropUserData).
  const q = new URLSearchParams(location.search).get("q") || "";
  const onScreen = document.getElementById("results-view")?.hidden === false && q === carriedQ;
  unrecordedQ = onScreen ? carriedQ : null;
  carriedQ = null;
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
  cancelSearch(); // also closes the preview; an answer still on its way must not bring any of it back
  // app.js has emptied the labels and defaults in the config, so this takes them out of the state
  // and the label select too.
  resetSearchState();
  resetResultsView();
  // Both folder trees list what that user could see.
  ui.tree?.reset();
  ui.homeTree?.reset();
  // The recent searches on screen are that user's: draw the list of whoever is here now.
  renderRecent();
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
  ensureUi();
  document.addEventListener("keydown", onGlobalKey);
  const form = document.getElementById("search-form");
  const input = document.getElementById("query");
  const dropdown = document.getElementById("suggest-dropdown");
  if (form) {
    form.addEventListener("submit", ev => {
      ev.preventDefault();
      const q = input.value.trim();
      // A new query from the header search box starts a fresh search, so any facet
      // filters applied to the previous query are reset (they no longer apply). The
      // folder the user is in is not a filter of that query but where they are looking:
      // the search stays inside it, and its breadcrumb is how to widen it again.
      state.facets = {};
      state.fields = {};
      state.facetQueries = [];
      const keepScope = scopeClause(state.scope);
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
      if (keepScope) params.append("ex_q", keepScope);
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
  // The label filter exists only when the server shows labels at all.
  const cfg = api.getConfig() || {};
  if (!(cfg.features && cfg.features.display_label_type)) return [];
  try {
    const env = await api.get("/labels");
    return env.labels || [];
  } catch { return []; }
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
  // The star is an inline SVG; styles.css fills it while aria-pressed is true.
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
  // The row may be gone by the time the answer arrives.
  const gen = searchGeneration;
  const userId = getCurrentUser()?.user_id;
  // #3 (parity js/search.js:137): include query_id so the click is attributed to its query.
  const add = () => api.post("/documents/" + encodeURIComponent(docId) + "/favorite", { query_id: queryId || "" });
  try {
    const env = await add().catch(async e => {
      // The same user logged in again in another tab: the page's CSRF token went stale. Once more with a new one.
      if (isCsrfRefusal(e) && await renewCsrfForSameUser()) return add();
      throw e;
    });
    setFavoriteUi(btn, !!env.favorite, env.count || 0);
    setFavoriteNote(btn, "");
  } catch (e) {
    // Somebody else signed in meanwhile: the page was brought to them, there is nothing to ask for.
    const nowId = getCurrentUser()?.user_id;
    if (nowId && nowId !== userId) return;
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

/** Why a favorite was not added, on a line across the row under its cells; an empty message takes it away. */
function setFavoriteNote(btn, message) {
  const row = btn.closest(".fs-row");
  row.querySelector(":scope > .favorite-error")?.remove();
  if (!message) return;
  const cell = row.appendChild(el("div", { className: "favorite-error small text-danger", attrs: { role: "gridcell" } }));
  cell.appendChild(el("span", { text: message, attrs: { role: "alert" } }));
}

// Exported for later tasks (facets, pagination, etc.) to mutate state and re-run.
export const _state = state;
// renderPopularWords is exported inline at its declaration (line ~1515); do NOT
// re-export it here — a duplicate export is a module-level SyntaxError that aborts
// the entire SPA bootstrap (app.js never runs, so the home view never renders).
export { runSearch, el, buildResultCard, buildGoUrl, renderSearchOptions, syncSearchInputs, plainTitle, ensureOsddLink };
