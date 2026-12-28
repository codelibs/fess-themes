// SPDX-License-Identifier: Apache-2.0
// The preview pane: metadata and actions for the selected row at once, and a content
// preview a moment later (previewload.js decides what kind). One preview is loaded at a
// time and a new selection cancels the one before it, because go/ writes a click log and
// re-reads the file from its source. For the same reason the content that has loaded is kept
// until another file is selected: closing and reopening the pane, or a new search that lists
// the file again, shows it again, it does not fetch it again.
//
// Content never runs here: the cached copy goes into a frame sandboxed without scripts or
// the page's origin (as cache.js does), a PDF goes into the browser's own viewer from a
// Blob whose type is pinned and whose first bytes were checked, text is set with
// textContent, and an image is an <img> on the same-origin go/ URL.

import * as api from "./api.js";
import { t, getLocale } from "./i18n.js";
import { formatFileSize, formatDate } from "./format.js";
import { el, clear } from "./dom.js";
import { fileKind, fileIcon, uiIcon } from "./icons.js";
import { displayPath, copyPathOf } from "./paths.js";
import { nameOf } from "./listview.js";
import {
  previewKind, fetchPdfBlob, fetchText, loadThumbnail, createSerial, PreviewError,
} from "./previewload.js";

/** Wait this long after a selection before loading content, so holding an arrow key costs nothing. */
export const CONTENT_DELAY_MS = 250;

const PREF_KEY = "filesearch.preview";

function readPref() {
  try { return window.localStorage.getItem(PREF_KEY) !== "closed"; } catch { return true; }
}
function writePref(open) {
  try { window.localStorage.setItem(PREF_KEY, open ? "open" : "closed"); } catch { /* storage unavailable */ }
}

const isNarrow = () => !!(window.matchMedia && window.matchMedia("(max-width: 899.98px)").matches);

/** `hq` highlight terms for the cache API, from the search response's highlight_params. */
function highlightTerms(ctx) {
  const fromParams = new URLSearchParams(ctx.highlightParams || "").getAll("hq").filter(Boolean);
  if (fromParams.length) return fromParams;
  return ctx.q ? [ctx.q] : [];
}

/** The go/ address of a hit's original, or "#" when its scheme may not be linked. */
const goUrlOf = (doc, ctx) => ctx.buildGoUrl(doc.url_link || doc.url || "", doc.doc_id, ctx.queryId, ctx.index, ctx.requestedTime);

/** Whether the page's CSP (base-uri 'self') lets a <base> point at `url`: only its own origin. */
function isOwnOrigin(url) {
  try {
    const origin = new URL(url).origin;
    return origin !== "null" && origin === window.location.origin;
  } catch { return false; }
}

/**
 * The cached HTML as the frame should get it. The frame inherits the page's CSP, whose
 * base-uri 'self' makes the browser refuse a <base href> on any other origin ("Refused to set
 * the document base URI") and ignore it. Fess puts the document's own address in one
 * (cache.hbs), so every preview logged that error. That href is taken out here, which changes
 * nothing the page shows (it was never applied) and keeps the rest of the tag, such as
 * target. A <base> on the page's own origin is kept, and `url` is added as one when the HTML
 * has none and is on that origin too.
 */
function frameHtml(html, url) {
  let out = html.replace(/<base\b[^>]*>/gi, tag => {
    const kept = tag.replace(/\s+href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i, (attr, dq, sq, bare) => (isOwnOrigin(dq ?? sq ?? bare) ? attr : ""));
    return /^<base\s*\/?>$/i.test(kept) ? "" : kept;
  });
  if (url && !/<base\b/i.test(out) && isOwnOrigin(url)) {
    const safe = url.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const tag = '<base href="' + safe + '">';
    out = /<head\b[^>]*>/i.test(out) ? out.replace(/<head\b[^>]*>/i, m => m + tag) : tag + out;
  }
  return out;
}

/**
 * Every element of a parsed document, those in <template> contents included: DOMParser
 * leaves a declarative shadow root as a template, and the frame attaches it to the page.
 */
function allElements(root, found = []) {
  root.querySelectorAll("*").forEach(node => {
    found.push(node);
    if (node.localName === "template" && node.content) allElements(node.content, found);
  });
  return found;
}

const LINK_ELEMENTS = ["a", "area", "form"];
const DROPPED_ELEMENTS = ["object", "embed", "frame"];

/** The tokens of rel as browsers split them: on ASCII white space, not on all that \s matches. */
const relTokens = node => (node.getAttribute("rel") || "").split(/[\t\n\f\r ]+/).filter(Boolean);

/**
 * Point a link of the cached copy somewhere the frame survives: its blob: document can load no other page, so one
 * followed in place blanks the pane. A link that leaves opens a new tab; its relative address cannot resolve against
 * the blob: URL, so it is resolved against the page's, unless a <base> was kept, which the browser resolves it
 * against (a "#fragment" leaves then too). A link within the page stays, whatever a <base target> says.
 */
function aimLink(node, pageUrl, hasBase) {
  const name = node.hasAttribute("href") ? "href" : "xlink:href";
  const value = node.getAttribute(name);
  if (value === null) return;
  if (!hasBase && /^\s*(#|$)/.test(value)) {
    // An empty address would load the blob: again, which the sandbox refuses; "#" stays in the document.
    if (!value.trim()) node.setAttribute(name, "#");
    node.setAttribute("target", "_self");
    return;
  }
  let url;
  try { url = new URL(value, hasBase ? window.location.href : pageUrl || undefined); } catch { return; }
  if (url.protocol === "javascript:") return;
  if (!hasBase && !/^\s*[a-z][a-z0-9+.-]*:/i.test(value)) node.setAttribute(name, url.href);
  node.setAttribute("target", "_blank");
}

/** The notice cache.hbs puts first names the document's address, which has no place to break: let it wrap. */
function wrapNotice(doc) {
  const notice = doc.body?.querySelector(":scope > div:first-child > div:first-child");
  const style = notice?.getAttribute("style") || "";
  if (notice && !/overflow-wrap/i.test(style)) notice.setAttribute("style", style + ";overflow-wrap:anywhere");
}

/** One pass of lockHtml over a parsed copy of the document. */
function rewriteLocked(html, pageUrl) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const hasBase = !!doc.querySelector("base[href]");
  wrapNotice(doc);
  allElements(doc).forEach(node => {
    if (node.localName === "iframe") node.setAttribute("sandbox", "");
    else if (DROPPED_ELEMENTS.includes(node.localName)) node.remove();
    else if (LINK_ELEMENTS.includes(node.localName)) {
      const tokens = relTokens(node).filter(token => token.toLowerCase() !== "opener");
      ["noopener", "noreferrer"].forEach(token => {
        if (!tokens.some(existing => existing.toLowerCase() === token)) tokens.push(token);
      });
      node.setAttribute("rel", tokens.join(" "));
      if (node.localName !== "form") aimLink(node, pageUrl, hasBase);
    }
  });
  return (doc.doctype ? "<!DOCTYPE " + doc.doctype.name + ">" : "") + doc.documentElement.outerHTML;
}

/** Whether the document is still locked when it is parsed again, as the frame parses it. */
function isLocked(html) {
  return allElements(new DOMParser().parseFromString(html, "text/html")).every(node => {
    if (node.localName === "iframe") return node.getAttribute("sandbox") === "";
    if (DROPPED_ELEMENTS.includes(node.localName)) return false;
    if (!LINK_ELEMENTS.includes(node.localName)) return true;
    const rel = relTokens(node).map(token => token.toLowerCase());
    return rel.includes("noopener") && rel.includes("noreferrer") && !rel.includes("opener");
  });
}

/**
 * The cached HTML with its links closed and aimed (aimLink) and its nested frames locked. The preview frame lets
 * popups escape its sandbox (allow-popups-to-escape-sandbox), so a cached
 * <a target="_blank" rel="opener"> would open an unsandboxed window that keeps a reference to
 * the page: every a/area/form gets rel="noopener noreferrer" (an "opener" token is replaced,
 * others such as nofollow are kept; SVG anchors are included). A frame inside the cached page
 * inherits this frame's sandbox, popup escape included, and loads a document that cannot be
 * rewritten here, so nested iframes get an empty sandbox and object, embed and frame elements
 * are removed (as cache.js does). <template> contents are treated the same (allElements). The
 * HTML is parsed into a detached document: nothing is inserted into the page and nothing is
 * loaded or run. Serialised markup can parse differently from the tree it came from, so the
 * result is checked and rewritten again; after three passes it is not shown at all.
 */
function lockHtml(html, pageUrl) {
  let out = html;
  for (let pass = 0; pass < 3; pass++) {
    out = rewriteLocked(out, pageUrl);
    if (isLocked(out)) return out;
  }
  throw new Error("the cached document cannot be shown safely");
}

export function createPreview({ workspace, root }) {
  const q = sel => root.querySelector(sel);
  const body = q("#fs-preview-body");
  const empty = q("#fs-preview-empty");
  const stage = q("#fs-pv-stage");
  const meta = q("#fs-pv-meta");
  const actions = q("#fs-pv-actions");
  const nameEl = q("#fs-pv-name");
  const pathEl = q("#fs-pv-path");
  const iconEl = q("#fs-pv-icon");
  const closeBtn = q("#fs-preview-close");

  const serial = createSerial();
  let timer = null;
  let cancelThumb = null;
  let blobUrl = null;
  let current = null;       // { doc, ctx }
  let loaded = null;        // { doc, result }: the content last drawn, so reopening the pane need not fetch it again
  let pending = null;       // doc_id of the file whose content is being fetched
  let widePref = readPref();
  let sheetOpen = false;

  function revoke() {
    if (blobUrl) { URL.revokeObjectURL(blobUrl); blobUrl = null; }
  }

  function applyOpenState() {
    if (workspace) {
      workspace.dataset.preview = widePref ? "open" : "closed";
      workspace.dataset.sheet = sheetOpen ? "open" : "closed";
    }
    if (root) root.dataset.hasDoc = current ? "1" : "0";
    if (body) body.hidden = !current;
    if (empty) empty.hidden = !!current;
  }

  /** Whether the pane is on screen now (wide: preference; narrow: the sheet). */
  function visible() {
    return isNarrow() ? sheetOpen : widePref;
  }

  function message(text, className = "") {
    clear(stage);
    stage.appendChild(el("p", { className: "fs-pv-msg " + className, text, attrs: { role: "status" } }));
  }

  function hero(kind) {
    const wrap = el("div", { className: "fs-pv-hero" });
    wrap.appendChild(fileIcon(kind));
    return wrap;
  }

  function fillMeta(doc, ctx) {
    clear(meta);
    const add = (label, value) => {
      if (value == null || value === "") return;
      meta.appendChild(el("dt", { text: label }));
      meta.appendChild(el("dd", { text: String(value) }));
    };
    const kind = fileKind(doc);
    add(t("fs.meta_path"), displayPath(doc.url || doc.url_link));
    add(t("fs.meta_modified"), formatDate(doc.last_modified || doc.timestamp));
    add(t("fs.meta_size"), formatFileSize(doc.content_length, getLocale()));
    add(t("fs.meta_type"), t("fs.kind_" + kind) + (doc.mimetype ? " (" + doc.mimetype + ")" : ""));
    add(t("fs.meta_indexed"), formatDate(doc.created));
    if (ctx.features && ctx.features.search_log_enabled && Number(doc.click_count) > 0) {
      add(t("fs.meta_views"), Number(doc.click_count).toLocaleString());
    }
  }

  function fillActions(doc, ctx) {
    clear(actions);
    const url = doc.url_link || doc.url || "";
    const goHref = goUrlOf(doc, ctx);
    const open = el("a", { className: "btn btn-primary btn-sm", attrs: { href: goHref } });
    if (goHref !== "#") { open.setAttribute("target", "_blank"); open.setAttribute("rel", "noopener"); }
    open.appendChild(uiIcon("external"));
    open.appendChild(el("span", { text: t("fs.open_original") }));
    actions.appendChild(open);

    const copy = el("button", { className: "btn btn-light btn-sm", attrs: { type: "button" } });
    copy.appendChild(uiIcon("copy"));
    copy.appendChild(el("span", { text: t("fs.copy_path") }));
    copy.addEventListener("click", () => ctx.actions.copyPath(copyPathOf(doc.url || url), copy));
    actions.appendChild(copy);

    const folder = el("button", { className: "btn btn-light btn-sm", attrs: { type: "button" } });
    folder.appendChild(uiIcon("up"));
    folder.appendChild(el("span", { text: t("fs.show_in_folder") }));
    folder.addEventListener("click", () => ctx.actions.showInFolder(doc));
    actions.appendChild(folder);

    if (doc.has_cache === true || doc.has_cache === "true") {
      const hq = highlightTerms(ctx).map(v => "&hq=" + encodeURIComponent(v)).join("");
      const cached = el("a", {
        className: "btn btn-light btn-sm",
        attrs: { href: "cache/?docId=" + encodeURIComponent(doc.doc_id || "") + hq, target: "_blank", rel: "noopener" },
      });
      cached.appendChild(uiIcon("clock"));
      cached.appendChild(el("span", { text: t("result.cache") }));
      actions.appendChild(cached);
    }
  }

  // ── content ──

  function showThumbnail(doc, ctx, kind) {
    clear(stage);
    stage.appendChild(hero(kind));
    if (ctx.features && ctx.features.thumbnail_enabled && doc.thumbnail && doc.doc_id) {
      const img = el("img", { className: "fs-pv-thumb", attrs: { alt: "" } });
      cancelThumb = loadThumbnail(img, "thumbnail/?docId=" + encodeURIComponent(doc.doc_id) + "&queryId=" + encodeURIComponent(ctx.queryId || ""), {
        onGiveUp: () => img.remove(),
      });
      img.addEventListener("load", () => { const h = stage.querySelector(".fs-pv-hero"); if (h) h.hidden = true; });
      stage.appendChild(img);
    }
  }

  function frame({ src, sandbox, title }) {
    const f = el("iframe", { className: "fs-pv-frame", attrs: { title, referrerpolicy: "no-referrer" } });
    if (sandbox != null) f.setAttribute("sandbox", sandbox);
    f.setAttribute("src", src);
    return f;
  }

  async function loadContent(doc, ctx, decision, signal) {
    const goHref = goUrlOf(doc, ctx);
    if (decision.kind === "cache") {
      const hq = highlightTerms(ctx);
      const env = await api.get("/cache/" + encodeURIComponent(doc.doc_id), hq.length ? { hq } : undefined, { signal });
      const html = lockHtml(frameHtml(env.content || "", env.url || ""), env.url || "");
      // UTF-8 whatever the document was: a Blob made from a string is encoded that way.
      return { type: "cache", blob: new Blob([html], { type: "text/html;charset=utf-8" }) };
    }
    if (decision.kind === "pdf") return { type: "pdf", blob: await fetchPdfBlob(goHref, signal) };
    if (decision.kind === "text") return { type: "text", ...(await fetchText(goHref, signal)) };
    return { type: "image", src: goHref };
  }

  function renderContent(result, doc) {
    clear(stage);
    if (result.type === "cache") {
      revoke();
      blobUrl = URL.createObjectURL(result.blob);
      // No allow-scripts and no allow-same-origin: crawled HTML is untrusted.
      stage.appendChild(frame({ src: blobUrl, sandbox: "allow-popups allow-popups-to-escape-sandbox", title: t("fs.preview_title") }));
    } else if (result.type === "pdf") {
      revoke();
      blobUrl = URL.createObjectURL(result.blob);
      // The browser's PDF viewer needs an unsandboxed frame; the Blob's type is pinned to
      // application/pdf and its first bytes were verified, so it is never read as HTML.
      stage.appendChild(frame({ src: blobUrl, sandbox: null, title: t("fs.preview_title") }));
    } else if (result.type === "text") {
      stage.appendChild(el("pre", { className: "fs-pv-text", text: result.text, attrs: { tabindex: "0" } }));
      if (result.truncated) stage.appendChild(el("p", { className: "fs-pv-note", text: t("fs.preview_truncated") }));
    } else {
      // One element per load: put back as it is, it does not request the image again.
      if (!result.img) {
        result.img = el("img", { className: "fs-pv-image", attrs: { alt: nameOf(doc), src: result.src } });
        result.img.addEventListener("error", () => {
          if (loaded && loaded.result === result) loaded = null;
          message(t("fs.preview_failed"), "is-error");
        });
      }
      stage.appendChild(result.img);
    }
  }

  function showLoading() {
    stage.appendChild(el("p", { className: "fs-pv-msg is-loading", text: t("fs.preview_loading"), attrs: { role: "status" } }));
  }

  function startContent(doc, ctx) {
    let decision = previewKind(doc);
    // Only the cached copy is not read from go/: a fetch of "#" would read this page's own HTML.
    if (decision.kind !== "none" && decision.kind !== "cache" && goUrlOf(doc, ctx) === "#") decision = { kind: "none" };
    if (decision.kind === "none") {
      const note = el("p", { className: "fs-pv-msg", text: decision.reason === "too_large" ? t("fs.preview_too_large") : t("fs.preview_none"), attrs: { role: "status" } });
      stage.appendChild(note);
      return;
    }
    showLoading();
    pending = doc.doc_id;
    serial.run(signal => loadContent(doc, ctx, decision, signal)).then(
      out => {
        if (out.stale) return;
        pending = null;
        if (cancelThumb) { cancelThumb(); cancelThumb = null; }
        renderContent(out.value, doc);
        loaded = { doc, result: out.value };
      },
      err => {
        pending = null;
        const loading = stage.querySelector(".fs-pv-msg.is-loading");
        if (loading) loading.remove();
        if (err && err.name === "AbortError") return;
        const tooBig = err instanceof PreviewError && err.code === "too_large";
        const none = err instanceof PreviewError && err.code === "not_pdf";
        stage.appendChild(el("p", {
          className: "fs-pv-msg is-error",
          text: tooBig ? t("fs.preview_too_large") : none ? t("fs.preview_none") : t("fs.preview_failed"),
          attrs: { role: "status" },
        }));
      }
    );
  }

  function render(doc, ctx) {
    const kind = fileKind(doc);
    clear(iconEl);
    iconEl.appendChild(fileIcon(kind));
    nameEl.textContent = nameOf(doc);
    pathEl.textContent = displayPath(doc.url || doc.url_link);
    fillActions(doc, ctx);
    fillMeta(doc, ctx);
    // A fetch under way for this file runs on: a second one would be click-logged too.
    const fetching = pending !== null && pending === doc.doc_id;
    if (fetching) { clearTimeout(timer); cancelThumbnail(); } else cancelWork();
    revoke();
    if (loaded && loaded.doc.doc_id !== doc.doc_id) loaded = null;
    if (loaded) {
      // Reopened on the row it was showing: go/ would be fetched, and click-logged, a second time.
      renderContent(loaded.result, doc);
      return;
    }
    showThumbnail(doc, ctx, kind);
    if (fetching) { showLoading(); return; }
    // Metadata is on screen now; the content waits until the selection has settled.
    timer = setTimeout(() => startContent(doc, ctx), CONTENT_DELAY_MS);
  }

  if (closeBtn) closeBtn.addEventListener("click", () => closePane());

  function closePane() {
    if (isNarrow()) sheetOpen = false; else { widePref = false; writePref(false); }
    cancelWork();
    applyOpenState();
  }

  function cancelThumbnail() {
    if (cancelThumb) { cancelThumb(); cancelThumb = null; }
  }

  function cancelWork() {
    clearTimeout(timer);
    serial.cancel();
    pending = null;
    cancelThumbnail();
  }

  applyOpenState();

  return {
    /**
     * Show a document. `reveal` opens the sheet on a narrow screen (a click or Space, not
     * an arrow key); the content is loaded only while the pane is actually on screen.
     */
    show(doc, ctx, { reveal = false } = {}) {
      current = { doc, ctx };
      if (reveal && isNarrow()) sheetOpen = true;
      applyOpenState();
      if (visible()) render(doc, ctx);
      else if (pending !== doc.doc_id) cancelWork();
    },
    /** Space: show or hide the pane. */
    toggle() {
      if (isNarrow()) sheetOpen = !sheetOpen && !!current;
      else { widePref = !widePref; writePref(widePref); }
      applyOpenState();
      if (visible() && current) render(current.doc, current.ctx); else cancelWork();
    },
    /** Esc: close the sheet (narrow) or the pane (wide). Returns true when something closed. */
    close() {
      if (!visible()) return false;
      closePane();
      return true;
    },
    /**
     * Forget the selection (a new result page without it). With `keepContent` a search is only
     * starting and may list the file again: what has loaded, or is being fetched, stays.
     */
    clear({ keepContent = false } = {}) {
      current = null;
      sheetOpen = false;
      if (keepContent) {
        clearTimeout(timer);
        cancelThumbnail();
      } else {
        loaded = null;
        cancelWork();
      }
      revoke();
      applyOpenState();
    },
    isOpen: () => visible(),
    hasDoc: () => !!current,
    currentDoc: () => (current ? current.doc : null),
    /** For tests and the layout toggle button. */
    setWideOpen(open) { widePref = !!open; writePref(widePref); applyOpenState(); },
  };
}
