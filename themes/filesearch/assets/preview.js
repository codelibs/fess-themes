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
import { resolveRelativeUrls } from "./cache.js";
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

/** cache.hbs puts a notice first that names the document's address, which has no place to break: let it wrap. */
const NOTICE_STYLE = "<style>body > div:first-child > div:first-child { overflow-wrap: anywhere }</style>";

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

  function frame({ src, srcdoc, sandbox, title }) {
    const f = el("iframe", { className: "fs-pv-frame", attrs: { title, referrerpolicy: "no-referrer" } });
    if (sandbox != null) f.setAttribute("sandbox", sandbox);
    if (srcdoc != null) f.setAttribute("srcdoc", srcdoc);
    else f.setAttribute("src", src);
    return f;
  }

  async function loadContent(doc, ctx, decision, signal) {
    const goHref = goUrlOf(doc, ctx);
    if (decision.kind === "cache") {
      const hq = highlightTerms(ctx);
      const env = await api.get("/cache/" + encodeURIComponent(doc.doc_id), hq.length ? { hq } : undefined, { signal });
      // As the cache view shows it: links closed and aimed, nested frames locked, no referrer, and relative
      // URLs resolved against the document's address. It throws when the copy cannot be shown safely.
      return { type: "cache", html: resolveRelativeUrls(NOTICE_STYLE + (env.content || ""), env.url || null) };
    }
    if (decision.kind === "pdf") return { type: "pdf", blob: await fetchPdfBlob(goHref, signal) };
    if (decision.kind === "text") return { type: "text", ...(await fetchText(goHref, signal)) };
    return { type: "image", src: goHref };
  }

  function renderContent(result, doc) {
    clear(stage);
    if (result.type === "cache") {
      revoke();
      // No allow-scripts and no allow-same-origin: crawled HTML is untrusted. srcdoc, not a blob: URL,
      // for the reasons given in cache.js.
      stage.appendChild(frame({ srcdoc: result.html, sandbox: "allow-popups allow-popups-to-escape-sandbox", title: t("fs.preview_title") }));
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
        // The pane is only hidden: keep nothing of the file in it.
        [iconEl, nameEl, pathEl, actions, meta, stage].forEach(node => clear(node));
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
