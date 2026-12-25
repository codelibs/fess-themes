// SPDX-License-Identifier: Apache-2.0
// Chat module for the Fess codesearch SPA.
// Provides attachAskPanel() for the results-page ask sidebar panel and
// attachStandalone() for the full-width /chat route.

import * as api from "./api.js";
import { isCsrfRefusal, promptLogin, renewCsrfForSameUser } from "./auth.js";
import { t, getLocale } from "./i18n.js";
import { sanitizeHtml } from "./format.js";
import { parseMarkdown } from "./markdown.js";

// ---------------------------------------------------------------------------
// Shared state
// ---------------------------------------------------------------------------

/** AbortController for the active stream; null when idle. */
let currentStream = null;

/** Gives back the input, the status and the pending bubble held by currentStream. */
let releaseStream = null;

/** Guard: prevent duplicate fess:route:change listener registration. */
let routeListenerAttached = false;

/** Current session id — shared by inline and standalone UIs. */
let sessionId = null;

/** Whether the standalone view has been mounted at least once. */
let standaloneMounted = false;

/**
 * Stop the running stream when its view is left. An aborted stream reports nothing, so the view
 * is given back here.
 */
function interruptStream() {
  if (!currentStream) return;
  try { currentStream.abort(); } catch { /* ignore */ }
  currentStream = null;
  releaseStream();
}

// ---------------------------------------------------------------------------
// Utility helpers
// ---------------------------------------------------------------------------

/**
 * Validate a URL string for safe use in an <a href>. Returns "#" for any
 * URL whose scheme is not http(s) or mailto, or for malformed input. Used
 * because source URLs in SSE events originate from the crawl index and
 * may contain attacker-controlled values from crawled documents.
 *
 * @param {string} u
 * @returns {string}
 */
function safeHref(u) {
  if (!u) return "#";
  try {
    const parsed = new URL(String(u), window.location.origin);
    const p = parsed.protocol;
    if (p === "http:" || p === "https:" || p === "mailto:") return parsed.href;
  } catch {
    /* fall through */
  }
  return "#";
}

/**
 * The message key for the hit count of the chat's search phase. t() has no plural syntax, so the
 * singular is its own message, labels.chat_hit_count_one, taken when the "one" plural category of
 * the UI locale covers the count (1 in English; also 21, 31, ... in Russian). The locales that do
 * not distinguish the number never select it.
 *
 * @param {number} n
 * @returns {string}
 */
function hitCountKey(n) {
  let category = "other";
  try {
    category = new Intl.PluralRules(getLocale()).select(Number(n));
  } catch { /* no Intl.PluralRules for the locale: the plain message */ }
  return category === "one" ? "labels.chat_hit_count_one" : "labels.chat_hit_count";
}

/**
 * Create a DOM element with optional class, text content, and attributes.
 *
 * @param {string} tag
 * @param {{ className?: string, text?: string, attrs?: Record<string, string> }} [opts]
 * @returns {HTMLElement}
 */
function el(tag, opts) {
  const node = document.createElement(tag);
  if (!opts) return node;
  if (opts.className) node.className = opts.className;
  if (opts.text != null) node.textContent = opts.text;
  if (opts.attrs) {
    for (const [k, v] of Object.entries(opts.attrs)) {
      node.setAttribute(k, String(v));
    }
  }
  return node;
}

// ---------------------------------------------------------------------------
// SSE error-code allowlist (shared by both UIs)
// ---------------------------------------------------------------------------

const KNOWN_ERROR_CODES = [
  "rate_limit",
  "auth_error",
  "service_unavailable",
  "timeout",
  "context_length_exceeded",
  "model_not_found",
  "invalid_response",
  "connection_error"
];

// ---------------------------------------------------------------------------
// Phase strip (E.4)
// ---------------------------------------------------------------------------

const PHASE_ORDER = ["intent", "search", "evaluate", "fetch", "answer"];

/**
 * Build the 5-step phase progress strip.
 *
 * @returns {{ strip: HTMLElement, advanceTo: (phase: string, hitCount?: number) => void, reset: () => void }}
 */
function buildPhaseStrip() {
  const strip = el("div", { className: "chat-phase-strip d-flex gap-2 align-items-center mb-2 flex-wrap" });
  const badges = {};

  for (const phase of PHASE_ORDER) {
    const badge = el("span", {
      className: "badge bg-secondary chat-step",
      attrs: { "data-step": phase }
    });
    const icon = el("i", { attrs: { "aria-hidden": "true" } });
    // Map phase to icon class
    const iconMap = {
      intent: "fa fa-lightbulb-o",
      search: "fa fa-search",
      evaluate: "fa fa-check-circle-o",
      fetch: "fa fa-file-text-o",
      answer: "fa fa-pencil"
    };
    icon.className = iconMap[phase] || "fa fa-circle";
    badge.appendChild(icon);
    badge.appendChild(document.createTextNode(" " + t("labels.chat_step_" + phase)));
    strip.appendChild(badge);
    badges[phase] = badge;
  }

  function advanceTo(phase) {
    const idx = PHASE_ORDER.indexOf(phase);
    if (idx === -1) return;
    for (let i = 0; i < PHASE_ORDER.length; i++) {
      const b = badges[PHASE_ORDER[i]];
      b.classList.remove("bg-primary", "bg-success", "bg-secondary");
      if (i < idx) {
        b.classList.add("bg-success");
      } else if (i === idx) {
        b.classList.add("bg-primary");
      } else {
        b.classList.add("bg-secondary");
      }
    }
  }

  function complete(phase, hitCount) {
    const idx = PHASE_ORDER.indexOf(phase);
    if (idx === -1) return;
    const b = badges[phase];
    b.classList.remove("bg-primary", "bg-secondary");
    b.classList.add("bg-success");
    // Show hit_count on search phase complete
    if (phase === "search" && hitCount != null) {
      const countText = t(hitCountKey(hitCount), { count: hitCount });
      const old = b.querySelector(".chat-hit-count");
      if (old) old.remove();
      const countSpan = el("span", { className: "chat-hit-count ms-1 small", text: " (" + countText + ")" });
      b.appendChild(countSpan);
    }
  }

  function reset() {
    for (const b of Object.values(badges)) {
      b.classList.remove("bg-primary", "bg-success");
      b.classList.add("bg-secondary");
      const old = b.querySelector(".chat-hit-count");
      if (old) old.remove();
    }
  }

  return { strip, advanceTo, complete, reset };
}

// ---------------------------------------------------------------------------
// Filter panel (E.6)
// ---------------------------------------------------------------------------

/**
 * Build the collapsible filter panel.
 *
 * @returns {{ panel: HTMLElement, getFilters: () => { fields: string[], extraQ: string[] } }}
 */
function buildFilterPanel(opts) {
  // When embedded in the standalone card, the card-header already provides the
  // filter toggle, so the panel's own toggle/clear header row is suppressed to
  // avoid a duplicate "Filter" button (JSP parity: chat.jsp toggles from the header).
  const embedded = !!(opts && opts.embedded);
  const cfg = api.getConfig() || {};
  const labelOptions = cfg.label_options || cfg.labels || [];
  const facetViews = cfg.facet_views || [];

  const wrapper = el("div", { className: "chat-filter-panel mb-2" });

  // If there are no configurable filters, return an empty placeholder.
  if (labelOptions.length === 0 && facetViews.length === 0) {
    wrapper.hidden = true;
    return {
      panel: wrapper,
      getFilters: () => ({ fields: [], extraQ: [] }),
      // No-op so the New Chat handler can call resetFilters() unconditionally
      // even when no labels/facets are configured (parity-r3 review: blocker fix).
      resetFilters: () => {}
    };
  }

  const collapseId = "chat-filter-collapse";
  const header = el("div", { className: "d-flex gap-2 align-items-center mb-1" });

  const toggleBtn = el("button", {
    className: "btn btn-outline-secondary btn-sm",
    attrs: {
      type: "button",
      "data-bs-toggle": "collapse",
      "data-bs-target": "#" + collapseId,
      "aria-expanded": "false",
      "aria-controls": collapseId
    }
  });
  const filterIcon = el("i", { className: "fa fa-filter me-1", attrs: { "aria-hidden": "true" } });
  toggleBtn.appendChild(filterIcon);
  toggleBtn.appendChild(document.createTextNode(t("labels.chat_filter")));

  const filterBadge = el("span", { className: "badge rounded-pill bg-primary d-none ms-1", text: "0" });
  toggleBtn.appendChild(filterBadge);

  const clearBtn = el("button", {
    className: "btn btn-link btn-sm",
    text: t("labels.chat_clear"),
    attrs: { type: "button" }
  });

  header.appendChild(toggleBtn);
  header.appendChild(clearBtn);
  // Embedded (standalone) mode hides this duplicate header; the card-header toggle drives the collapse.
  if (!embedded) wrapper.appendChild(header);

  const collapse = el("div", { className: "collapse", attrs: { id: collapseId } });
  const filterBody = el("div", { className: "card card-body p-2 mb-2" });

  // Track all checkboxes.
  const checkboxes = [];
  // Track per-group badge elements for updateGroupBadge (minor filter UX parity).
  const groupBadges = [];

  function updateBadge() {
    const checked = checkboxes.filter(cb => cb.checked).length;
    filterBadge.textContent = String(checked);
    filterBadge.classList.toggle("d-none", checked === 0);
  }

  /**
   * Update a per-group count badge given its group's checkbox array.
   * Mirrors legacy updateGroupBadge (js/chat.js:942).
   *
   * @param {HTMLElement} badgeEl - the badge span for this group
   * @param {HTMLInputElement[]} groupCbs - checkboxes belonging to this group
   */
  function updateGroupBadge(badgeEl, groupCbs) {
    const count = groupCbs.filter(cb => cb.checked).length;
    badgeEl.textContent = String(count);
    badgeEl.classList.toggle("d-none", count === 0);
  }

  /**
   * D5e: Add a per-group filter search input that live-filters checkbox rows
   * by case-insensitive substring of their label text. Auto-hidden when the
   * group has <= 10 items.
   *
   * @param {HTMLElement} groupWrap - container element to append rows to
   * @param {HTMLElement[]} rowEls  - all label elements in this group
   */
  function attachGroupSearch(groupWrap, rowEls) {
    if (rowEls.length <= 10) return; // auto-hide when <= 10 items
    const searchInput = el("input", {
      className: "form-control form-control-sm mb-1 chat-filter-search",
      attrs: {
        type: "search",
        placeholder: t("labels.chat_filter_search_placeholder"),
        "aria-label": t("labels.chat_filter_search_placeholder")
      }
    });
    groupWrap.insertBefore(searchInput, groupWrap.firstChild);
    searchInput.addEventListener("input", () => {
      const q = searchInput.value.toLowerCase();
      for (const row of rowEls) {
        const text = row.textContent.toLowerCase();
        row.hidden = q.length > 0 && !text.includes(q);
      }
    });
  }

  // Label options
  if (labelOptions.length > 0) {
    const groupWrap = el("div", { className: "chat-filter-group" });
    const groupHeaderRow = el("div", { className: "d-flex align-items-center gap-1 mb-1" });
    const groupLabel = el("div", { className: "fw-semibold small flex-grow-1", text: t("labels.facet_label_title") });
    // Per-group badge (minor filter UX parity — updateGroupBadge).
    const groupBadgeEl = el("span", { className: "badge rounded-pill bg-secondary d-none chat-filter-group-badge", text: "0" });
    groupHeaderRow.appendChild(groupLabel);
    groupHeaderRow.appendChild(groupBadgeEl);
    groupWrap.appendChild(groupHeaderRow);
    const groupCbs = [];
    const rowEls = [];
    for (const opt of labelOptions) {
      const labelEl = el("label", { className: "d-flex align-items-center gap-1 small mb-1" });
      const cb = el("input", { attrs: { type: "checkbox", "data-filter-type": "label", "data-filter-value": opt.value || opt } });
      cb.addEventListener("change", () => { updateBadge(); updateGroupBadge(groupBadgeEl, groupCbs); });
      checkboxes.push(cb);
      groupCbs.push(cb);
      labelEl.appendChild(cb);
      labelEl.appendChild(document.createTextNode(opt.label_key ? t(opt.label_key) : (opt.name || opt.value || opt)));
      groupWrap.appendChild(labelEl);
      rowEls.push(labelEl);
    }
    groupBadges.push({ badgeEl: groupBadgeEl, groupCbs });
    attachGroupSearch(groupWrap, rowEls);
    filterBody.appendChild(groupWrap);
  }

  // Facet views
  for (const facetView of facetViews) {
    const groupWrap = el("div", { className: "chat-filter-group mt-2" });
    const groupHeaderRow = el("div", { className: "d-flex align-items-center gap-1 mb-1" });
    const groupLabel = el("div", { className: "fw-semibold small flex-grow-1", text: facetView.group_name ? t(facetView.group_name) : (facetView.title || "") });
    // Per-group badge (minor filter UX parity — updateGroupBadge).
    const groupBadgeEl = el("span", { className: "badge rounded-pill bg-secondary d-none chat-filter-group-badge", text: "0" });
    groupHeaderRow.appendChild(groupLabel);
    groupHeaderRow.appendChild(groupBadgeEl);
    groupWrap.appendChild(groupHeaderRow);
    const queries = facetView.queryMap || facetView.queries || [];
    const groupCbs = [];
    const rowEls = [];
    for (const [key, val] of (Array.isArray(queries) ? queries.map(q => [q.label_key ? t(q.label_key) : (q.label || q.value || q), q.value != null ? q.value : q]) : Object.entries(queries))) {
      const labelEl = el("label", { className: "d-flex align-items-center gap-1 small mb-1" });
      const cb = el("input", { attrs: { type: "checkbox", "data-filter-type": "ex_q", "data-filter-value": val } });
      cb.addEventListener("change", () => { updateBadge(); updateGroupBadge(groupBadgeEl, groupCbs); });
      checkboxes.push(cb);
      groupCbs.push(cb);
      labelEl.appendChild(cb);
      labelEl.appendChild(document.createTextNode(key));
      groupWrap.appendChild(labelEl);
      rowEls.push(labelEl);
    }
    groupBadges.push({ badgeEl: groupBadgeEl, groupCbs });
    attachGroupSearch(groupWrap, rowEls);
    filterBody.appendChild(groupWrap);
  }

  clearBtn.addEventListener("click", () => {
    checkboxes.forEach(cb => { cb.checked = false; });
    updateBadge();
    groupBadges.forEach(({ badgeEl, groupCbs }) => updateGroupBadge(badgeEl, groupCbs));
  });

  collapse.appendChild(filterBody);
  wrapper.appendChild(collapse);

  function getFilters() {
    const fields = [];
    const extraQ = [];
    for (const cb of checkboxes) {
      if (!cb.checked) continue;
      const type = cb.getAttribute("data-filter-type");
      const val = cb.getAttribute("data-filter-value");
      if (type === "label") fields.push(val);
      else if (type === "ex_q") extraQ.push(val);
    }
    return { fields, extraQ };
  }

  /**
   * Reset all filter checkboxes and badges (legacy resetFilters, js/chat.js:967).
   * Called on new chat to clear active filters.
   */
  function resetFilters() {
    checkboxes.forEach(cb => { cb.checked = false; });
    updateBadge();
    groupBadges.forEach(({ badgeEl, groupCbs }) => updateGroupBadge(badgeEl, groupCbs));
  }

  return { panel: wrapper, getFilters, resetFilters };
}

// ---------------------------------------------------------------------------
// Welcome state (E.8)
// ---------------------------------------------------------------------------

function buildWelcomeState() {
  const wrap = el("div", { className: "chat-welcome text-center py-5" });
  // chat.css parity (.empty-state-icon): a circular blue-gradient badge holding a white icon.
  const icon = el("div", { className: "chat-welcome-icon mb-3" });
  const iconI = el("i", { className: "fa fa-comments", attrs: { "aria-hidden": "true" } });
  icon.appendChild(iconI);
  wrap.appendChild(icon);

  const title = el("h5", { className: "chat-welcome-title", text: t("labels.chat_welcome_title") });
  wrap.appendChild(title);

  const desc = el("p", { className: "text-muted small", text: t("labels.chat_welcome_description") });
  wrap.appendChild(desc);

  return wrap;
}

// ---------------------------------------------------------------------------
// Source card helpers (E.3)
// ---------------------------------------------------------------------------

/**
 * Return a Font Awesome icon class for a source URL / mimetype.
 *
 * @param {string} [url]
 * @param {string} [mimetype]
 * @returns {string}
 */
function sourceIcon(url, mimetype) {
  if (mimetype) {
    if (mimetype.indexOf("pdf") !== -1) return "fa-file-pdf-o";
    if (mimetype.indexOf("word") !== -1 || mimetype.indexOf("document") !== -1) return "fa-file-word-o";
    if (mimetype.indexOf("excel") !== -1 || mimetype.indexOf("spreadsheet") !== -1) return "fa-file-excel-o";
    if (mimetype.indexOf("powerpoint") !== -1 || mimetype.indexOf("presentation") !== -1) return "fa-file-powerpoint-o";
    if (mimetype.indexOf("image") !== -1) return "fa-file-image-o";
    if (mimetype.indexOf("text") !== -1) return "fa-file-text-o";
  }
  if (url) {
    const ext = url.split(".").pop().toLowerCase().split("?")[0];
    switch (ext) {
      case "pdf": return "fa-file-pdf-o";
      case "doc": case "docx": return "fa-file-word-o";
      case "xls": case "xlsx": return "fa-file-excel-o";
      case "ppt": case "pptx": return "fa-file-powerpoint-o";
      case "jpg": case "jpeg": case "png": case "gif": case "webp": case "svg": return "fa-file-image-o";
      case "txt": case "md": return "fa-file-text-o";
      case "html": case "htm": return "fa-globe";
      default: break;
    }
  }
  return "fa-file-o";
}

/**
 * Return a human-readable type label for a source URL / mimetype.
 *
 * @param {string} [url]
 * @param {string} [mimetype]
 * @returns {string}
 */
function sourceTypeLabel(url, mimetype) {
  if (mimetype) {
    if (mimetype.indexOf("pdf") !== -1) return "PDF";
    if (mimetype.indexOf("word") !== -1 || mimetype.indexOf("document") !== -1) return "Word";
    if (mimetype.indexOf("excel") !== -1 || mimetype.indexOf("spreadsheet") !== -1) return "Excel";
    if (mimetype.indexOf("powerpoint") !== -1 || mimetype.indexOf("presentation") !== -1) return "PowerPoint";
    if (mimetype.indexOf("image") !== -1) return "Image";
  }
  if (url) {
    const ext = url.split(".").pop().toLowerCase().split("?")[0];
    switch (ext) {
      case "pdf": return "PDF";
      case "doc": case "docx": return "Word";
      case "xls": case "xlsx": return "Excel";
      case "ppt": case "pptx": return "PowerPoint";
      case "jpg": case "jpeg": case "png": case "gif": case "webp": case "svg": return "Image";
      case "txt": case "md": return "Text";
      case "html": case "htm": return "Web";
      default: break;
    }
  }
  return t("labels.chat_source_type_document");
}

// ---------------------------------------------------------------------------
// Bubble factory (E.11 copy-to-clipboard, E.3 sources, E.13 html_content)
// ---------------------------------------------------------------------------

/**
 * Append a user bubble to the log.
 *
 * @param {HTMLElement} log
 * @param {string} text
 * @returns {HTMLElement}
 */
function appendUserBubble(log, text) {
  const wrap = el("div", { className: "chat-msg-wrap user" });
  const bubble = el("div", { className: "chat-msg user" });
  bubble.textContent = text;
  wrap.appendChild(bubble);
  log.appendChild(wrap);
  log.scrollTop = log.scrollHeight;
  return bubble;
}

/**
 * Append an assistant bubble to the log with Markdown streaming support
 * and copy-to-clipboard button.
 *
 * @param {HTMLElement} log
 * @param {string} [initialText]
 * @returns {{ bubble: HTMLElement, wrap: HTMLElement, setBuffer: (md: string) => void, setHtmlContent: (html: string) => void, appendSources: (sources: any[]) => void }}
 */
function appendAssistantBubble(log, initialText) {
  const wrap = el("div", { className: "chat-msg-wrap assistant" });

  // Header row with copy button
  const header = el("div", { className: "chat-bubble-header d-flex justify-content-end mb-1" });
  const copyBtn = el("button", {
    className: "btn btn-link btn-sm p-0 chat-copy-btn",
    attrs: { type: "button", "aria-label": t("labels.chat_copy") }
  });
  const copyIcon = el("i", { className: "fa fa-copy", attrs: { "aria-hidden": "true" } });
  copyBtn.appendChild(copyIcon);
  copyBtn.appendChild(document.createTextNode(" "));
  const copyLabel = el("span", { text: "" });
  copyBtn.appendChild(copyLabel);
  header.appendChild(copyBtn);

  const bubble = el("div", {
    className: "chat-msg assistant",
    attrs: { role: "region", "aria-live": "off" }
  });
  if (initialText != null) bubble.textContent = initialText;

  // Status line for retry/waiting/fallback/warning (E.5)
  const statusLine = el("div", {
    className: "chat-status-line text-muted small mt-1 d-none",
    attrs: { "aria-live": "polite" }
  });

  wrap.appendChild(header);
  wrap.appendChild(bubble);
  wrap.appendChild(statusLine);
  log.appendChild(wrap);
  log.scrollTop = log.scrollHeight;

  // Copy-to-clipboard (E.11)
  let copyTimeout = null;
  copyBtn.addEventListener("click", () => {
    const plainText = bubble.textContent || "";
    const doFeedback = (success) => {
      copyLabel.textContent = success ? t("labels.chat_copied") : t("labels.chat_copy_failed");
      if (copyTimeout) clearTimeout(copyTimeout);
      copyTimeout = setTimeout(() => { copyLabel.textContent = ""; }, 2000);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(plainText).then(() => doFeedback(true), () => doFeedback(false));
    } else {
      // execCommand fallback
      try {
        const ta = document.createElement("textarea");
        ta.value = plainText;
        ta.className = "chat-clipboard-fallback";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
        doFeedback(true);
      } catch {
        doFeedback(false);
      }
    }
  });

  // Markdown buffer rendering
  let mdBuffer = "";

  function setBuffer(md) {
    mdBuffer = md;
    const html = parseMarkdown(md);
    while (bubble.firstChild) bubble.removeChild(bubble.firstChild);
    bubble.appendChild(sanitizeHtml(html));
    log.scrollTop = log.scrollHeight;
  }

  // E.13: Replace with sanitized html_content from done event
  function setHtmlContent(html) {
    while (bubble.firstChild) bubble.removeChild(bubble.firstChild);
    bubble.appendChild(sanitizeHtml(html));
    log.scrollTop = log.scrollHeight;
  }

  // E.3: Append sources details element — numbered cards with icon/type/index
  function appendSources(sources) {
    if (!sources || sources.length === 0) return;
    const details = el("details", { className: "chat-sources mt-2" });
    const summary = el("summary", { text: t("labels.chat_sources") });
    details.appendChild(summary);
    const ul = el("ul", { className: "list-unstyled mt-1 mb-0" });
    for (let i = 0; i < sources.length; i++) {
      const src = sources[i];
      // URL precedence per backend: go_url (redirect tracker) > url_link (canonical) > url (raw)
      const href = safeHref(src.go_url || src.url_link || src.url || "");
      const iconClass = sourceIcon(src.url, src.mimetype);
      const typeText = sourceTypeLabel(src.url, src.mimetype);
      const titleText = src.title || src.url || t("labels.chat_source_fallback");

      const li = el("li", { className: "mb-1" });
      const a = document.createElement("a");
      a.href = href;
      a.className = "source-card d-flex align-items-start gap-2 text-decoration-none";
      a.setAttribute("target", "_blank");
      a.setAttribute("rel", "noopener noreferrer");

      const indexSpan = el("span", { className: "source-index badge bg-secondary flex-shrink-0", text: String(i + 1) });

      const infoDiv = el("div", { className: "source-info" });
      const titleSpan = el("span", { className: "source-title d-block", text: titleText });
      const metaDiv = el("div", { className: "source-meta" });
      const typeSpan = el("span", { className: "source-type text-muted small" });
      const icon = el("i", { className: "fa " + iconClass + " me-1", attrs: { "aria-hidden": "true" } });
      typeSpan.appendChild(icon);
      typeSpan.appendChild(document.createTextNode(typeText));
      metaDiv.appendChild(typeSpan);
      infoDiv.appendChild(titleSpan);
      infoDiv.appendChild(metaDiv);

      a.appendChild(indexSpan);
      a.appendChild(infoDiv);
      li.appendChild(a);
      ul.appendChild(li);
    }
    details.appendChild(ul);
    wrap.appendChild(details);
  }

  // Status line updater
  function setStatusLine(text) {
    if (text) {
      statusLine.textContent = text;
      statusLine.classList.remove("d-none");
    } else {
      statusLine.classList.add("d-none");
      statusLine.textContent = "";
    }
  }

  return { bubble, wrap, setBuffer, setHtmlContent, appendSources, setStatusLine };
}

// ---------------------------------------------------------------------------
// Error banner (E.5)
// ---------------------------------------------------------------------------

/**
 * Build the error banner element (hidden by default).
 *
 * @param {() => void} onRetry
 * @returns {{ banner: HTMLElement, show: (msg: string) => void, hide: () => void }}
 */
function buildErrorBanner(onRetry) {
  const banner = el("div", {
    className: "chat-error-banner alert alert-danger d-none align-items-center mb-2",
    attrs: { role: "alert" }
  });

  const icon = el("i", { className: "fa fa-exclamation-triangle me-2", attrs: { "aria-hidden": "true" } });
  const msgSpan = el("span", { className: "flex-grow-1" });

  const retryBtn = el("button", {
    className: "btn btn-sm btn-outline-danger ms-2",
    text: t("labels.chat_retry"),
    attrs: { type: "button" }
  });
  retryBtn.addEventListener("click", () => { hide(); onRetry(); });

  const dismissBtn = el("button", {
    className: "btn-close ms-2",
    attrs: { type: "button", "aria-label": t("labels.chat_dismiss") }
  });
  dismissBtn.addEventListener("click", hide);

  banner.appendChild(icon);
  banner.appendChild(msgSpan);
  banner.appendChild(retryBtn);
  banner.appendChild(dismissBtn);

  function show(msg) {
    msgSpan.textContent = msg;
    banner.classList.remove("d-none");
    banner.classList.add("d-flex");
  }

  function hide() {
    banner.classList.add("d-none");
    banner.classList.remove("d-flex");
    msgSpan.textContent = "";
  }

  return { banner, show, hide };
}

// ---------------------------------------------------------------------------
// Status lozenge (E.10)
// ---------------------------------------------------------------------------

/**
 * Build the status lozenge badge.
 *
 * @returns {{ lozenge: HTMLElement, setStatus: (key: 'ready'|'thinking'|'error') => void }}
 */
function buildStatusLozenge() {
  const lozenge = el("span", {
    className: "badge bg-secondary chat-status-lozenge",
    attrs: { role: "status", "aria-live": "polite" }
  });
  const icon = el("i", { className: "fa fa-robot me-1", attrs: { "aria-hidden": "true" } });
  const text = el("span");
  lozenge.appendChild(icon);
  lozenge.appendChild(text);

  function setStatus(key) {
    lozenge.classList.remove("bg-secondary", "bg-primary", "bg-danger");
    if (key === "thinking") {
      lozenge.classList.add("bg-primary");
      text.textContent = t("labels.chat_status_thinking");
    } else if (key === "error") {
      lozenge.classList.add("bg-danger");
      text.textContent = t("labels.chat_status_error");
    } else {
      lozenge.classList.add("bg-secondary");
      text.textContent = t("labels.chat_status_ready");
    }
  }

  setStatus("ready");
  return { lozenge, setStatus };
}

// ---------------------------------------------------------------------------
// Map SSE error_code → i18n text
// ---------------------------------------------------------------------------

function errorCodeToText(code) {
  if (KNOWN_ERROR_CODES.includes(code)) {
    return t("error." + code);
  }
  return t("error.server");
}

/** What to say about a question that was refused, or lost, before the answer streamed. */
function failureText(err) {
  if (err && err.name === "NetworkError") return t("error.network");
  // Too many chat requests of this user: per minute, or running at once.
  if (err && err.httpStatus === 429) return t("error.rate_limit");
  // Chat is limited to permitted users (rag.chat.permissions) and nobody is signed in: ask for a
  // login (the SSO login when SSO is served).
  if (err && (err.code === "auth_required" || err.httpStatus === 401)) {
    promptLogin();
    return t("labels.chat_auth_required");
  }
  // The signed-in user is not permitted to use chat. Other 403s, such as a rejected CSRF token,
  // keep the generic message.
  if (err && err.httpStatus === 403 && err.details && err.details.reason === "chat_not_permitted") {
    return t("error.feature_disabled");
  }
  return t("error.server");
}

// ---------------------------------------------------------------------------
// Submit logic (shared)
// ---------------------------------------------------------------------------

/**
 * Submit a question to the streaming chat API.
 *
 * @param {string} question
 * @param {{ log, phaseStrip, statusLozenge, errorBanner, getLastQuestion, inputEl, submitEl, emptyState, getFilters, progressMessageEl }} uiRefs
 */
function submitQuestion(question, uiRefs) {
  if (!question) return;

  const { log, phaseStrip, statusLozenge, errorBanner, inputEl, submitEl, emptyState, getFilters, progressMessageEl } = uiRefs;

  // Hide welcome state
  if (emptyState) emptyState.hidden = true;

  errorBanner.hide();
  phaseStrip.reset();
  statusLozenge.setStatus("thinking");

  // Disable input while streaming
  if (inputEl) inputEl.disabled = true;
  if (submitEl) submitEl.disabled = true;

  // Append user bubble
  appendUserBubble(log, question);

  // Append thinking assistant bubble
  const assistantBubbleCtx = appendAssistantBubble(log, t("chat.thinking"));

  // Abort any in-flight stream
  if (currentStream) {
    currentStream.abort();
    currentStream = null;
  }

  // Build request body per v2 contract: message / session_id / fields.label / extra_queries
  const filters = getFilters ? getFilters() : { fields: [], extraQ: [] };
  const body = { message: question };
  if (sessionId) body.session_id = sessionId;
  if (filters.fields.length > 0) body.fields = { label: filters.fields.slice() };
  if (filters.extraQ.length > 0) body.extra_queries = filters.extraQ.slice();

  let mdBuffer = "";
  let deltaCleared = false;
  let activeBubble = assistantBubbleCtx;

  function onEvent({ type, data }) {
    if (type === "phase") {
      const phase = data && data.phase;
      const status = data && data.status;
      const hitCount = data && data.hit_count;
      if (phase) {
        if (status === "complete") {
          phaseStrip.complete(phase, hitCount);
        } else {
          phaseStrip.advanceTo(phase);
          statusLozenge.setStatus("thinking");
          // #7 phase narration: render per-phase status message into the progress element.
          if (progressMessageEl) {
            progressMessageEl.classList.remove("d-none");
            // #6 (parity js/chat.js:496-500): only substitute {0} when the server sent
            // data.keywords (search phase). Other phases render their label as-is.
            progressMessageEl.textContent = (data && data.keywords)
              ? t("labels.chat_phase_" + phase, [data.keywords])
              : t("labels.chat_phase_" + phase);
          }
        }
      }
      return;
    }

    if (type === "chunk" || type === "delta") {
      const content = (data && data.content != null) ? String(data.content) : "";
      if (!deltaCleared) {
        mdBuffer = "";
        deltaCleared = true;
        while (activeBubble.bubble.firstChild) activeBubble.bubble.removeChild(activeBubble.bubble.firstChild);
      }
      mdBuffer += content;
      activeBubble.setBuffer(mdBuffer);
      return;
    }

    if (type === "sources") {
      const sources = data && (data.sources || data);
      if (Array.isArray(sources)) activeBubble.appendSources(sources);
      return;
    }

    if (type === "done") {
      currentStream = null;
      if (inputEl) inputEl.disabled = false;
      if (submitEl) submitEl.disabled = false;
      statusLozenge.setStatus("ready");
      if (data && data.session_id) sessionId = data.session_id;
      if (data && data.html_content) activeBubble.setHtmlContent(data.html_content);
      // #9 focus restore: return focus to the chat input on completion (JSP parity js/chat.js:546).
      if (inputEl) inputEl.focus();
      return;
    }

    if (type === "error") {
      currentStream = null;
      if (inputEl) inputEl.disabled = false;
      if (submitEl) submitEl.disabled = false;
      statusLozenge.setStatus("error");
      // auth_error here means the model refused the server's credentials. A visitor who may not chat
      // is refused with an HTTP status before the stream (see failureText).
      const msg = errorCodeToText(data && data.error_code);
      errorBanner.show(msg);
      // #D (parity js/chat.js:646-651): remove the assistant bubble, show banner only.
      if (activeBubble && activeBubble.wrap) activeBubble.wrap.remove();
      return;
    }

    if (type === "retry") {
      // D5a: Interpolate attempt/max_attempts/sleep_ms from the retry event.
      const seconds = Math.max(1, Math.round(((data && data.sleep_ms) || 0) / 1000));
      activeBubble.setStatusLine(t("labels.chat_retrying", {
        attempt: (data && data.attempt != null) ? data.attempt : "?",
        max: (data && data.max_attempts != null) ? data.max_attempts : "?",
        seconds
      }));
      return;
    }

    if (type === "waiting") {
      activeBubble.setStatusLine(t("labels.chat_waiting_queue"));
      return;
    }

    if (type === "fallback") {
      // #8 fallback reason: select message by data.reason (JSP parity js/chat.js:577-584).
      const reason = data && data.reason;
      let fallbackMsg;
      if (reason === "no_results") {
        fallbackMsg = t("labels.chat_fallback_no_results");
      } else if (reason === "no_relevant_results") {
        fallbackMsg = t("labels.chat_fallback_no_relevant_results");
      } else {
        fallbackMsg = t("labels.chat_fallback_model");
      }
      activeBubble.setStatusLine(fallbackMsg);
      return;
    }

    if (type === "warning") {
      const code = data && data.code;
      if (code === "reasoning_token_exhausted" || code === "token_exhausted") {
        activeBubble.setStatusLine(t("labels.chat_warning_token_exhausted"));
      }
      return;
    }

    if (type === "eof") {
      // D5d: Premature EOF — only act if stream is still considered active
      // (currentStream not yet nulled by a done/error event).
      if (currentStream !== null) {
        currentStream = null;
        if (inputEl) inputEl.disabled = false;
        if (submitEl) submitEl.disabled = false;
        if (mdBuffer) {
          statusLozenge.setStatus("ready");
        } else {
          statusLozenge.setStatus("error");
          errorBanner.show(t("error.server"));
        }
      }
      return;
    }
  }

  let tokenRenewed = false;

  function send() {
    currentStream = api.sseStream("/chat/stream", body, onEvent, onError);
  }

  // A login in another tab leaves this page with a CSRF token the server no longer takes: send the
  // question once more with a new one. Meanwhile `pending` stands for the stream, so that New chat,
  // leaving the view or another user cancel the question as they cancel a stream.
  async function resend(err) {
    const pending = new AbortController();
    currentStream = pending;
    const renewed = await renewCsrfForSameUser();
    if (currentStream !== pending) return;
    if (renewed) send();
    else showFailure(err);
  }

  function onError(err) {
    if (!tokenRenewed && isCsrfRefusal(err)) {
      tokenRenewed = true;
      resend(err);
      return;
    }
    showFailure(err);
  }

  // The view was left mid-answer: what had arrived stays, marked incomplete; a bubble still saying
  // "thinking" goes.
  releaseStream = () => {
    if (inputEl) inputEl.disabled = false;
    if (submitEl) submitEl.disabled = false;
    statusLozenge.setStatus("ready");
    if (deltaCleared) activeBubble.setStatusLine(t("labels.chat_warning_generic"));
    else activeBubble.wrap.remove();
  };

  function showFailure(err) {
    currentStream = null;
    if (inputEl) inputEl.disabled = false;
    if (submitEl) submitEl.disabled = false;
    statusLozenge.setStatus("error");
    errorBanner.show(failureText(err));
    // #D (parity js/chat.js:646-651): remove the assistant bubble, show banner only.
    if (activeBubble && activeBubble.wrap) activeBubble.wrap.remove();
  }

  send();
}

// ---------------------------------------------------------------------------
// Ask-panel — mounted into #ask-body (results page sidebar)
// ---------------------------------------------------------------------------

let askPanelMounted = false;

/**
 * Generate a UUID v4-style session identifier without external dependencies.
 * Uses crypto.getRandomValues when available; falls back to Math.random.
 * @returns {string}
 */
function generateSessionId() {
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    const buf = new Uint8Array(16);
    crypto.getRandomValues(buf);
    buf[6] = (buf[6] & 0x0f) | 0x40; // version 4
    buf[8] = (buf[8] & 0x3f) | 0x80; // variant
    const hex = Array.from(buf).map(b => b.toString(16).padStart(2, "0"));
    return [hex.slice(0,4).join(""), hex.slice(4,6).join(""), hex.slice(6,8).join(""), hex.slice(8,10).join(""), hex.slice(10).join("")].join("-");
  }
  // Fallback
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, c => {
    const r = Math.random() * 16 | 0;
    return (c === "x" ? r : (r & 0x3 | 0x8)).toString(16);
  });
}

/**
 * Like submitQuestion() but uses a caller-supplied sessionId instead of
 * the module-level sessionId. Used by attachAskPanel() to keep each panel
 * mount's session independent.
 */
function askSubmitQuestion(question, uiRefs, panelSessionId) {
  if (!question) return;

  const { log, phaseStrip, statusLozenge, errorBanner, inputEl, submitEl, emptyState, getFilters, progressMessageEl } = uiRefs;

  if (emptyState) emptyState.hidden = true;

  errorBanner.hide();
  phaseStrip.reset();
  statusLozenge.setStatus("thinking");

  if (inputEl) inputEl.disabled = true;
  if (submitEl) submitEl.disabled = true;

  appendUserBubble(log, question);
  const assistantBubbleCtx = appendAssistantBubble(log, t("chat.thinking"));

  if (currentStream) {
    currentStream.abort();
    currentStream = null;
  }

  const filters = getFilters ? getFilters() : { fields: [], extraQ: [] };
  const body = { message: question };
  if (panelSessionId) body.session_id = panelSessionId;
  if (filters.fields && filters.fields.length > 0) body.fields = { label: filters.fields.slice() };
  if (filters.extraQ && filters.extraQ.length > 0) body.extra_queries = filters.extraQ.slice();

  let mdBuffer = "";
  let deltaCleared = false;
  let activeBubble = assistantBubbleCtx;

  function onEvent({ type, data }) {
    if (type === "phase") {
      const phase = data && data.phase;
      const status = data && data.status;
      const hitCount = data && data.hit_count;
      if (phase) {
        if (status === "complete") {
          phaseStrip.complete(phase, hitCount);
        } else {
          phaseStrip.advanceTo(phase);
          statusLozenge.setStatus("thinking");
          if (progressMessageEl) {
            progressMessageEl.classList.remove("d-none");
            progressMessageEl.textContent = (data && data.keywords)
              ? t("labels.chat_phase_" + phase, [data.keywords])
              : t("labels.chat_phase_" + phase);
          }
        }
      }
      return;
    }
    if (type === "chunk" || type === "delta") {
      const content = (data && data.content != null) ? String(data.content) : "";
      if (!deltaCleared) {
        mdBuffer = "";
        deltaCleared = true;
        while (activeBubble.bubble.firstChild) activeBubble.bubble.removeChild(activeBubble.bubble.firstChild);
      }
      mdBuffer += content;
      activeBubble.setBuffer(mdBuffer);
      return;
    }
    if (type === "sources") {
      const sources = data && (data.sources || data);
      if (Array.isArray(sources)) activeBubble.appendSources(sources);
      return;
    }
    if (type === "done") {
      currentStream = null;
      if (inputEl) inputEl.disabled = false;
      if (submitEl) submitEl.disabled = false;
      statusLozenge.setStatus("ready");
      if (data && data.html_content) activeBubble.setHtmlContent(data.html_content);
      if (inputEl) inputEl.focus();
      return;
    }
    if (type === "error") {
      currentStream = null;
      if (inputEl) inputEl.disabled = false;
      if (submitEl) submitEl.disabled = false;
      statusLozenge.setStatus("error");
      const code = data && data.error_code;
      const msg = errorCodeToText(code);
      errorBanner.show(msg);
      if (activeBubble && activeBubble.wrap) activeBubble.wrap.remove();
      return;
    }
    if (type === "retry") {
      const seconds = Math.max(1, Math.round(((data && data.sleep_ms) || 0) / 1000));
      activeBubble.setStatusLine(t("labels.chat_retrying", {
        attempt: (data && data.attempt != null) ? data.attempt : "?",
        max: (data && data.max_attempts != null) ? data.max_attempts : "?",
        seconds
      }));
      return;
    }
    if (type === "waiting") {
      activeBubble.setStatusLine(t("labels.chat_waiting_queue"));
      return;
    }
    if (type === "fallback") {
      const reason = data && data.reason;
      let fallbackMsg;
      if (reason === "no_results") {
        fallbackMsg = t("labels.chat_fallback_no_results");
      } else if (reason === "no_relevant_results") {
        fallbackMsg = t("labels.chat_fallback_no_relevant_results");
      } else {
        fallbackMsg = t("labels.chat_fallback_model");
      }
      activeBubble.setStatusLine(fallbackMsg);
      return;
    }
    if (type === "warning") {
      const code = data && data.code;
      if (code === "reasoning_token_exhausted" || code === "token_exhausted") {
        activeBubble.setStatusLine(t("labels.chat_warning_token_exhausted"));
      }
      return;
    }
    if (type === "eof") {
      if (currentStream !== null) {
        currentStream = null;
        if (inputEl) inputEl.disabled = false;
        if (submitEl) submitEl.disabled = false;
        if (mdBuffer) {
          statusLozenge.setStatus("ready");
        } else {
          statusLozenge.setStatus("error");
          errorBanner.show(t("error.server"));
        }
      }
      return;
    }
  }

  let tokenRenewed = false;

  function send() {
    currentStream = api.sseStream("/chat/stream", body, onEvent, onError);
  }

  // A login in another tab leaves this page with a CSRF token the server no longer takes: send the
  // question once more with a new one. Meanwhile `pending` stands for the stream, so that New chat,
  // leaving the view or another user cancel the question as they cancel a stream.
  async function resend(err) {
    const pending = new AbortController();
    currentStream = pending;
    const renewed = await renewCsrfForSameUser();
    if (currentStream !== pending) return;
    if (renewed) send();
    else showFailure(err);
  }

  function onError(err) {
    if (!tokenRenewed && isCsrfRefusal(err)) {
      tokenRenewed = true;
      resend(err);
      return;
    }
    showFailure(err);
  }

  // The view was left mid-answer: what had arrived stays, marked incomplete; a bubble still saying
  // "thinking" goes.
  releaseStream = () => {
    if (inputEl) inputEl.disabled = false;
    if (submitEl) submitEl.disabled = false;
    statusLozenge.setStatus("ready");
    if (deltaCleared) activeBubble.setStatusLine(t("labels.chat_warning_generic"));
    else activeBubble.wrap.remove();
    if (progressMessageEl) progressMessageEl.classList.add("d-none");
    phaseStrip.reset();
  };

  function showFailure(err) {
    currentStream = null;
    if (inputEl) inputEl.disabled = false;
    if (submitEl) submitEl.disabled = false;
    statusLozenge.setStatus("error");
    errorBanner.show(failureText(err));
    if (activeBubble && activeBubble.wrap) activeBubble.wrap.remove();
  }

  send();
}

/**
 * Mount or show the ask panel in #ask-body.
 * Lazy: builds DOM once, re-shows on subsequent calls.
 *
 * @param {() => { fields: string[], extra_queries: string[] }} getContext
 *   Callback that returns the current search context (active facet qualifiers / labels).
 */
export function attachAskPanel(getContext) {
  // Register route-change abort listener once.
  if (!routeListenerAttached) {
    routeListenerAttached = true;
    document.addEventListener("fess:route:change", interruptStream);
  }

  const container = document.getElementById("ask-body");
  if (!container) return;

  if (askPanelMounted) return;
  askPanelMounted = true;

  // Generate a session ID for this panel mount.
  const panelSessionId = generateSessionId();

  // Clear placeholder content.
  while (container.firstChild) container.removeChild(container.firstChild);

  // Message log
  const log = el("div", {
    className: "ask-log",
    attrs: { role: "log", "aria-live": "polite", "aria-label": t("labels.chat_messages_area") }
  });

  // Welcome / empty state
  const emptyState = el("p", {
    className: "ask-empty",
    attrs: { "data-i18n": "ask.empty" },
    text: t("ask.empty") || "Ask a question about the search results to get an AI answer grounded in your code."
  });
  log.appendChild(emptyState);

  // Error banner
  let lastAskQuestion = "";
  const { banner: errorBannerEl, show: showError, hide: hideError } = buildErrorBanner(() => {
    if (lastAskQuestion) doAskSubmit(lastAskQuestion);
  });

  // Phase strip
  const { strip: phaseStripEl, advanceTo: phaseAdvanceTo, complete: phaseComplete, reset: phaseReset } = buildPhaseStrip();

  // Status lozenge
  const { lozenge, setStatus } = buildStatusLozenge();

  // Progress message
  const progressMessageEl = el("div", {
    className: "ask-progress-message small mt-1 d-none",
    attrs: { "aria-live": "polite" }
  });

  // Input form
  const form = el("form", { className: "ask-form", attrs: { id: "ask-panel-form" } });
  const input = el("textarea", {
    className: "ask-input",
    attrs: {
      id: "ask-input",
      autocomplete: "off",
      placeholder: t("labels.chat_input_placeholder") || "Ask about the results…",
      rows: "2",
      maxlength: "4000"
    }
  });
  const submit = el("button", {
    className: "ask-send hbtn",
    attrs: { type: "submit", "aria-label": t("labels.chat_send") || "Send" }
  });
  const sendIcon = el("i", { attrs: { "aria-hidden": "true" } });
  sendIcon.textContent = "▶";
  submit.appendChild(sendIcon);
  form.appendChild(input);
  form.appendChild(submit);

  // Assemble
  container.appendChild(lozenge);
  container.appendChild(phaseStripEl);
  container.appendChild(progressMessageEl);
  container.appendChild(log);
  container.appendChild(errorBannerEl);
  container.appendChild(form);

  const refs = {
    log,
    phaseStrip: { advanceTo: phaseAdvanceTo, complete: phaseComplete, reset: phaseReset },
    statusLozenge: { setStatus },
    errorBanner: { show: showError, hide: hideError },
    inputEl: input,
    submitEl: submit,
    emptyState,
    progressMessageEl,
    getFilters: () => {
      const ctx = getContext ? getContext() : { fields: [], extra_queries: [] };
      return { fields: ctx.fields || [], extraQ: ctx.extra_queries || [] };
    }
  };

  // As on /chat (chat-progress-hide-done): the phase narration goes once the answer is in (ready) or has
  // failed (error), or its last line ("Generating answer...") would stay under the answer.
  refs.statusLozenge = {
    setStatus: (key) => {
      setStatus(key);
      if (key === "ready" || key === "error") {
        progressMessageEl.classList.add("d-none");
        progressMessageEl.textContent = "";
      }
    }
  };

  function doAskSubmit(q) {
    if (!q) return;
    lastAskQuestion = q;
    progressMessageEl.classList.remove("d-none");
    phaseReset();
    progressMessageEl.textContent = "";
    // Override submitQuestion to use panelSessionId
    askSubmitQuestion(q, refs, panelSessionId);
  }

  // IME guard
  let askComposing = false;
  input.addEventListener("compositionstart", () => { askComposing = true; });
  input.addEventListener("compositionend", () => { askComposing = false; });

  input.addEventListener("keydown", ev => {
    if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing && !askComposing) {
      ev.preventDefault();
      const q = input.value.trim();
      if (q && !input.disabled) {
        input.value = "";
        doAskSubmit(q);
      }
    }
  });

  form.addEventListener("submit", ev => {
    ev.preventDefault();
    const q = input.value.trim();
    if (!q || input.disabled) return;
    input.value = "";
    doAskSubmit(q);
  });
}

// ---------------------------------------------------------------------------
// Standalone full-width chat view (E.1)
// ---------------------------------------------------------------------------

/**
 * Mount or re-show the standalone chat UI in #chat-view.
 * Lazy-mounts on first call; subsequent calls re-show without rebuilding.
 */
export function attachStandalone() {
  // Register route-change abort listener once (shared with inline).
  if (!routeListenerAttached) {
    routeListenerAttached = true;
    document.addEventListener("fess:route:change", interruptStream);
  }

  const container = document.getElementById("chat-view");
  if (!container) return;

  container.removeAttribute("hidden");

  if (standaloneMounted) return; // already built — just re-show
  standaloneMounted = true;

  const cfg = api.getConfig();
  const enabled = !!(cfg && cfg.features && cfg.features.rag_chat_enabled);

  // Clear and build
  while (container.firstChild) container.removeChild(container.firstChild);
  container.className = "container-fluid my-3";

  if (!enabled) {
    const msg = el("div", { className: "alert alert-warning", text: t("chat.disabled") });
    container.appendChild(msg);
    return;
  }

  const row = el("div", { className: "row justify-content-center" });
  const col = el("div", { className: "col-12 col-lg-10 col-xl-8" });

  // ---- Card ----
  const card = el("div", { className: "card shadow-sm" });

  // ---- Card header ----
  const cardHeader = el("div", { className: "card-header d-flex justify-content-between align-items-center flex-wrap gap-2" });

  const { lozenge, setStatus } = buildStatusLozenge();
  cardHeader.appendChild(lozenge);

  const btnGroup = el("div", { className: "d-flex gap-2" });

  // Filter toggle button (built later, referenced here)
  const filterCollapseId = "standalone-filter-collapse";
  const filterToggleBtn = el("button", {
    className: "btn btn-outline-secondary btn-sm",
    attrs: {
      type: "button",
      "data-bs-toggle": "collapse",
      "data-bs-target": "#" + filterCollapseId,
      "aria-expanded": "false",
      "aria-controls": filterCollapseId
    }
  });
  const filterIcon = el("i", { className: "fa fa-filter me-1", attrs: { "aria-hidden": "true" } });
  filterToggleBtn.appendChild(filterIcon);
  filterToggleBtn.appendChild(document.createTextNode(t("labels.chat_filter")));
  const filterBadge = el("span", { className: "badge rounded-pill bg-primary d-none ms-1", text: "0" });
  filterToggleBtn.appendChild(filterBadge);

  // New Chat button (E.7)
  const newChatBtn = el("button", {
    className: "btn btn-outline-secondary btn-sm",
    attrs: { type: "button" }
  });
  const newIcon = el("i", { className: "fa fa-plus me-1", attrs: { "aria-hidden": "true" } });
  newChatBtn.appendChild(newIcon);
  newChatBtn.appendChild(document.createTextNode(t("labels.chat_new_chat")));

  btnGroup.appendChild(filterToggleBtn);
  btnGroup.appendChild(newChatBtn);
  cardHeader.appendChild(btnGroup);
  card.appendChild(cardHeader);

  // ---- Filter panel ----
  const { panel: filterPanel, getFilters, resetFilters } = buildFilterPanel({ embedded: true });
  // Override the collapse id to match the toggle button target
  const filterCollapse = filterPanel.querySelector(".collapse");
  if (filterCollapse) filterCollapse.id = filterCollapseId;
  card.appendChild(filterPanel);

  // ---- Card body ----
  const cardBody = el("div", { className: "card-body p-0" });

  // Messages area
  const chatMessages = el("div", {
    className: "chat-messages",
    attrs: {
      id: "standalone-chat-messages",
      role: "log",
      "aria-live": "polite",
      "aria-label": t("labels.chat_messages_area")
    }
  });

  // Welcome state (E.8)
  const emptyState = buildWelcomeState();
  chatMessages.appendChild(emptyState);

  // Phase progress strip (E.4)
  const { strip: phaseStripEl, advanceTo: phaseAdvanceTo, complete: phaseComplete, reset: phaseReset } = buildPhaseStrip();
  const progressWrap = el("div", {
    className: "chat-progress-wrap px-3 py-2 d-none",
    attrs: { role: "status", "aria-live": "polite" }
  });
  progressWrap.appendChild(phaseStripEl);
  // #7 phase narration: dedicated progress message element (per-phase longer status text).
  const progressMessageEl = el("div", {
    className: "chat-progress-message text-muted small mt-1",
    attrs: { id: "chat-progress-message", "aria-live": "polite" }
  });
  progressWrap.appendChild(progressMessageEl);

  cardBody.appendChild(chatMessages);
  cardBody.appendChild(progressWrap);
  card.appendChild(cardBody);

  // ---- Card footer ----
  const cardFooter = el("div", { className: "card-footer p-2" });

  let lastQuestion = "";

  const { banner: errorBannerEl, show: showError, hide: hideError } = buildErrorBanner(() => {
    if (lastQuestion) doSubmit(lastQuestion);
  });
  cardFooter.appendChild(errorBannerEl);

  // Input wrapper
  const inputWrapper = el("div", { className: "input-wrapper" });
  const inputGroup = el("div", { className: "input-group" });

  const textarea = el("textarea", {
    className: "form-control",
    attrs: {
      id: "standalone-chat-input",
      placeholder: t("labels.chat_input_placeholder"),
      rows: "1",
      maxlength: "4000",
      "aria-label": t("labels.chat_input_placeholder")
    }
  });

  const sendBtn = el("button", {
    className: "btn btn-primary",
    attrs: { type: "button", id: "standalone-send-btn", "aria-label": t("labels.chat_send") }
  });
  const sendIcon = el("i", { className: "fa fa-paper-plane", attrs: { "aria-hidden": "true" } });
  sendBtn.appendChild(sendIcon);

  inputGroup.appendChild(textarea);
  inputGroup.appendChild(sendBtn);
  inputWrapper.appendChild(inputGroup);

  // Input footer: hint + char counter (E.9)
  const inputFooter = el("div", { className: "input-footer d-flex justify-content-between mt-1" });
  const hintSpan = el("span", { className: "input-hint text-muted small", text: t("labels.chat_input_hint") });
  const charCountSpan = el("span", { className: "char-counter text-muted small" });
  const charNum = el("span", { text: "0", attrs: { id: "standalone-char-count" } });
  charCountSpan.appendChild(charNum);
  charCountSpan.appendChild(document.createTextNode(" / 4000"));
  inputFooter.appendChild(hintSpan);
  inputFooter.appendChild(charCountSpan);
  inputWrapper.appendChild(inputFooter);

  cardFooter.appendChild(inputWrapper);
  card.appendChild(cardFooter);

  col.appendChild(card);
  row.appendChild(col);
  container.appendChild(row);

  // ---- Wire events ----

  const refs = {
    log: chatMessages,
    phaseStrip: { advanceTo: phaseAdvanceTo, complete: phaseComplete, reset: phaseReset },
    statusLozenge: { setStatus },
    errorBanner: { show: showError, hide: hideError },
    inputEl: textarea,
    submitEl: sendBtn,
    emptyState,
    getFilters,
    progressMessageEl
  };

  function doSubmit(q) {
    if (!q) return;
    lastQuestion = q;
    // Show progress strip
    progressWrap.classList.remove("d-none");
    phaseReset();
    progressMessageEl.textContent = "";
    submitQuestion(q, refs);
  }

  // Char counter (E.9) + D5b warning/danger thresholds + D5c auto-resize
  textarea.addEventListener("input", () => {
    const len = textarea.value.length;
    charNum.textContent = String(len);
    // D5b: Toggle warning/danger classes on the char-counter span.
    charCountSpan.classList.remove("warning", "danger");
    if (len >= 3800) {
      charCountSpan.classList.add("danger");
    } else if (len >= 3200) {
      charCountSpan.classList.add("warning");
    }
    // D5c: Auto-resize textarea up to 150px.
    textarea.style.height = "auto";
    textarea.style.height = Math.min(textarea.scrollHeight, 150) + "px";
  });

  // IME composition guard for standalone textarea (CJK and other composing keyboards)
  let standaloneComposing = false;
  textarea.addEventListener("compositionstart", () => { standaloneComposing = true; });
  textarea.addEventListener("compositionend", () => { standaloneComposing = false; });

  // Enter to submit, Shift+Enter for newline (E.9, guarded against IME composition)
  textarea.addEventListener("keydown", ev => {
    if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing && !standaloneComposing) {
      ev.preventDefault();
      const q = textarea.value.trim();
      if (q && !textarea.disabled) {
        textarea.value = "";
        charNum.textContent = "0";
        // D5b: clear warning/danger; D5c: reset height
        charCountSpan.classList.remove("warning", "danger");
        textarea.style.height = "auto";
        doSubmit(q);
      }
    }
  });

  sendBtn.addEventListener("click", () => {
    const q = textarea.value.trim();
    if (q && !textarea.disabled) {
      textarea.value = "";
      charNum.textContent = "0";
      // D5b: clear warning/danger; D5c: reset height
      charCountSpan.classList.remove("warning", "danger");
      textarea.style.height = "auto";
      doSubmit(q);
    }
  });

  // New Chat (E.7)
  newChatBtn.addEventListener("click", () => {
    if (currentStream) {
      try { currentStream.abort(); } catch { /* ignore */ }
      currentStream = null;
    }
    // DELETE session
    if (sessionId) {
      const path = "/chat/sessions/" + encodeURIComponent(sessionId);
      sessionId = null;
      // Not waited for: the new chat is ready at once.
      api.del(path)
        // Refused for a stale CSRF token: once more with a new one, as a question is.
        .catch(async e => { if (isCsrfRefusal(e) && await renewCsrfForSameUser()) await api.del(path); })
        .catch(() => { /* the server drops an idle session by itself */ });
    }
    // Reset UI
    while (chatMessages.firstChild) chatMessages.removeChild(chatMessages.firstChild);
    chatMessages.appendChild(emptyState);
    emptyState.hidden = false;
    hideError();
    phaseReset();
    progressWrap.classList.add("d-none");
    progressMessageEl.textContent = "";
    setStatus("ready");
    textarea.disabled = false;
    sendBtn.disabled = false;
    lastQuestion = "";
    // Reset active filters on new chat (legacy resetFilters, js/chat.js:1007).
    resetFilters();
    // D5b: clear warning/danger; D5c: reset height
    charCountSpan.classList.remove("warning", "danger");
    textarea.style.height = "auto";
  });

  // #C (parity js/chat.js:544,657): hide the progress strip once the stream
  // completes (ready) or errors, mirroring hideProgressIndicator().
  const origSetStatus = setStatus;
  refs.statusLozenge = {
    setStatus: (key) => {
      origSetStatus(key);
      if (key === "ready" || key === "error") {
        // chat-progress-hide-done
        progressWrap.classList.add("d-none");
        progressMessageEl.textContent = "";
      }
    }
  };
}

// ---------------------------------------------------------------------------
// Reset when the user changes
// ---------------------------------------------------------------------------

/**
 * Throw away everything the chat holds for the current user: stop a running stream,
 * forget the session id, and empty the standalone view and the ask panel so that the
 * next attachStandalone() or attachAskPanel() builds them again. app.js calls this on
 * fess:auth:login, fess:auth:logout and fess:auth:required. The SPA never reloads the
 * page, so without it the next user of the tab would see the previous user's
 * conversation and send the next message into the previous user's session.
 *
 * The ask panel goes back to the placeholder index.html ships, which app.js replaces by
 * building the panel again. The fess:route:change listener stays registered: it is added
 * once and only aborts.
 */
export function reset() {
  if (currentStream) {
    try { currentStream.abort(); } catch { /* ignore */ }
    currentStream = null;
  }
  sessionId = null;
  standaloneMounted = false;
  askPanelMounted = false;
  const view = document.getElementById("chat-view");
  if (view) while (view.firstChild) view.removeChild(view.firstChild);
  const askBody = document.getElementById("ask-body");
  if (askBody) {
    while (askBody.firstChild) askBody.removeChild(askBody.firstChild);
    askBody.appendChild(el("p", {
      className: "ask-empty",
      attrs: { "data-i18n": "ask.empty" },
      text: t("ask.empty")
    }));
  }
}
