// SPDX-License-Identifier: Apache-2.0
//
// search.js — code-aware search engine + result cards for the codesearch theme.
//
// Reads the URL as the single source of truth (q, start, num, sort), translates
// the query box through query.js (parseQuery → toFessQuery), and renders code
// result cards with an organization/repository/path breadcrumb, an open-in-repo
// link, a language badge, a favorite control, a line-number gutter parsed from
// the ingest-time `Lnn:` prefixes, and the match-highlighted snippet.
//
// XSS-safety contract: every field value is written with document.createElement +
// textContent. The ONLY place HTML is injected is the snippet body, via
// renderHighlightedSnippet() from format.js, which parses the server snippet in
// an inert <template> and keeps only the <strong>/<em> match tags.
// No untrusted string is ever passed to innerHTML anywhere else in this module.
//
// Syntax coloring (highlight.js) is DEFERRED — see the report. Applying a
// tokenizer over already-escaped HTML that contains the server's <strong>/<em>
// match tags cannot be done without risking tag corruption or an XSS regression,
// so the must-haves (match-highlight, gutter, monospace, XSS safety) ship alone.

import * as api from "./api.js";
import { t, getLocale } from "./i18n.js";
import { escapeHtml, formatFileSize, formatDate, renderHighlightedSnippet } from "./format.js";
import { historyState, navigate } from "./router.js";
import { parseQuery, toFessQuery, qualifierToFess, qualifierText, addQualifier, removeQualifier, hasOperators, QUALIFIER_MAP } from "./query.js";

/** Guard: prevent duplicate event-listener registration on hot-reload / re-attach. */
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

/** The seven custom codesearch fields. A doc is "code" when at least one is present. */
const CODE_FIELDS = ["domain", "organization", "repository", "path", "repository_url", "owner", "homepage"];

/** Density preference key (persisted to localStorage). */
const DENSITY_KEY = "codesearch.density";

/**
 * Sort options offered in the summary sort control. Values map to Fess sort keys.
 * Relevance is an explicit score.desc: an empty sort now means the user's default sort.
 */
const SORT_OPTIONS = [
  { value: "score.desc",         key: "search.sort.relevance" },
  { value: "last_modified.desc", key: "search.sort.created_desc" },
  { value: "last_modified.asc",  key: "search.sort.created_asc" },
  { value: "content_length.desc", key: "search.sort.length_desc" },
];

/**
 * Module-level search state. The URL is authoritative; runFromUrl() hydrates
 * this object from location.search before every search.
 */
const state = {
  q: "",
  start: 0,
  offset: 0,            // rank-fusion offset the server returned for this query; echoed with start > 0
  num: 20,
  sort: "",
  collapseGroup: "",    // collapsed_docs_group of a hit: lists the documents of that collapse group
  requestedTime: 0,
};

// What the collapsed hits of a search stand for (features.collapse_type): the label of the link to
// the documents of a group, and the banner shown while one group is listed.
const COLLAPSE_LABELS = { minhash: "result.similar", host: "result.same_host" };
const COLLAPSE_STATUS_LABELS = {
  minhash: "labels.similar_doc_result_status",
  host: "labels.same_host_result_status"
};

// ---------------------------------------------------------------------------
// Small DOM + safety helpers
// ---------------------------------------------------------------------------

/**
 * Create an element. opts.text sets textContent (XSS-safe); opts.attrs / dataset
 * set attributes. Never assigns innerHTML.
 */
function el(tag, opts) {
  const node = document.createElement(tag);
  if (!opts) return node;
  if (opts.className) node.className = opts.className;
  if (opts.text != null) node.textContent = opts.text;
  if (opts.attrs) for (const [k, v] of Object.entries(opts.attrs)) node.setAttribute(k, String(v));
  if (opts.dataset) for (const [k, v] of Object.entries(opts.dataset)) node.dataset[k] = String(v);
  return node;
}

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
 * allowedLinkSchemes); otherwise "#". Prevents javascript:/data:/vbscript: injection through
 * any field used as href.
 */
function safeHref(url) {
  if (!url || typeof url !== "string") return "#";
  try {
    const u = new URL(url, location.href);
    if (isLinkSchemeAllowed(u)) return url;
  } catch {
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

/** True when the document carries any of the seven codesearch fields. */
function isCodeDoc(d) {
  return CODE_FIELDS.some(f => d[f] != null && String(d[f]).trim() !== "");
}

/**
 * Best-effort "open in repository" URL.
 * - repository_url + "/blob/HEAD/" + path  when both are present;
 * - repository_url                          when only it is present;
 * - url                                     otherwise.
 * Always passed through safeHref so an unsafe scheme degrades to "#".
 */
function openInRepoHref(d) {
  const repo = d.repository_url ? String(d.repository_url).replace(/\/+$/, "") : "";
  if (repo && d.path) {
    // Encode each segment: a file name with "#", "?" or "%" would otherwise end the path
    // (or be read as an escape) when the browser follows the link.
    const path = String(d.path).replace(/^\/+/, "").split("/").map(encodeURIComponent).join("/");
    return safeHref(repo + "/blob/HEAD/" + path);
  }
  if (repo) return safeHref(repo);
  return safeHref(d.url || "");
}

// ---------------------------------------------------------------------------
// Snippet → line-number gutter + code rendering
// ---------------------------------------------------------------------------

/**
 * The snippet for a doc, as the already-escaped HTML renderHighlightedSnippet()
 * expects.
 *
 * content_description arrives escaped by ViewHelper.getContentDescription();
 * digest is the raw index field, so it has to be escaped here to meet the same
 * contract. Without that a digest like "Michael Froh <msfroh@example.com>"
 * would have the address parsed as a tag and dropped.
 *
 * @param {Object} d - one element of env.data
 * @returns {string} snippet HTML, or "" when the doc has neither field
 */
function snippetHtml(d) {
  return d.content_description || escapeHtml(d.digest || "");
}

/**
 * Cut a snippet where the server joined two highlight fragments. The join is a bare "..." and the
 * fragment after it can start in the middle of a line, so its text does not belong to the line in
 * front. Every fragment holds a match: only a "..." with a match on both sides can be a join, and
 * one of the code itself anywhere else is left alone. The dots stay with the text before them, so a
 * "..." of the code that is taken for a join costs a line break, never a character. A Java
 * varargs parameter ("(String... names)") is common enough between two matches to be told apart.
 *
 * @param {string} text - snippet HTML with no "...L<n>:" join left in it
 * @returns {string[]} the fragments
 */
function splitFragments(text) {
  // The snippet is escaped HTML, so the ">" of "List<String>..." reads "&gt;" here.
  const plain = part => part.replace(/<[^>]*>/g, "");
  const isVarargs = at => /\(.*(?:\b[A-Z]\w*|\b(?:int|long|char|byte|short|float|double|boolean)|\]|&gt;)$/.test(plain(text.slice(text.lastIndexOf("\n", at) + 1, at)))
    && /^ [A-Za-z_$][\w$]*\s*[),]/.test(plain(text.slice(at + 3, at + 83)));
  const matches = [...text.matchAll(/<(?:strong|em)\b/gi)].map(m => m.index);
  const fragments = [];
  let from = 0;
  for (const join of text.matchAll(/\.\.\.(?!\.)/g)) {
    if (join.index > matches[0] && join.index < matches[matches.length - 1] && !isVarargs(join.index)) {
      fragments.push(text.slice(from, join.index + 3));
      from = join.index + 3;
    }
  }
  fragments.push(text.slice(from));
  return fragments;
}

/**
 * Render the highlighted snippet into a two-column code block: a line-number
 * GUTTER (parsed from leading `Lnn:` tokens) and the code text. The line number
 * is NEVER part of the copyable code column.
 *
 * The snippet text is HTML (its text is entity-escaped and it may contain the
 * server's <strong>/<em> match tags). We split it into physical lines, strip a
 * leading `L<number>:` per line for the gutter, and inject the remainder through
 * renderHighlightedSnippet so the match tags survive, the entities decode back
 * to their characters, and any other markup is dropped. A fragment that starts
 * in the middle of a line gets a row of its own, marked "⋯" instead of a number.
 *
 * Splitting HTML on newlines can cut a match tag in half if the server ever
 * wraps one across a line. That degrades rather than corrupts: each line is
 * parsed on its own, so the opening half auto-closes at end of line and the
 * orphaned closing half is discarded, costing the highlight on the later line
 * but no text.
 *
 * @param {string} raw - snippetHtml(d) (may contain Lnn: prefixes + <strong>/<em>)
 * @returns {HTMLElement} a <div class="code-block">
 */
function buildCodeBlock(raw) {
  const block = el("div", { className: "code-block" });
  const text = String(raw || "");
  // Server fragments are usually joined by <br> or newlines; normalise <br> to \n
  // so each physical line becomes one gutter row. Case-insensitive, tolerant of
  // <br>, <br/>, <br />.
  // The server joins its fragments with "..."; a fragment that starts on a line of its own
  // ("...L42:code") would otherwise land inside the previous row with its marker as code text.
  // Those joins are certain, so they are cut first and the others are looked for between them.
  const pieces = text.replace(/<br\s*\/?>/gi, "\n").split(/\.\.\.(?=L\d+:)/);
  const lines = pieces.flatMap(piece => splitFragments(piece).flatMap((fragment, f) =>
    fragment.split("\n").map((line, i) => ({ line, detached: f > 0 && i === 0 }))));
  const numbered = lines.some(({ line }) => /^\s*L\d+:/.test(line));
  for (const [index, { line, detached }] of lines.entries()) {
    if ((line === "" || (detached && !line.trim())) && lines.length > 1) {
      // Skip stray empty fragments only when there is other content.
      continue;
    }
    // In a numbered snippet every line starts with its marker, so what is left of one the server
    // cut ("L", "L3", "L...") or the dots of a join are not code.
    if (numbered && index > 0 && !detached && /^(?:L\d*)?\.*$/.test(line)) continue;
    const row = el("div", { className: "code-row" });
    const gutter = el("span", { className: "code-gutter", attrs: { "aria-hidden": "true" } });
    // Parse a leading line-number token: optional whitespace, "L", digits, ":".
    const m = line.match(/^\s*L(\d+):(.*)$/);
    let codeText = line;
    if (m) {
      gutter.textContent = m[1];
      codeText = m[2];
    } else {
      // Blank gutter cell for un-prefixed lines; a fragment from elsewhere says so.
      gutter.textContent = detached ? "⋯" : "";
    }
    const code = el("code", { className: "code-text" });
    // The ONLY HTML injection: codeText is a substring of the server snippet,
    // and renderHighlightedSnippet parses it in an inert <template> and keeps
    // only the two match tags.
    code.innerHTML = renderHighlightedSnippet(codeText); // eslint-disable-line no-unsanitized/property
    row.appendChild(gutter);
    row.appendChild(code);
    block.appendChild(row);
  }
  return block;
}

// ---------------------------------------------------------------------------
// Result card
// ---------------------------------------------------------------------------

/**
 * List the documents of one collapse group, or go back to the collapsed results ("" as the group).
 * The group travels in the address bar, in a history entry of its own: Back undoes it.
 */
function showCollapseGroup(group) {
  const params = new URLSearchParams(location.search);
  if (group) params.set("collapse_group", group); else params.delete("collapse_group");
  params.delete("start");
  params.delete("offset");
  navigate("search?" + params.toString());
}

/** The link to the documents a collapsed hit stands for, or null when it stands for itself only. */
function buildCollapsedLink(d) {
  const count = Number(d.collapsed_docs_count);
  if (!(count > 1) || !d.collapsed_docs_group) return null;
  const type = ((api.getConfig() || {}).features || {}).collapse_type;
  const link = el("a", {
    className: "similar",
    text: t(COLLAPSE_LABELS[type] || COLLAPSE_LABELS.minhash, { count }),
    attrs: { href: "#" }
  });
  link.addEventListener("click", ev => {
    ev.preventDefault();
    showCollapseGroup(d.collapsed_docs_group);
  });
  return link;
}

/** Append the footer parts, then the collapsed-documents link; an empty footer is left out. */
function appendFooter(li, d, parts) {
  const footer = el("div", { className: "result-foot mono" });
  const nodes = parts.map(part => el("span", { className: "foot-part", text: part }));
  const link = buildCollapsedLink(d);
  if (link) nodes.push(link);
  nodes.forEach((node, i) => {
    if (i > 0) footer.appendChild(el("span", { className: "foot-sep", attrs: { "aria-hidden": "true" }, text: " · " }));
    footer.appendChild(node);
  });
  if (nodes.length > 0) li.appendChild(footer);
}

/** Show the banner that names the listed collapse group, with the button that leaves it. */
function renderSimilarDocBanner() {
  const banner = document.getElementById("similar-doc-banner");
  if (!banner) return;
  while (banner.firstChild) banner.removeChild(banner.firstChild);
  banner.hidden = !state.collapseGroup;
  if (!state.collapseGroup) return;
  const type = ((api.getConfig() || {}).features || {}).collapse_type;
  const statusKey = COLLAPSE_STATUS_LABELS[type] || COLLAPSE_STATUS_LABELS.minhash;
  banner.appendChild(el("span", { text: t(statusKey) }));
  const closeBtn = el("button", {
    className: "btn-close",
    text: "×",
    attrs: { type: "button", "aria-label": t(statusKey) }
  });
  closeBtn.addEventListener("click", () => showCollapseGroup(""));
  banner.appendChild(closeBtn);
}

/**
 * Build a single <li> result card for a search document.
 * Code docs get the breadcrumb / open-in-repo / language-badge / gutter layout;
 * non-codesearch docs degrade to a generic title-link + snippet card.
 *
 * @param {Object} d - one element of env.data
 * @param {string} [queryId] - server query_id (for favorite attribution)
 * @param {number} [order] - 1-based result rank (the /go/ URL gets order - 1)
 * @returns {HTMLLIElement}
 */
function buildResultCard(d, queryId, order) {
  const li = el("li", {
    className: "result-card",
    dataset: { docId: d.doc_id || "", queryId: queryId || "" }
  });

  if (!isCodeDoc(d)) {
    return buildGenericCard(li, d, queryId, order);
  }

  // ---- Header: org / repo · path  +  open-in-repo  +  language badge  +  ★ ----
  const header = el("div", { className: "result-head" });

  const crumb = el("div", { className: "result-crumb mono" });
  if (d.organization) {
    crumb.appendChild(el("span", { className: "crumb-org", text: d.organization }));
    crumb.appendChild(document.createTextNode(" / "));
  }
  if (d.repository) {
    crumb.appendChild(el("span", { className: "crumb-repo", text: d.repository }));
  }
  if (d.path) {
    crumb.appendChild(document.createTextNode(" · "));
    crumb.appendChild(el("span", { className: "crumb-path", text: d.path }));
  }
  header.appendChild(crumb);

  const actions = el("div", { className: "result-actions" });

  // Language badge from filetype.
  if (d.filetype) {
    actions.appendChild(el("span", { className: "lang-badge", text: String(d.filetype) }));
  }

  // ↗ open-in-repo link (new tab, rel=noopener). Built best-effort.
  const openHref = openInRepoHref(d);
  if (openHref !== "#") {
    const open = el("a", {
      className: "open-repo",
      attrs: {
        href: openHref,
        target: "_blank",
        rel: "noopener",
        "aria-label": t("result.open_in_repo")
      }
    });
    open.appendChild(el("span", { className: "icon", attrs: { "aria-hidden": "true" }, text: "↗" }));
    actions.appendChild(open);
  }

  // ★ favorite control. Display gated on features.user_favorite (parity with the
  // reference theme); adding requires login (addFavorite handles the 401 gate).
  const features = (api.getConfig() || {}).features || {};
  if (features.user_favorite) {
    const favBtn = el("button", {
      className: "favorite-btn",
      attrs: { type: "button", "aria-pressed": "false", "aria-label": t("result.favorite_add") }
    });
    favBtn.appendChild(el("span", { className: "icon star", attrs: { "aria-hidden": "true" }, text: "☆" }));
    setFavoriteUi(favBtn, false, Number(d.favorite_count) || 0);
    actions.appendChild(favBtn);
  }
  header.appendChild(actions);
  li.appendChild(header);

  // ---- Body: line-gutter code block from content_description ----
  const snippet = snippetHtml(d);
  if (snippet) {
    li.appendChild(buildCodeBlock(snippet));
  }

  // ---- Footer: domain · owner · last_modified (omit absent pieces) ----
  const footParts = [];
  if (d.domain) footParts.push(d.domain);
  if (d.owner) footParts.push(d.owner);
  const dateStr = formatDate(d.last_modified || d.created);
  if (dateStr) footParts.push(dateStr);
  appendFooter(li, d, footParts);

  return li;
}

/**
 * Generic fallback card for non-codesearch indices: title link + snippet.
 * @param {HTMLLIElement} li - the (already-created) card element to fill
 * @param {Object} d
 * @param {string} [queryId] - server query_id (for the /go/ click-log URL)
 * @param {number} [order] - 1-based result rank; the /go/ click-log URL gets the
 *                           0-based position (order - 1), as the JSP sent
 */
function buildGenericCard(li, d, queryId, order) {
  li.classList.add("result-generic");
  const head = el("div", { className: "result-head" });
  const titleWrap = el("div", { className: "result-title", attrs: { dir: "auto" } });
  // Web/repo results keep their direct link; file-system results
  // (file:/smb:/smb1:/storage:/s3:/gcs:) cannot be navigated to directly from an
  // http(s) page, so route those through Fess's same-origin /go/ File Proxy.
  const url = d.url || "";
  let href = safeHref(url);
  try {
    const proto = new URL(url, location.href).protocol;
    if (proto === "file:" || proto === "smb:" || proto === "smb1:" ||
        proto === "storage:" || proto === "s3:" || proto === "gcs:") {
      href = buildGoUrl(url, d.doc_id, queryId, order - 1, state.requestedTime);
    }
  } catch (e) {
    // Unparseable URL — leave href as the safeHref result (already "#").
  }
  const a = el("a", {
    className: "result-link",
    attrs: href !== "#"
      ? { href, target: "_blank", rel: "noopener" }
      : {}
  });
  // content_title may carry highlight markup; fall back to title/url as text.
  if (d.content_title) {
    a.innerHTML = renderHighlightedSnippet(d.content_title); // eslint-disable-line no-unsanitized/property
  } else {
    a.textContent = d.title || d.url || "";
  }
  titleWrap.appendChild(a);
  head.appendChild(titleWrap);
  if (d.filetype) {
    const actions = el("div", { className: "result-actions" });
    actions.appendChild(el("span", { className: "lang-badge", text: String(d.filetype) }));
    head.appendChild(actions);
  }
  li.appendChild(head);

  const snippet = snippetHtml(d);
  if (snippet) {
    const body = el("div", { className: "result-snippet" });
    body.innerHTML = renderHighlightedSnippet(snippet); // eslint-disable-line no-unsanitized/property
    li.appendChild(body);
  }

  // Footer: url · size · last_modified.
  const parts = [];
  if (d.url) parts.push(d.url);
  const sizeStr = formatFileSize(d.content_length, getLocale());
  if (sizeStr) parts.push(sizeStr);
  const dateStr = formatDate(d.last_modified || d.created);
  if (dateStr) parts.push(dateStr);
  appendFooter(li, d, parts);
  return li;
}

// ---------------------------------------------------------------------------
// Favorites (best-effort; reuse the reference theme endpoint contract)
// ---------------------------------------------------------------------------

/**
 * The star's state. /api/v2 can only add a favorite (POST /documents/{id}/favorite answers a
 * repeat as an idempotent success, and there is no way to remove one), so a favorited star says
 * it is a favorite and offers nothing: it is not a toggle that a second click could undo.
 */
function setFavoriteUi(btn, on, count) {
  btn.setAttribute("aria-pressed", on ? "true" : "false");
  btn.setAttribute("aria-label", on ? t("result.favorite_added") : t("result.favorite_add"));
  // aria-disabled, not disabled: a button that disables itself under the keyboard drops the focus.
  if (on) btn.setAttribute("aria-disabled", "true"); else btn.removeAttribute("aria-disabled");
  btn.classList.toggle("is-on", !!on);
  const icon = btn.querySelector(".star");
  if (icon) icon.textContent = on ? "★" : "☆";
  btn.dataset.count = String(count || 0);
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
    const env = await api.post("/documents/" + encodeURIComponent(docId) + "/favorite", { query_id: queryId || "" });
    setFavoriteUi(btn, !!env.favorite, env.count || 0);
    setFavoriteNote(btn, "");
  } catch (e) {
    // 401/403: adding a favorite requires login — open the login modal if present.
    if (isCurrentSearch(gen) && e && (e.code === "auth_required" || e.code === "AUTH_REQUIRED" || e.httpStatus === 401 || e.httpStatus === 403)) {
      const modal = document.getElementById("login-modal");
      if (modal && window.bootstrap && window.bootstrap.Modal) {
        window.bootstrap.Modal.getOrCreateInstance(modal).show();
      } else if (modal) {
        modal.classList.add("show");
        modal.removeAttribute("aria-hidden");
      }
    }
    setFavoriteNote(btn, e?.details?.reason === "rebuild_in_progress" ? t("error.rebuild_in_progress") : "");
    // other errors: favorites are best-effort, ignore.
  }
}

/** Why a favorite was not added, in a line under the header of the card; an empty message takes it away. */
function setFavoriteNote(btn, message) {
  const head = btn.closest(".result-head");
  if (head.nextElementSibling?.classList.contains("favorite-error")) head.nextElementSibling.remove();
  if (message) head.after(el("div", { className: "favorite-error alert alert-danger", text: message, attrs: { role: "alert" } }));
}

/** Bulk-sync per-user favorite state for all rendered cards in one request. */
async function syncFavorites(queryId) {
  if (!queryId) return;
  const gen = searchGeneration;
  try {
    const env = await api.get("/favorites", { query_id: queryId });
    if (!isCurrentSearch(gen)) return;
    const favorited = new Set((env.data || []).map(item => String(item.doc_id || item)));
    const list = document.getElementById("results");
    if (!list) return;
    list.querySelectorAll("li[data-doc-id]").forEach(li => {
      const btn = li.querySelector(".favorite-btn");
      const docId = li.dataset.docId;
      if (!btn || !docId) return;
      setFavoriteUi(btn, favorited.has(docId), Number(btn.dataset.count) || 0);
    });
  } catch (e) {
    if (e && (e.code === "auth_required" || e.code === "AUTH_REQUIRED" || e.httpStatus === 401)) return;
  }
}

// ---------------------------------------------------------------------------
// Results / summary / pagination
// ---------------------------------------------------------------------------

function renderResults(env) {
  const list = document.getElementById("results");
  const empty = document.getElementById("empty-state");
  if (!list) return;
  list.innerHTML = ""; // empty literal — clears children, no untrusted data
  renderSimilarDocBanner();
  const data = env.data || [];

  if (data.length === 0) {
    if (empty) {
      // A partial result with no hit (e.g. the search engine could not be reached) says nothing about
      // whether a document matches: the warning above the results is shown alone, not "did not match".
      empty.hidden = !!env.partial;
      // Refresh the "did not match" message with the current query when a slot exists.
      const dnm = empty.querySelector("[data-did-not-match]");
      if (dnm) dnm.textContent = t("search.did_not_match", [state.q || ""]);
    }
    return;
  }
  if (empty) empty.hidden = true;

  // Pass 1-based order; the generic card derives the 0-based /go/ order from it.
  data.forEach((d, idx) => list.appendChild(buildResultCard(d, env.query_id, idx + 1)));

  // Wire favorite click handlers + bulk-sync state for authenticated users.
  list.querySelectorAll("li[data-doc-id]").forEach(li => {
    const btn = li.querySelector(".favorite-btn");
    const docId = li.dataset.docId;
    if (btn && docId) {
      btn.addEventListener("click", () => addFavorite(docId, btn, li.dataset.queryId || ""));
    }
  });
  const favEnabled = !!((api.getConfig() || {}).features || {}).user_favorite && api.isAuthenticated();
  if (favEnabled && env.query_id) syncFavorites(env.query_id);
}

/**
 * Fill #result-summary: "<N> files" + a sort control + a density toggle.
 */
function renderSummary(env) {
  const summary = document.getElementById("result-summary");
  if (!summary) return;
  summary.innerHTML = ""; // empty literal
  const count = env.record_count || 0;
  if (count === 0) return;

  // "<N> files" (over-estimate variant when the relation is not EQUAL_TO).
  const isOver = env.record_count_relation && env.record_count_relation !== "EQUAL_TO";
  const countSpan = el("span", { className: "count", text: count.toLocaleString() });
  summary.appendChild(countSpan);
  summary.appendChild(document.createTextNode(" "));
  summary.appendChild(document.createTextNode(
    (isOver ? "≈ " : "") + t("result.files")
  ));

  // exec time (seconds), when supplied. The v2 API sends exec_time as a decimal string ("0.06");
  // a number is accepted too. Anything that does not parse falls back to query_time (milliseconds).
  const execTime = typeof env.exec_time === "string" && env.exec_time.trim() !== ""
    ? Number(env.exec_time)
    : env.exec_time;
  const execSec = Number.isFinite(execTime) ? execTime
    : (typeof env.query_time === "number" ? env.query_time / 1000 : null);
  if (execSec !== null) {
    summary.appendChild(document.createTextNode(" "));
    summary.appendChild(el("span", {
      className: "exec-time",
      text: t("labels.search_result_time", [execSec.toFixed(2)])
    }));
  }

  // Controls cluster (sort + density), right-aligned via CSS.
  const controls = el("div", { className: "summary-controls" });

  // Sort control.
  const sortWrap = el("label", { className: "sort-control" });
  sortWrap.appendChild(el("span", { className: "control-label", text: t("search.sort") }));
  const sortSel = el("select", { className: "sort-select", attrs: { "aria-label": t("search.sort") } });
  for (const opt of SORT_OPTIONS) {
    const o = document.createElement("option");
    o.value = opt.value;
    o.textContent = t(opt.key);
    if (opt.value === state.sort) o.selected = true;
    sortSel.appendChild(o);
  }
  sortSel.addEventListener("change", () => {
    const params = new URLSearchParams(location.search);
    if (sortSel.value) params.set("sort", sortSel.value); else params.delete("sort");
    params.delete("start"); // new sort → back to first page
    params.delete("offset");
    navigate("search?" + params.toString());
  });
  sortWrap.appendChild(sortSel);
  controls.appendChild(sortWrap);

  // Density toggle (comfortable | compact), persisted to localStorage.
  const density = getDensity();
  const densityBtn = el("button", {
    className: "density-toggle",
    attrs: {
      type: "button",
      "aria-label": t("search.density"),
      "aria-pressed": String(density === "compact")
    },
    text: density === "compact" ? t("search.density_compact") : t("search.density_comfortable")
  });
  densityBtn.addEventListener("click", () => {
    const next = getDensity() === "compact" ? "comfortable" : "compact";
    applyDensity(next);
    densityBtn.setAttribute("aria-pressed", String(next === "compact"));
    densityBtn.textContent = next === "compact" ? t("search.density_compact") : t("search.density_comfortable");
  });
  controls.appendChild(densityBtn);

  summary.appendChild(controls);
}

function getDensity() {
  try {
    return localStorage.getItem(DENSITY_KEY) === "compact" ? "compact" : "comfortable";
  } catch {
    return "comfortable";
  }
}

function applyDensity(density) {
  const d = density === "compact" ? "compact" : "comfortable";
  document.documentElement.dataset.density = d;
  try { localStorage.setItem(DENSITY_KEY, d); } catch { /* ignore */ }
}

function renderPagination(env) {
  const ul = document.getElementById("pagination");
  if (!ul) return;
  ul.innerHTML = ""; // empty literal
  if (!env.prev_page && !env.next_page) return;

  // A num above the server's cap is replaced by the size actually served, so the URL
  // and the offsets in it agree.
  const pageParams = (start) => {
    const params = new URLSearchParams(location.search);
    params.set("start", String(Math.max(0, start)));
    if (start > 0 && state.offset > 0) params.set("offset", String(state.offset)); else params.delete("offset");
    if (params.has("num")) params.set("num", String(state.num));
    return params;
  };
  const goToPage = (start) => {
    navigate("search?" + pageParams(start).toString());
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const makeItem = (cls) => el("li", { className: "page-item" + (cls ? " " + cls : "") });
  // Each link is the URL of its page, so it can be opened in a new tab and read as a link; a
  // plain click still pages in place. A disabled end (no previous / next page) has no href.
  const makeLink = (start, attrs, text) => el("a", {
    className: "page-link",
    attrs: start == null ? { ...attrs, "aria-disabled": "true" } : { ...attrs, href: "search?" + pageParams(start).toString() },
    text,
  });
  const onPlainClick = (go) => ev => {
    if (ev.button !== 0 || ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey) return;
    ev.preventDefault();
    go();
  };

  // Prev
  {
    const li = makeItem(env.prev_page ? "" : "disabled");
    const a = makeLink(env.prev_page ? state.start - state.num : null, { "aria-label": t("pagination.prev") }, "‹");
    a.addEventListener("click", onPlainClick(() => { if (env.prev_page) goToPage(state.start - state.num); }));
    li.appendChild(a);
    ul.appendChild(li);
  }

  // Page numbers
  (env.page_numbers || []).forEach(n => {
    const pageNum = Number(n);
    const li = makeItem(pageNum === env.page_number ? "active" : "");
    const a = makeLink((pageNum - 1) * state.num, { "aria-label": t("pagination.page", [pageNum]) }, String(pageNum));
    if (pageNum === env.page_number) a.setAttribute("aria-current", "page");
    a.addEventListener("click", onPlainClick(() => goToPage((pageNum - 1) * state.num)));
    li.appendChild(a);
    ul.appendChild(li);
  });

  // Next
  {
    const li = makeItem(env.next_page ? "" : "disabled");
    const a = makeLink(env.next_page ? state.start + state.num : null, { "aria-label": t("pagination.next") }, "›");
    a.addEventListener("click", onPlainClick(() => { if (env.next_page) goToPage(state.start + state.num); }));
    li.appendChild(a);
    ul.appendChild(li);
  }
}

// ---------------------------------------------------------------------------
// Faceted filtering rail + active qualifier chips
// ---------------------------------------------------------------------------

/**
 * Populate #facet-rail from env.facet_field.
 * Builds collapsible <details>/<summary> groups for: Repository, Language,
 * Organization, Path/Filename. Each item is a checkbox label with count.
 * The first group and every group with a checked item render open.
 * Checked state is derived from the current query qualifiers.
 * XSS-safe: all facet values written via textContent only.
 */
function renderFacets(env) {
  const rail = document.getElementById("facet-rail");
  if (!rail) return;

  // Mapping from display label to fess field name
  const GROUPS = [
    { label: t("facet.repository"),   field: "repository" },
    { label: t("facet.language"),     field: "filetype" },
    { label: t("facet.organization"), field: "organization" },
    { label: t("facet.path"),         field: "filename" },
  ];

  // Clear everything except a .rail-title heading if present
  const keepTitle = rail.querySelector(".rail-title");
  while (rail.firstChild) rail.removeChild(rail.firstChild);
  if (keepTitle) rail.appendChild(keepTitle);

  const facetFields = (env && env.facet_field) || [];
  if (facetFields.length === 0) {
    // Show empty placeholder
    const empty = document.createElement("p");
    empty.className = "rail-empty";
    empty.textContent = t("facets.empty");
    rail.appendChild(empty);
    return;
  }

  // Index facet_field array by name for quick lookup
  const byName = {};
  for (const ff of facetFields) {
    if (ff && ff.name) byName[ff.name] = ff.result || [];
  }

  // Get current raw query for checked state detection
  const queryInput = document.getElementById("query-input");
  const currentRawQuery = queryInput ? queryInput.value : "";
  const parsed = parseQuery(currentRawQuery);
  const activeQualifiers = parsed.qualifiers || [];

  let anyRendered = false;
  let firstGroup = true;

  for (const group of GROUPS) {
    const results = byName[group.field];
    if (!results || results.length === 0) continue;

    const details = document.createElement("details");
    if (firstGroup) {
      details.open = true;
      firstGroup = false;
    }
    details.className = "facet-group";

    const summary = document.createElement("summary");
    summary.className = "facet-group-label";
    summary.textContent = group.label;
    details.appendChild(summary);

    const ul = document.createElement("ul");
    ul.className = "facet-list";

    for (const item of results) {
      const value = String(item.value || "");
      const count = Number(item.count) || 0;
      if (!value) continue;

      const isChecked = activeQualifiers.some(
        q => (QUALIFIER_MAP[q.key] || q.key) === group.field && String(q.value).toLowerCase() === value.toLowerCase()
      );

      const li = document.createElement("li");
      li.className = "facet-item";

      const label = document.createElement("label");
      label.className = "facet-label";

      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.className = "facet-check";
      checkbox.checked = isChecked;
      if (isChecked) details.open = true;

      checkbox.addEventListener("change", () => {
        const qi = document.getElementById("query-input");
        const raw = qi ? qi.value : "";
        const newQuery = checkbox.checked
          ? addQualifier(raw, group.field, value)
          : removeQualifier(raw, group.field, value);
        if (qi) qi.value = newQuery;
        const params = new URLSearchParams(location.search);
        // The box may still hold shorthand ("repo:", "path:src/main"): send what a submit sends.
        params.set("q", toFessQuery(parseQuery(newQuery)));
        params.delete("start");
        params.delete("offset");
        navigate("search?" + params.toString());
      });

      const valueSpan = document.createElement("span");
      valueSpan.className = "facet-value";
      valueSpan.textContent = value; // XSS-safe: textContent only

      const countSpan = document.createElement("span");
      countSpan.className = "facet-count";
      countSpan.textContent = "(" + count + ")"; // XSS-safe: count is a number

      label.appendChild(checkbox);
      label.appendChild(valueSpan);
      label.appendChild(countSpan);
      li.appendChild(label);
      ul.appendChild(li);
    }

    details.appendChild(ul);
    rail.appendChild(details);
    anyRendered = true;
  }

  if (!anyRendered) {
    const empty = document.createElement("p");
    empty.className = "rail-empty";
    empty.textContent = t("facets.empty");
    rail.appendChild(empty);
  }
}

/**
 * Display labels for fess field names, keyed by field.
 * Resolved per call rather than held in a module-level constant: this module is
 * imported before app.js awaits i18n.init(), so t() would return raw keys here.
 */
function facetFieldLabels() {
  return {
    repository:   t("facet.repository"),
    filetype:     t("facet.language"),
    organization: t("facet.organization"),
    filename:     t("facet.path"),
  };
}

/**
 * Render removable qualifier chips in #active-chips (inserted before #results).
 * Chips are rebuilt on every search; container is hidden when empty.
 * XSS-safe: qualifier values written via textContent only.
 */
function renderActiveChips() {
  const results = document.getElementById("results");
  if (!results) return;

  // Create or reuse #active-chips container (inserted directly before #results)
  let chips = document.getElementById("active-chips");
  if (!chips) {
    chips = document.createElement("div");
    chips.id = "active-chips";
    chips.className = "active-chips";
    results.parentNode.insertBefore(chips, results);
  }

  // Clear current chips
  while (chips.firstChild) chips.removeChild(chips.firstChild);

  const queryInput = document.getElementById("query-input");
  const currentRawQuery = queryInput ? queryInput.value : "";
  const parsed = parseQuery(currentRawQuery);
  const qualifiers = (parsed.qualifiers || []).filter(q => !q.negate && !q.excluded);

  if (qualifiers.length === 0) {
    chips.hidden = true;
    return;
  }
  chips.hidden = false;

  const fieldLabels = facetFieldLabels();

  for (const q of qualifiers) {
    const fieldLabel = fieldLabels[QUALIFIER_MAP[q.key] || q.key] || q.key;

    const chip = document.createElement("span");
    chip.className = "active-chip";

    // Label text: "Repository: fess"
    const labelText = document.createTextNode(fieldLabel + ": " + q.value + " ");
    chip.appendChild(labelText);

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "chip-remove";
    removeBtn.textContent = "×"; // XSS-safe: textContent
    removeBtn.setAttribute("aria-label", t("chip.remove_filter", { field: fieldLabel }));

    removeBtn.addEventListener("click", () => {
      const qi = document.getElementById("query-input");
      const raw = qi ? qi.value : "";
      const newQuery = removeQualifier(raw, q.key, q.value);
      if (qi) qi.value = newQuery;
      const params = new URLSearchParams(location.search);
      params.set("q", toFessQuery(parseQuery(newQuery)));
      params.delete("start");
      params.delete("offset");
      navigate("search?" + params.toString());
    });

    chip.appendChild(removeBtn);
    chips.appendChild(chip);
  }
}

// ---------------------------------------------------------------------------
// runSearch — URL is the source of truth
// ---------------------------------------------------------------------------

function showSearchLoading(show) {
  const list = document.getElementById("results");
  if (list) list.setAttribute("aria-busy", show ? "true" : "false");
}

/**
 * Take the previous search's output off the page, leaving what a fresh load of the same URL shows
 * when the search failed: no result cards, summary, pager, facet entries or qualifier chips. The
 * error banner is the caller's.
 */
function clearResultsView() {
  for (const id of ["results", "result-summary", "pagination", "active-chips"]) {
    const node = document.getElementById(id);
    if (node) node.innerHTML = ""; // empty literal
  }
  const empty = document.getElementById("empty-state");
  if (empty) empty.hidden = true;
  const warning = document.getElementById("results-warning");
  if (warning) warning.hidden = true;
  const banner = document.getElementById("similar-doc-banner");
  if (banner) banner.hidden = true;
  renderFacets(null);
}

/**
 * Empties the results column and the facet rail for a search that is starting, before its first
 * await: the previous search's results, counts, pages and filters are never shown under the new
 * query while the answer is awaited.
 */
function resetResultsView() {
  clearResultsView();
  // The rail's "run a search" placeholder and an empty chip strip are not for a search under way.
  document.querySelector("#facet-rail .rail-empty")?.remove();
  const chips = document.getElementById("active-chips");
  if (chips) chips.hidden = true;
  const errBox = document.getElementById("search-error");
  if (errBox) errBox.hidden = true;
  // The count line says that the search is running; renderSummary() replaces it.
  const summary = document.getElementById("result-summary");
  if (summary) summary.textContent = t("labels.search_loading");
}

/** The results view is being left: what the search under way answers belongs to no page. */
export function cancelSearch() {
  searchGeneration++;
  if (currentSearchAbort) currentSearchAbort.abort();
  showSearchLoading(false);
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
 * Keep offset= in the address bar exactly when state.start > 0 && state.offset > 0, so reload,
 * back/forward and a shared link land on the same page. The URL drives the search, so this
 * corrects the current entry in place (no navigation, no second search).
 */
function syncOffsetParam() {
  const params = new URLSearchParams(location.search);
  const want = state.start > 0 && state.offset > 0 ? String(state.offset) : null;
  if (params.get("offset") === want) return;
  if (want === null) params.delete("offset"); else params.set("offset", want);
  const qs = params.toString();
  history.replaceState(historyState(null), "", location.pathname + (qs ? "?" + qs : ""));
}

/**
 * Rendering a search replaces the pager, the facet entries and the results. A keyboard user who
 * pressed one of them (Enter on Next or on a facet entry) is left with the focus on <body>: the next
 * Tab starts at the top of the page and a screen reader says nothing. The focus goes to the summary
 * line, which tells what the new page holds, or to the view when there is no summary (no hits).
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
  const summary = document.getElementById("result-summary");
  const target = summary && summary.textContent ? summary : document.getElementById("results-view");
  if (!target) return;
  if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
  target.focus({ preventScroll: true });
}

/**
 * Issue GET /api/v2/search from the current `state`, cancelling any in-flight
 * request first. Requests the facets Task 5 will render
 * (repository, filetype, organization, filename).
 */
async function runSearch() {
  const focusBefore = document.activeElement;
  if (currentSearchAbort) currentSearchAbort.abort();
  currentSearchAbort = new AbortController();
  const signal = currentSearchAbort.signal;
  const gen = ++searchGeneration;
  state.requestedTime = Date.now();

  // t() fills {0} from a replacer function, so a `$&` or `$$` in the query stays literal.
  document.title = state.q ? t("page.search_title", [state.q]) : t("page.title");

  const errBox = document.getElementById("search-error");
  // Synchronous, before the first await: the previous search's results are never painted for the new one.
  resetResultsView();
  showSearchLoading(true);

  try {
    const params = { q: state.q, start: state.start, num: state.num };
    // The deep pages of a fused query are exact only with the offset the previous response returned.
    if (state.start > 0 && state.offset > 0) params.offset = state.offset;
    if (state.sort) params.sort = state.sort;
    if (state.collapseGroup) params.collapse_group = state.collapseGroup;
    // Facets for Task 5 — api.js serialises arrays as repeated keys.
    params["facet.field"] = ["repository", "filetype", "organization", "filename"];

    const env = await api.get("/search", params, { signal });
    // A response that outlived its search (superseded, or the results view was left) changes nothing.
    if (!isCurrentSearch(gen)) return;
    // The offset belongs to the query: the latest response is authoritative, and the address
    // bar and the page links below follow it.
    state.offset = nonNegativeInt(env.offset);
    syncOffsetParam();
    // The server caps num at page_size_max and says what it served in page_size. The page links
    // step by that size, not by the one asked for: with num=500 capped to 100, page 2 starts at 100.
    const served = Number(env.page_size);
    if (served > 0 && served < state.num) state.num = served;
    if (env.requested_time) state.requestedTime = env.requested_time;

    // JSP parity (FessSearchAction.hookBefore): say so when the user's group and role
    // permissions are still loading or failed to load, since the results may be incomplete.
    // A partial result says so too: a timeout and a failed shard are different causes, and a
    // partial result that names neither is not called a timeout.
    const warningEl = document.getElementById("results-warning");
    if (warningEl) {
      const warnings = [];
      if (env.permission_state === "PENDING") warnings.push(t("errors.user_permissions_loading"));
      else if (env.permission_state === "FAILED") warnings.push(t("errors.user_permissions_unavailable"));
      if (env.partial) {
        if (env.timed_out) warnings.push(t("labels.process_time_is_exceeded"));
        if (env.shard_failed || !env.timed_out) warnings.push(t("labels.search_partially_failed"));
      }
      warningEl.textContent = warnings.join(" ");
      warningEl.hidden = warnings.length === 0;
    }

    renderResults(env);
    renderSummary(env);
    renderPagination(env);
    renderFacets(env);
    renderActiveChips();
    restoreLostFocus(focusBefore);

    if (errBox) errBox.hidden = true;
    // Expose the envelope so Task 5 (facets) can render from the same response.
    document.dispatchEvent(new CustomEvent("fess:search:after", { detail: env }));
  } catch (e) {
    if (!isCurrentSearch(gen)) return; // superseded or left: the newer search (or the other view) owns the UI
    if (e && e.name === "AbortError") return;
    const msg = (e && e.name === "NetworkError") ? t("error.network")
      : (e && (e.code === "invalid_request" || e.code === "INVALID_REQUEST" || e.httpStatus === 400)) ? (e.message || t("error.invalid_request"))
        : (e && (e.code === "auth_required" || e.code === "AUTH_REQUIRED")) ? t("error.auth_required")
          : t("error.server");
    if (errBox) { errBox.textContent = msg; errBox.hidden = false; }
    // The failed search has no output of its own: the count line goes, the rail says so.
    clearResultsView();
    restoreLostFocus(focusBefore);
    // The session is gone: app.js asks for login again when the site requires it.
    if (e && (e.code === "auth_required" || e.code === "AUTH_REQUIRED")) {
      document.dispatchEvent(new CustomEvent("fess:auth:required"));
    }
  } finally {
    // Only the latest search clears the busy state; a newer search keeps its own.
    if (isCurrentSearch(gen)) showSearchLoading(false);
  }
}

// ---------------------------------------------------------------------------
// URL ↔ state + submit wiring
// ---------------------------------------------------------------------------

/** Keep the header (#query-input) and home (#contentQuery) inputs in sync. */
function syncSearchInputs(q) {
  const header = document.getElementById("query-input");
  const home = document.getElementById("contentQuery");
  if (header && document.activeElement !== header) header.value = q;
  if (home && document.activeElement !== home) home.value = q;
}

/**
 * Read URL params into state and run a fresh search. Called by app.js on every
 * route dispatch (including popstate / back-forward) so results follow the URL.
 */
export function runFromUrl() {
  const params = new URLSearchParams(location.search);
  state.q = params.get("q") || "";
  state.start = Number(params.get("start")) || 0;
  state.offset = nonNegativeInt(params.get("offset"));
  const numVal = Number(params.get("num"));
  if (numVal > 0) state.num = numVal;
  state.sort = params.get("sort") || "";
  state.collapseGroup = params.get("collapse_group") || "";
  syncSearchInputs(state.q);

  // A blank query with no conditions is not a search — return to home (parity
  // with the server redirectToRoot). replace:true so the empty /search entry
  // does not linger in history.
  if (!state.q) {
    navigate("./", { replace: true });
    return;
  }
  // JSP parity (FessSearchAction.buildFormParams): the default sort applies when the URL
  // names none. Labels and the page size stay as they are: this theme filters with query
  // qualifiers and pages 20 results at a time.
  const cfg = api.getConfig();
  if (!state.sort && cfg && cfg.default_sort) state.sort = cfg.default_sort;
  runSearch();
}

/**
 * Translate the query box and navigate to /search. The submit path is:
 *   toFessQuery(parseQuery(rawInput)) → set q in the URL → runSearch().
 * Exported so the home-view form (app.js) uses the same translation path as
 * the header search box, ensuring `repo:foo bar` → Fess qualifier syntax on both.
 * @param {string} rawInput - raw text from the search box
 * @param {URLSearchParams} [base] - existing params to carry forward (num/sort/lang)
 */
export function submitQuery(rawInput, base) {
  navigate("search" + buildSearchQuery(rawInput, base));
}

/** The query string (with its leading "?") that submitQuery navigates to. */
function buildSearchQuery(rawInput, base) {
  const fessQuery = toFessQuery(parseQuery(rawInput || ""));
  const params = base ? new URLSearchParams(base) : new URLSearchParams(location.search);
  if (fessQuery) params.set("q", fessQuery); else params.delete("q");
  params.delete("start"); // new query → first page
  params.delete("offset");
  params.delete("collapse_group"); // a new search leaves the listed collapse group
  return "?" + params.toString();
}

/**
 * Attach the search form submit handlers. Idempotent.
 */
export function attach() {
  if (attached) return;
  attached = true;

  // Apply persisted density preference once.
  applyDensity(getDensity());

  // Header search box (#search-bar / #query-input).
  const bar = document.getElementById("search-bar");
  const input = document.getElementById("query-input");

  // app.js keeps the header box mounted on the results (:512), help (:550) and
  // error (:586) views, and hides it on home, advance, chat, profile, cache and
  // the 404 fallback. Wire the suggest dropdown attachHomeView() gives
  // #contentQuery so typing there suggests too, not only on "/".
  const headerDropdown = document.getElementById("header-suggest-dropdown");
  const suggest = input && headerDropdown
    ? attachSuggest(input, headerDropdown, {
        // submitOnSelect: true — matches the home box and default-JSP suggestor.js.
        submitOnSelect: true,
        lang: () => {
          // Home and results share the single #searchOptions drawer (JSP parity),
          // so the suggest lang filter reads the drawer's #langSearchOption select.
          const sel = document.getElementById("langSearchOption");
          return sel ? Array.from(sel.selectedOptions).map(o => o.value).filter(v => v !== "") : [];
        }
      })
    : null;

  if (bar && input) {
    bar.addEventListener("submit", ev => {
      ev.preventDefault();
      if (suggest) suggest.cancel();
      // A double submit of the same search within 3 s runs once.
      const query = buildSearchQuery(input.value);
      if (isRepeatedSubmit(query)) return;
      navigate("search" + query);
    });
  }

  // Unlike the home and advance boxes, whose whole pane is hidden on navigation,
  // this dropdown floats over the results list inside chrome that stays visible.
  // Nothing else would close it, so drop it (and anything still in flight) on
  // every route change.
  if (suggest) document.addEventListener("fess:route:change", () => suggest.cancel());
}

/**
 * Re-run the current search without re-attaching listeners (e.g. after login).
 */
export function refresh() {
  if (state.q) runSearch();
}

// ---------------------------------------------------------------------------
// Exports consumed by app.js (home view + reset). Kept minimal but compatible.
// ---------------------------------------------------------------------------

/**
 * Silent reset of search state + both query inputs. Called from the home route.
 */
export function clearSearchState() {
  state.q = "";
  state.start = 0;
  state.offset = 0;
  state.sort = "";
  state.collapseGroup = "";
  state.requestedTime = 0;
  renderSimilarDocBanner();
  syncSearchInputs("");
  const list = document.getElementById("results");
  if (list) list.innerHTML = "";
  const summary = document.getElementById("result-summary");
  if (summary) summary.innerHTML = "";
  const pagination = document.getElementById("pagination");
  if (pagination) pagination.innerHTML = "";
  renderActiveChips();
}

/**
 * Take what the previous user searched for off the page and out of this module; app.js calls it when
 * the signed-in user changes. The results view stays in the page while another view is shown, so
 * hiding it is not enough. The next search draws it again from the address.
 */
export function dropUserData() {
  cancelSearch(); // an answer still on its way must not bring any of it back
  clearSearchState();
  // The hits, the count line, the chips and the repository rail of that user's search.
  clearResultsView();
  // The labels offered to that user.
  document.getElementById("labelSearchOption")?.replaceChildren();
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
 * Render popular-word links into a target element (used by app.js home view).
 * data-spa anchors so the router navigates to /search?q=word.
 */
export function renderPopularWords(words, targetEl) {
  if (!targetEl) return;
  while (targetEl.firstChild) targetEl.removeChild(targetEl.firstChild);
  if (!words || words.length === 0) {
    targetEl.hidden = true;
    return;
  }
  targetEl.hidden = false;
  const label = el("span", { className: "popular-label", text: t("search.popular_searches") + ": " });
  targetEl.appendChild(label);
  words.forEach(w => {
    const a = el("a", {
      className: "popular-word",
      text: w,
      attrs: { href: "search?q=" + encodeURIComponent(w), "data-spa": "" }
    });
    targetEl.appendChild(a);
  });
}

/**
 * The free-text part of a raw query-box value. codesearch is the only theme that
 * keeps facets inside the query string itself — the facet checkboxes write
 * `repository:fess` back into the box via addQualifier() — and /suggest-words
 * treats that syntax as part of the term, so it must not be sent.
 *
 * Nothing is sent for a query with operators or groups: the chosen suggestion replaces all the
 * terms, which would take the operators with them.
 */
function suggestTerms(raw) {
  if (hasOperators(raw)) return "";
  // The quotes of a phrase are query syntax, not part of the words being completed.
  return parseQuery(raw || "").terms.join(" ").replace(/"/g, "").trim();
}

/**
 * Rebuild a raw query-box value with its free-text terms replaced by `text`,
 * keeping the qualifiers. Only the terms were sent to /suggest-words, so only
 * the terms are what the chosen suggestion replaces — the qualifiers stay
 * visible in the box and the active facets survive the submit that follows.
 * Qualifiers are re-emitted in the form addQualifier() writes them.
 */
function withTerms(raw, text) {
  const qualifiers = parseQuery(raw || "").qualifiers.map(qualifierText);
  return [text, ...qualifiers].filter(Boolean).join(" ");
}

/**
 * Attach a lightweight suggest dropdown to a text input (the home box in
 * app.js, the header box in attach(), the all-words box in advance.js).
 * Calls GET /api/v2/suggest-words; renders with createElement/textContent only.
 *
 * Implements the combobox keyboard contract the sibling themes carry:
 * ArrowUp/ArrowDown with wrap-around, Enter to commit, Tab to accept, Escape to
 * dismiss, plus aria-selected per option and aria-activedescendant on the input.
 *
 * @param {HTMLInputElement|null} input
 * @param {HTMLElement|null} dropdown - the role="listbox" <ul> to render into
 * @param {object} [opts]
 * @param {boolean} [opts.submitOnSelect] - submit the owning form on selection
 * @param {string[]|function} [opts.lang] - lang filter, or a function returning one
 * @returns {{cancel: () => void}|null} handle to drop everything in flight,
 *   or null when either element is missing
 */
export function attachSuggest(input, dropdown, opts = {}) {
  if (!input || !dropdown) return null;
  let timer = null;
  let pending = null; // AbortController of the in-flight /suggest-words request
  let index = -1; // highlighted option, -1 = none

  const options = () => dropdown.querySelectorAll('[role="option"]');
  const highlight = () => {
    const items = options();
    items.forEach((it, i) => {
      const active = i === index;
      it.classList.toggle("active", active);
      it.setAttribute("aria-selected", active ? "true" : "false");
    });
    if (index >= 0 && items[index]) input.setAttribute("aria-activedescendant", items[index].id);
    else input.removeAttribute("aria-activedescendant");
  };
  const clear = () => {
    while (dropdown.firstChild) dropdown.removeChild(dropdown.firstChild);
    dropdown.classList.add("visually-hidden");
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
    index = -1;
  };
  /**
   * Collapse the dropdown and drop everything that could re-open it: the pending
   * debounce timer and the in-flight request. Needed because the timer and the
   * request outlive the keystroke that started them — after Enter + navigate,
   * a bare clear() is undone ~250ms later when the fetch resolves and renders.
   */
  const cancel = () => {
    if (timer) { clearTimeout(timer); timer = null; }
    if (pending) { pending.abort(); pending = null; }
    clear();
  };
  const choose = (text) => {
    input.value = withTerms(input.value, text);
    cancel();
    if (opts.submitOnSelect) {
      const form = input.form || input.closest("form");
      if (form) form.dispatchEvent(new Event("submit", { cancelable: true }));
      return;
    }
    input.focus();
  };
  const render = async (raw) => {
    const q = suggestTerms(raw);
    if (!q) { clear(); return; }
    const ctrl = new AbortController();
    pending = ctrl;
    try {
      const params = { q, num: 10, fn: ["_default", "content", "title"] };
      // Read opts.lang once: call sites pass it as a getter, which a
      // `typeof x === "function" ? x() : x` expression would evaluate twice.
      const langOpt = opts.lang;
      const lang = typeof langOpt === "function" ? langOpt() : langOpt;
      if (Array.isArray(lang) && lang.length > 0) params.lang = lang;
      const env = await api.get("/suggest-words", params, { signal: ctrl.signal });
      // The mock/fetch may resolve after cancel(); do not resurrect the dropdown.
      if (ctrl.signal.aborted) return;
      const items = env.suggest_words || [];
      while (dropdown.firstChild) dropdown.removeChild(dropdown.firstChild);
      index = -1;
      input.removeAttribute("aria-activedescendant");
      if (items.length === 0) { clear(); return; }
      items.forEach((it, i) => {
        const li = el("li", {
          className: "suggest-item",
          text: it.text || "",
          attrs: { role: "option", id: input.id + "-suggest-" + i, "aria-selected": "false" }
        });
        li.addEventListener("mousedown", ev => { ev.preventDefault(); choose(it.text || ""); });
        dropdown.appendChild(li);
      });
      dropdown.classList.remove("visually-hidden");
      input.setAttribute("aria-expanded", "true");
    } catch { /* best-effort */ } finally {
      if (pending === ctrl) pending = null;
    }
  };
  input.addEventListener("input", () => {
    if (timer) clearTimeout(timer);
    if (pending) { pending.abort(); pending = null; }
    // The list on screen is for the text before this keystroke: Enter must not take from it.
    index = -1;
    highlight();
    const v = input.value;
    timer = setTimeout(() => render(v), 150);
  });
  input.addEventListener("keydown", ev => {
    // An IME conversion owns the arrows, Enter, Tab and Escape until it is confirmed. (Safari
    // reports the confirming Enter with isComposing already false, but still keyCode 229.)
    if (ev.isComposing || ev.keyCode === 229) return;
    // Shift+Tab, Shift+arrows and other modified keys keep the browser's meaning.
    if (ev.ctrlKey || ev.metaKey || ev.shiftKey) return;
    const items = options();
    // Only steer keys while the list is actually on screen. Both hiding regimes
    // count: the home/header dropdowns toggle .visually-hidden, while advance.js
    // builds its list with a permanent .d-none (display:none!important), so
    // rendered options there must stay unreachable rather than become an
    // invisible target for ArrowDown/Enter.
    const listShown = items.length > 0
      && !dropdown.classList.contains("visually-hidden")
      && !dropdown.classList.contains("d-none");
    if (ev.key === "Escape") {
      // A fetch that typing scheduled, or one already on the wire, would open the
      // list after Escape, also when no list is shown yet.
      cancel();
      // type=search clears the box on Escape unless the key is prevented. Closing
      // the list is what this Escape does; with no list shown the browser's own
      // Escape goes on.
      if (listShown) ev.preventDefault();
      return;
    }
    if (!listShown) return;
    if (ev.key === "ArrowDown") {
      ev.preventDefault();
      index = index >= items.length - 1 ? 0 : index + 1;
    } else if (ev.key === "ArrowUp") {
      ev.preventDefault();
      index = index <= 0 ? items.length - 1 : index - 1;
    } else if ((ev.key === "Enter" || ev.key === "Tab") && index >= 0) {
      // Enter commits the highlighted option; Tab accepts it Google-style
      // instead of moving focus out of the box.
      ev.preventDefault();
      choose(items[index].textContent || "");
      return;
    } else {
      return;
    }
    highlight();
  });
  // Leaving the box also drops the pending timer: otherwise the last keystroke's
  // request still fires and opens the dropdown over a box nobody is typing in.
  input.addEventListener("blur", () => setTimeout(cancel, 120));
  return { cancel };
}

/**
 * Return { fields, extra_queries } derived from the active facet qualifiers and
 * the current query state. Used by chat.js attachAskPanel() to ground the AI
 * answer in the results-page context.
 *
 * fields: array of label values from the #labelSearchOption select (for Fess
 *   label filters active in the search options drawer).
 * extra_queries: array of Fess-style qualifier strings derived from the active
 *   qualifiers in the parsed query (e.g. "repository:fess", "filetype:java").
 *   Each is applied as a filter, so one side of an OR or a clause of a group is not sent.
 */
export function getSearchContext() {
  // Derive extra_queries from active qualifiers in the current query.
  const queryInput = document.getElementById("query-input");
  const rawQ = queryInput ? queryInput.value : "";
  const parsed = parseQuery(rawQ);
  const activeQualifiers = (parsed.qualifiers || []).filter(q => !q.negate && !q.optional);
  const extra_queries = activeQualifiers.map(qualifierToFess);

  // Derive fields (label values) from the #labelSearchOption select.
  const labelSel = document.getElementById("labelSearchOption");
  const fields = labelSel
    ? Array.from(labelSel.selectedOptions).map(o => o.value).filter(v => v !== "")
    : [];

  return { fields, extra_queries };
}

// Exported for Task 5 (facets) to extend rendering and re-run from the same state.
export { runSearch, buildResultCard, renderResults, renderSummary, renderPagination, el, state as _state };
