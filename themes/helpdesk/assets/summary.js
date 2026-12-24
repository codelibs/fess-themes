// SPDX-License-Identifier: Apache-2.0
// AI summary card for the HelpDesk theme (helpdesk-only module, not a shared core file).
//
// After a search has rendered its results, search.js hands the query to start(). When
// features.ai_summary_enabled is on, this module POSTs it to /api/v2/search/summary and
// draws a card above the result list:
//
//   sources  {sources:[{rank,doc_id,title,url,url_link,go_url,snippet}]}  first, before generation
//   chunk    {content}                                                    zero or more
//   done     {cached}                                                     terminal: the answer is complete
//   no_answer {}   |   error {error_code}                                 terminal: the card is removed
//
// A rate limit (error_code rate_limit, or HTTP 429 before the stream) leaves a short notice
// where the card was when features.ai_summary_rate_limit_notice is on.
//
// The results never wait for it. The card is removed again, and the result cards lose their
// "summary source" badge, on no_answer, on error, on a transport failure, when the stream ends
// without done, and when no first chunk arrives in time. A new search or a route change aborts
// the stream and removes the card.
//
// Model output is never an HTML string: text goes in with textContent, and each [n] marker
// becomes an <a> element built with createElement. The pure helpers (segments, paragraphs,
// normalizeSources, requestBody, reduce, displayUrl) touch no DOM and are unit tested directly.

import * as api from "./api.js";
import { isCsrfRefusal, renewCsrfForSameUser } from "./auth.js";
import { t } from "./i18n.js";
import { isSafeHref } from "./format.js";

/** How long to wait for the first chunk before giving up on the card. A local model on a busy
 *  machine can take well over ten seconds to start; a card that vanishes mid-wait reads as a bug. */
export const FIRST_CHUNK_MS = 30000;
/** How long a started answer may stay silent before the card is given up. */
export const STALL_MS = 30000;

const SLOT_ID = "ai-summary";
const STATUS_ID = "ai-summary-status";
const SOURCE_ID_PREFIX = "ai-summary-src-";
const BADGE_CLASS = "hd-ai-badge";

// ------------------------------------------------------------------ pure helpers

/**
 * Split model text into plain text and [n] citation parts.
 *
 * A marker is a number, or several separated by commas, in square brackets. It becomes a
 * citation only when every number is the rank of a source we hold; anything else (a rank the
 * server never sent, "[x]", a marker still waiting for its closing bracket while the text
 * streams) stays literal text.
 *
 * @param {string} text
 * @param {Iterable<number>} ranks ranks of the known sources
 * @returns {Array<{type:"text",value:string}|{type:"cite",rank:number}>}
 */
export function segments(text, ranks) {
  const known = new Set(ranks);
  const out = [];
  const re = /\[(\d{1,3}(?:\s*[,、]\s*\d{1,3})*)\]/g;
  let last = 0;
  let m;
  const pushText = (value) => {
    if (!value) return;
    const prev = out[out.length - 1];
    if (prev && prev.type === "text") prev.value += value; else out.push({ type: "text", value });
  };
  while ((m = re.exec(text)) !== null) {
    const nums = m[1].split(/\s*[,、]\s*/).map(Number);
    if (!nums.every(n => known.has(n))) continue;
    pushText(text.slice(last, m.index));
    nums.forEach(rank => out.push({ type: "cite", rank }));
    last = m.index + m[0].length;
  }
  pushText(text.slice(last));
  return out;
}

/**
 * Paragraphs of the answer: blank-line separated, trimmed, empty ones dropped. A single
 * newline stays inside its paragraph (the stylesheet keeps it as a line break).
 *
 * @param {string} text
 * @returns {string[]}
 */
export function paragraphs(text) {
  return String(text || "").split(/\n{2,}/).map(p => p.trim()).filter(Boolean);
}

/**
 * The sources of a `sources` event, validated: a positive integer rank, one entry per rank,
 * in rank order. Fields are kept as the strings they are; nothing is interpreted as HTML.
 *
 * @param {*} raw event.sources
 * @returns {Array<{rank:number,docId:string,title:string,url:string,link:string,goUrl:string}>}
 */
export function normalizeSources(raw) {
  if (!Array.isArray(raw)) return [];
  const byRank = new Map();
  for (const s of raw) {
    if (!s || typeof s !== "object") continue;
    const rank = Number(s.rank);
    if (!Number.isInteger(rank) || rank < 1 || byRank.has(rank)) continue;
    const str = (v) => (typeof v === "string" ? v : "");
    const url = str(s.url);
    byRank.set(rank, {
      rank,
      docId: str(s.doc_id),
      title: str(s.title) || str(s.url_link) || url,
      url: str(s.url_link) || url,
      link: str(s.url_link) || url,
      goUrl: str(s.go_url)
    });
  }
  return [...byRank.values()].sort((a, b) => a.rank - b.rank);
}

/** A URL without its scheme, for the one-line address under a source title. */
export function displayUrl(url) {
  return String(url || "").replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
}

/**
 * The request body for the visible search, or null when the page is not one a summary
 * describes. The server summarizes the top hits of the plain search for `q`, the label
 * fields and the extra queries; anything else that narrows or reorders the visible list
 * (a page past the first, a language filter, a sort, a collapse group, advanced or geo
 * conditions) would make the cited sources differ from the cards on screen, so no summary
 * is asked for.
 *
 * @param {object} ctx
 * @param {string} ctx.q
 * @param {number} ctx.hits number of hits on this page
 * @param {boolean} ctx.firstPage
 * @param {boolean} ctx.plain true when nothing outside q/fields/extraQueries shapes the list
 * @param {Object<string,string[]>} ctx.fields
 * @param {string[]} ctx.extraQueries
 * @returns {{q:string,fields:{label:string[]},extra_queries:string[]}|null}
 */
export function requestBody(ctx) {
  if (!ctx || typeof ctx.q !== "string" || ctx.q.trim() === "") return null;
  if (!(ctx.hits > 0) || !ctx.firstPage || ctx.plain === false) return null;
  const labels = [];
  for (const [name, values] of Object.entries(ctx.fields || {})) {
    const list = (Array.isArray(values) ? values : [values]).filter(v => typeof v === "string" && v !== "");
    if (list.length === 0) continue;
    if (name !== "label") return null;
    list.forEach(v => { if (!labels.includes(v)) labels.push(v); });
  }
  const extra = (ctx.extraQueries || []).filter(v => typeof v === "string" && v !== "");
  return { q: ctx.q, fields: { label: labels }, extra_queries: extra };
}

/**
 * @param {boolean} [noticeOnRateLimit] features.ai_summary_rate_limit_notice
 * @returns {{phase:string,sources:object[],text:string,cached:boolean,noticeOnRateLimit:boolean}}
 */
export function initialModel(noticeOnRateLimit = false) {
  return { phase: "waiting", sources: [], text: "", cached: false, noticeOnRateLimit };
}

/** Whether the event says the summary was refused for too many requests: by the LLM or by Fess itself. */
function isRateLimited(ev, data) {
  return (ev.type === "error" && data.error_code === "rate_limit") || (ev.type === "failure" && data.status === 429);
}

/**
 * The state machine behind the card. Phases: waiting (nothing to show yet), skeleton (sources
 * known, no text yet), streaming, done, gone (failed or nothing to say: the card is removed),
 * limited (rate limited, with the notice on: the card gives way to the notice).
 * done, gone and limited are final; events after them change nothing.
 *
 * @param {object} model
 * @param {{type:string,data?:*}} ev an SSE event as api.sseStream reports it, or one of the
 *        synthetic "timeout" / "failure" events this module raises
 * @returns {object} the next model (a new object when anything changed)
 */
export function reduce(model, ev) {
  if (model.phase === "done" || model.phase === "gone" || model.phase === "limited") return model;
  const data = ev && ev.data && typeof ev.data === "object" ? ev.data : {};
  switch (ev && ev.type) {
    case "sources":
      if (model.sources.length > 0) return model;
      return { ...model, sources: normalizeSources(data.sources), phase: model.phase === "waiting" ? "skeleton" : model.phase };
    case "chunk": {
      const piece = typeof data.content === "string" ? data.content : "";
      if (piece === "") return model;
      return { ...model, text: model.text + piece, phase: "streaming" };
    }
    case "done":
      if (model.text.trim() === "") return { ...model, phase: "gone" };
      return { ...model, phase: "done", cached: data.cached === true };
    default:
      // no_answer, error, eof before done, timeout, failure: nothing trustworthy to show.
      return { ...model, phase: model.noticeOnRateLimit && isRateLimited(ev, data) ? "limited" : "gone" };
  }
}

// ------------------------------------------------------------------ DOM

/** The run in flight; null when idle. generation guards late events of a cancelled run. */
let current = null;
let generation = 0;
let routeListenerAttached = false;

function h(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function icon(name) {
  const i = h("i", "fa fa-" + name);
  i.setAttribute("aria-hidden", "true");
  return i;
}

function slotEl() {
  return document.getElementById(SLOT_ID);
}

/**
 * The status line a screen reader hears ("writing", then "done"): a role=status element beside the
 * slot, never inside it. The answer streams in, so the card itself is not a live region (it would
 * be read chunk by chunk); only these two short messages are announced.
 */
function announce(text) {
  const status = document.getElementById(STATUS_ID);
  if (status) status.textContent = text;
}

/** The href of a source: the click-logging /go/ URL the server sent, else its plain URL, else none. */
function sourceHref(s) {
  if (s.goUrl && isSafeHref(s.goUrl)) return s.goUrl;
  if (s.link && isSafeHref(s.link)) return s.link;
  return "";
}

function citeChip(rank, tag) {
  const chip = h(tag || "span", "hd-ai-chip-n", String(rank));
  return chip;
}

function buildCite(rank, sources) {
  const src = sources.find(s => s.rank === rank);
  const a = h("a", "hd-ai-cite", String(rank));
  a.setAttribute("href", "#" + SOURCE_ID_PREFIX + rank);
  a.setAttribute("aria-label", src ? rank + ": " + src.title : String(rank));
  return a;
}

function renderText(box, model, streaming) {
  while (box.firstChild) box.removeChild(box.firstChild);
  const ranks = model.sources.map(s => s.rank);
  const paras = paragraphs(model.text);
  paras.forEach((para, idx) => {
    const p = h("p", "hd-ai-p");
    for (const seg of segments(para, ranks)) {
      if (seg.type === "text") p.appendChild(document.createTextNode(seg.value));
      else p.appendChild(buildCite(seg.rank, model.sources));
    }
    if (streaming && idx === paras.length - 1) {
      const caret = h("span", "hd-ai-caret");
      caret.setAttribute("aria-hidden", "true");
      p.appendChild(caret);
    }
    box.appendChild(p);
  });
}

function buildSources(sources) {
  const wrap = h("div", "hd-ai-sources-wrap");
  wrap.appendChild(h("h3", "hd-ai-sources-title", t("summary.sources_heading")));
  const list = h("ul", "hd-ai-sources");
  list.setAttribute("role", "list"); // Safari drops the list role of an unstyled list
  for (const s of sources) {
    const li = h("li", "hd-ai-sources-item");
    const href = sourceHref(s);
    const card = h(href ? "a" : "div", "hd-ai-src");
    card.id = SOURCE_ID_PREFIX + s.rank;
    if (href) card.setAttribute("href", href);
    const chip = citeChip(s.rank);
    chip.setAttribute("aria-hidden", "true");
    const label = h("span", "hd-ai-src-label");
    label.appendChild(h("span", "hd-ai-src-title", s.title));
    label.appendChild(h("span", "hd-ai-src-url", displayUrl(s.url)));
    card.appendChild(chip);
    card.appendChild(label);
    li.appendChild(card);
    list.appendChild(li);
  }
  wrap.appendChild(list);
  return wrap;
}

function copyText(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text);
  return Promise.reject(new Error("clipboard unavailable"));
}

function buildFooter(run) {
  const foot = h("div", "hd-ai-foot");
  foot.appendChild(h("p", "hd-ai-notice", t("summary.notice")));
  const actions = h("div", "hd-ai-actions");
  const status = h("span", "visually-hidden");
  status.setAttribute("role", "status");

  if (navigator.clipboard && navigator.clipboard.writeText) {
    const copy = h("button", "hd-ai-iconbtn");
    copy.type = "button";
    copy.setAttribute("aria-label", t("summary.copy"));
    const glyph = icon("copy");
    copy.appendChild(glyph);
    copy.addEventListener("click", () => {
      copyText(run.model.text.trim()).then(() => {
        glyph.className = "fa fa-check";
        status.textContent = t("summary.copied");
        run.copiedTimer = setTimeout(() => {
          glyph.className = "fa fa-copy";
          status.textContent = "";
        }, 2000);
      }, () => { /* the browser refused: the button stays as it was */ });
    });
    actions.appendChild(copy);
  }
  actions.appendChild(status);
  foot.appendChild(actions);
  return foot;
}

/** The card with its heading only. */
function buildShell() {
  const card = h("section", "hd-ai-card");
  card.setAttribute("aria-labelledby", "ai-summary-title");

  const head = h("div", "hd-ai-head");
  const title = h("h2", "hd-ai-title", t("summary.title"));
  title.id = "ai-summary-title";
  head.appendChild(title);
  head.appendChild(h("span", "hd-ai-experimental", t("summary.experimental")));
  card.appendChild(head);
  return card;
}

function buildCard() {
  const card = buildShell();

  card.appendChild(h("div", "hd-ai-text"));

  const skeleton = h("div", "hd-ai-skeleton");
  skeleton.setAttribute("aria-hidden", "true");
  skeleton.appendChild(h("div", "hd-ai-skel-line"));
  skeleton.appendChild(h("div", "hd-ai-skel-line hd-ai-skel-line--short"));
  card.appendChild(skeleton);
  card.appendChild(h("p", "hd-ai-generating", t("summary.generating")));
  return card;
}

/** Tag the result cards whose document the summary cites. */
function tagResults(sources) {
  const byDoc = new Map(sources.filter(s => s.docId).map(s => [s.docId, s]));
  document.querySelectorAll("#results li[data-doc-id]").forEach(li => {
    const src = byDoc.get(li.dataset.docId);
    if (!src || li.querySelector("." + BADGE_CLASS)) return;
    const badge = h("span", BADGE_CLASS);
    badge.appendChild(citeChip(src.rank));
    badge.appendChild(h("span", "hd-ai-badge-text", t("summary.source_badge")));
    const meta = li.querySelector(".info");
    if (meta) { meta.appendChild(badge); return; }
    // A hit with no meta row: below the excerpt, in the text column.
    const row = h("div", "info");
    row.appendChild(badge);
    (li.querySelector(".hd-hit-main") || li).appendChild(row);
  });
}

function untagResults() {
  document.querySelectorAll("." + BADGE_CLASS).forEach(b => b.remove());
}

function clearTimers(run) {
  clearTimeout(run.timer);
  clearTimeout(run.copiedTimer);
  run.timer = null;
}

/** Remove the card and the badges, and drop the run. */
function teardown(run) {
  clearTimers(run);
  const slot = slotEl();
  if (slot) {
    while (slot.firstChild) slot.removeChild(slot.firstChild);
    slot.removeAttribute("aria-busy");
  }
  untagResults();
  announce("");
  if (current === run) current = null;
}

/** Put the rate limit notice where the card was. The run stays current, so cancel() takes it away. */
function showNotice(run) {
  teardown(run);
  current = run;
  const slot = slotEl();
  if (!slot) return;
  const card = buildShell();
  card.appendChild(h("p", "hd-ai-notice", t("summary.rate_limited")));
  slot.appendChild(card);
  announce(t("summary.rate_limited"));
}

function render(run, prev) {
  const { model } = run;
  const slot = slotEl();
  if (!slot) return;
  if (model.phase === "skeleton" || model.phase === "streaming" || model.phase === "done") {
    if (!run.card) {
      run.card = buildCard();
      slot.appendChild(run.card);
      slot.setAttribute("aria-busy", "true");
      announce(t("summary.status_writing"));
    }
    if (prev.sources !== model.sources) tagResults(model.sources);
    const box = run.card.querySelector(".hd-ai-text");
    const streaming = model.phase !== "done";
    if (prev.text !== model.text || prev.phase !== model.phase) renderText(box, model, streaming);
    if (model.phase === "done" && prev.phase !== "done") finish(run);
  }
}

function finish(run) {
  const { card, model } = run;
  const slot = slotEl();
  card.querySelectorAll(".hd-ai-skeleton, .hd-ai-generating").forEach(n => n.remove());
  if (model.sources.length > 0) card.appendChild(buildSources(model.sources));
  card.appendChild(buildFooter(run));
  const features = (api.getConfig() || {}).features || {};
  if (features.rag_chat_enabled) {
    // The standalone chat page has no way to take a first message, so it opens empty.
    const link = h("a", "hd-ai-chatlink");
    link.setAttribute("href", "chat");
    link.setAttribute("data-spa", "");
    link.appendChild(icon("comments"));
    link.appendChild(h("span", null, t("summary.continue_chat")));
    link.appendChild(icon("arrow-right"));
    card.appendChild(link);
  }
  if (slot) slot.setAttribute("aria-busy", "false");
  announce(t("summary.status_done"));
}

function armTimer(run, ms) {
  clearTimeout(run.timer);
  run.timer = setTimeout(() => handle(run.gen, { type: "timeout" }), ms);
}

function handle(gen, ev) {
  const run = current;
  if (!run || run.gen !== gen) return; // a cancelled run: frames already read may still arrive
  const prev = run.model;
  run.model = reduce(prev, ev);
  if (run.model === prev) return;
  if (run.model.phase === "gone" || run.model.phase === "limited") {
    if (run.controller) { try { run.controller.abort(); } catch { /* already closed */ } }
    if (run.model.phase === "limited") showNotice(run);
    else teardown(run);
    return;
  }
  if (run.model.phase === "done") clearTimers(run);
  else if (ev.type === "chunk") armTimer(run, run.stallMs);
  render(run, prev);
}

/** Abort the stream of the current run and take its card and badges off the page. */
export function cancel() {
  generation++;
  const run = current;
  if (!run) return;
  if (run.controller) { try { run.controller.abort(); } catch { /* already closed */ } }
  teardown(run);
}

/**
 * Ask for the summary of the search just rendered. Does nothing (and sends nothing) when the
 * feature flag is off, the page is not one a summary describes (see requestBody), or the
 * page has no #ai-summary slot. Never throws and never delays the caller.
 *
 * @param {object} ctx see requestBody
 * @param {{firstChunkMs?:number,stallMs?:number}} [opts]
 */
export function start(ctx, opts = {}) {
  cancel();
  const features = (api.getConfig() || {}).features || {};
  if (!features.ai_summary_enabled) return;
  if (!slotEl()) return;
  const body = requestBody(ctx);
  if (!body) return;
  if (!routeListenerAttached) {
    routeListenerAttached = true;
    document.addEventListener("fess:route:change", cancel);
  }
  const run = {
    gen: generation,
    model: initialModel(features.ai_summary_rate_limit_notice === true),
    controller: null,
    card: null,
    timer: null,
    copiedTimer: null,
    stallMs: opts.stallMs || STALL_MS
  };
  current = run;
  armTimer(run, opts.firstChunkMs || FIRST_CHUNK_MS);
  send(run, body);
}

/**
 * POST the request of `run`. A refusal for a stale CSRF token (the session expired, or a login in
 * another tab replaced it) is answered once with a new token, as the chat does: unless the search
 * has changed meanwhile, or another user is signed in.
 */
function send(run, body, renewed = false) {
  try {
    run.controller = api.sseStream("/search/summary", body,
      ev => handle(run.gen, ev || {}),
      async err => {
        if (!renewed && isCsrfRefusal(err) && await renewCsrfForSameUser()) {
          if (current === run) send(run, body, true);
          return;
        }
        handle(run.gen, { type: "failure", data: { status: err && err.httpStatus } });
      });
  } catch {
    handle(run.gen, { type: "failure" });
  }
}
