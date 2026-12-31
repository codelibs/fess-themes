import * as api from "./api.js";
import * as i18n from "./i18n.js";
import { t } from "./i18n.js";
import { sanitizeAdminHtml } from "./format.js";
import * as auth from "./auth.js";
import * as search from "./search.js";
import * as chat from "./chat.js";
import * as router from "./router.js";
import * as errorView from "./error.js";
import * as profile from "./profile.js";
import * as help from "./help.js";
import * as advance from "./advance.js";
import * as cache from "./cache.js";

/** Show one SPA view section and hide the rest. H.2: focus management on route change. */
function showView(id) {
  // A search still on its way belongs to the results view: its answer must not land on another one.
  if (id !== "results-view") search.cancelSearch();
  const viewIds = ["home-view", "results-view", "advance-view", "error-view", "profile-view", "help-view", "chat-view", "cache-view"];
  for (const vid of viewIds) {
    const el = document.getElementById(vid);
    if (!el) continue;
    if (vid === id) {
      el.removeAttribute("hidden");
      // H.2: move keyboard focus to the first heading or the section root so
      // screen readers announce the new view after a client-side navigation.
      const heading = el.querySelector("h1, h2, h3");
      const target = heading || el;
      if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
      // Defer focus so the element is visible before receiving focus. A dialog the view has opened
      // meanwhile (the login the profile asks for) keeps it.
      Promise.resolve().then(() => {
        if (!document.querySelector(".modal.show")) target.focus({ preventScroll: true });
      });
    } else {
      el.setAttribute("hidden", "");
      // The profile view is rebuilt on every visit. Drop its password form when leaving it,
      // so no password field stays in the page for a password manager to treat it as a
      // login page and offer saved credentials in the search boxes.
      if (vid === "profile-view") el.replaceChildren();
    }
  }
  // JSP parity: home (index.jsp) shows an empty navbar-brand; other views show the logo.
  setBrandVisible(id !== "home-view");
  // JSP parity (REFERENCE §HEADER): the shared header (header.jsp) is identical on
  // every view including home — brand logo + search box are always shown. The only
  // exception is the chat page, where setSearchFormVisible(false) hides the search
  // box. So no per-view brand/advanced toggling is done here.
}

/**
 * WCAG 2.4.2: name the page in the tab title. The search route sets its own title (search.js
 * runSearch); every other view passes the name it shows, in the same "{0} - Fess" shape,
 * or nothing for the site title.
 *
 * @param {string} [name]
 */
function setPageTitle(name) {
  document.title = name ? t("page.search_title", [name]) : t("page.title");
}

/** Render the error view and title the page with the error it shows ("Page Not Found." ...). */
function attachErrorView() {
  errorView.attach();
  const heading = document.querySelector("#error-view .error-title");
  setPageTitle(heading ? heading.textContent : "");
}

/** Toggle the header search form visibility (hides the whole input-group wrapper). */
function setSearchFormVisible(visible) {
  const wrap = document.getElementById("search-bar");
  if (!wrap) return;
  wrap.hidden = !visible;
}

/** Toggle the header brand logo. JSP parity: home (index.jsp) has an empty
 *  navbar-brand; all other views show the logo. d-inline-flex is !important so
 *  swap it with d-none rather than relying on the hidden attribute. */
function setBrandVisible(visible) {
  const brand = document.getElementById("brand-link");
  if (!brand) return;
  if (visible) {
    brand.classList.remove("d-none");
    brand.classList.add("d-inline-flex");
  } else {
    brand.classList.remove("d-inline-flex");
    brand.classList.add("d-none");
  }
}

/**
 * Render EOL / development-mode warning indicators in #warning-indicators.
 * Called once after api.init() so getConfig() is populated.
 * D.5: EOL uses fa-times-circle text-danger with Bootstrap Tooltip and optional link.
 * D.6: Dev-mode uses fa-exclamation-triangle text-warning with Bootstrap Tooltip and optional link.
 */
function renderWarnings() {
  const nav = document.getElementById("header-nav");
  if (!nav) return;
  // Remove any previously-rendered warning li entries.
  nav.querySelectorAll("li.nav-item.warning-indicator").forEach(el => el.remove());
  const features = api.getConfig()?.features || {};

  // header.jsp parity: warnings are li.nav-item > a.nav-link.active > i at the
  // start of ul.nav.navbar-nav, with a tooltip on the li.
  function buildWarning(iconClass, tooltipText, link) {
    const li = document.createElement("li");
    li.className = "nav-item warning-indicator";
    li.setAttribute("data-bs-toggle", "tooltip");
    li.setAttribute("data-bs-placement", "left");
    li.setAttribute("title", tooltipText);
    const a = document.createElement("a");
    a.className = "nav-link active";
    if (link) { a.href = link; a.target = "_blank"; a.rel = "noopener noreferrer"; }
    else { a.href = "#"; }
    a.setAttribute("aria-label", tooltipText);
    const icon = document.createElement("i");
    icon.className = iconClass;
    icon.setAttribute("aria-hidden", "true");
    a.appendChild(icon);
    li.appendChild(a);
    if (window.bootstrap?.Tooltip) new window.bootstrap.Tooltip(li);
    return li;
  }

  const first = nav.firstChild;
  // D.5: EOL warning
  if (features.eoled) {
    nav.insertBefore(buildWarning("fas fa-times-circle text-danger", t("labels.eol_error"), features.eol_link), first);
  }
  // D.6: Development mode warning
  if (features.development_mode) {
    nav.insertBefore(buildWarning("fa fa-exclamation-triangle text-warning", t("labels.development_mode_warning"), features.installation_link), first);
  }
}

/**
 * Render notification banners in the #home-notification, #results-notification,
 * and #advance-notification slots from api config notifications.
 *
 * Notification HTML is written by an administrator and is sanitized through
 * sanitizeAdminHtml from format.js before being appended — no raw innerHTML on live DOM nodes.
 * Slots with empty or absent notification values are hidden with d-none.
 *
 * Called once after api.init() so getConfig() is populated.
 */
function renderNotifications() {
  const cfg = api.getConfig() || {};
  const notifications = cfg.notifications || {};

  /** @param {string} elId - banner element id */
  /** @param {string} html - notification HTML from config */
  function applyNotification(elId, html) {
    const el = document.getElementById(elId);
    if (!el) return;
    while (el.firstChild) el.removeChild(el.firstChild);
    if (!html || typeof html !== "string" || html.trim() === "") {
      el.classList.add("d-none");
      return;
    }
    el.classList.remove("d-none");
    el.appendChild(sanitizeAdminHtml(html));
  }

  applyNotification("home-notification", notifications.search_top || "");
  applyNotification("results-notification", notifications.search_top || "");
  applyNotification("advance-notification", notifications.advance_search || "");
}

/**
 * Render a message into the #home-flash aria-live region (parity with index.jsp:123-130
 * <la:info> / <la:errors> blocks). Accepts a plain text or sanitized HTML string.
 * Call with null/empty to hide the region.
 *
 * @param {string|null} message - text to show (null/empty = hide)
 * @param {"info"|"danger"} [level] - Bootstrap alert variant (default "info")
 */
export function renderHomeFlash(message, level = "info") {
  const el = document.getElementById("home-flash");
  if (!el) return;
  while (el.firstChild) el.removeChild(el.firstChild);
  if (!message || (typeof message === "string" && !message.trim())) {
    el.classList.add("d-none");
    return;
  }
  el.className = "alert alert-" + level + " mb-2";
  el.classList.remove("d-none");
  el.appendChild(document.createTextNode(message));
}

// Counts the changes of the signed-in user (see dropUserData).
let userChanges = 0;

/**
 * Take the previous user's data off the page, after a logout, a session that ended or another user
 * taking over. The page is never reloaded and a view is only hidden, so what it holds would stay
 * readable in the developer tools. The chat drops its own (chat.reset()), auth.js the user menu.
 *
 * @param {string} [keepViewId] - a view to leave as it is
 */
function dropUserData(keepViewId) {
  userChanges++;
  // The config held is the previous user's, and fetching the next one may fail: empty what names
  // their labels and defaults before anything is built from it again.
  const config = api.getConfig();
  if (config) Object.assign(config, { label_options: [], default_label_values: [], default_sort: "" });
  search.dropUserData();
  // Each of these is built again when it is next shown.
  for (const id of ["home-popular-words", "advance-view", "profile-view", "cache-view"]) {
    if (id !== keepViewId) document.getElementById(id)?.replaceChildren();
  }
  // The "Advanced" links carried what was in the search boxes.
  updateAdvanceLinks();
}

/**
 * Fetch popular words from /api/v2/popular-words and render them in #home-popular-words.
 * Delegates to the shared renderPopularWords renderer (parity-r3 A7): first 3 always
 * visible, index ≥ 3 carry d-sm-inline-block; no hard slice-to-5.
 */
async function renderHomePopularWords() {
  const askedAt = userChanges;
  const host = document.getElementById("home-popular-words");
  if (!host) return;
  // features.popular_word is false when the server disables popular words, and
  // /popular-words then answers 400 — skip the request.
  if (!api.getConfig()?.features?.popular_word) return;
  try {
    const data = await api.get("/popular-words");
    // The words depend on the user's roles: drop an answer asked for before the user changed.
    if (askedAt !== userChanges) return;
    const words = data?.popular_words || data?.words || [];
    search.renderPopularWords(words, host);
  } catch { /* popular words are optional — fail silently */ }
}

/** Attach the home view search form submit handler and render popular words. */
function attachHomeView() {
  const form = document.getElementById("home-search-form");
  if (form && !form.dataset.attached) {
    form.dataset.attached = "1";
    form.addEventListener("submit", ev => {
      ev.preventDefault();
      const input = document.getElementById("contentQuery");
      const rawQ = input ? input.value.trim() : "";
      if (rawQ) {
        // Build a base-params object carrying the shared drawer's sort / num / lang
        // selections so options set on the home view before searching are applied.
        // q is intentionally omitted here — submitQuery() applies the
        // parseQuery → toFessQuery translation and sets q on the params itself,
        // ensuring `repo:foo bar` is translated identically on home and header.
        const base = new URLSearchParams();
        const sortSel = document.getElementById("sortSearchOption");
        if (sortSel && sortSel.value) base.set("sort", sortSel.value);
        const numSel = document.getElementById("numSearchOption");
        if (numSel && numSel.value) base.set("num", numSel.value);
        const langSel = document.getElementById("langSearchOption");
        if (langSel) Array.from(langSel.selectedOptions).map(o => o.value).filter(Boolean).forEach(v => base.append("lang", v));
        search.submitQuery(rawQ, base);
      }
    });
  }
  // Apply i18n placeholder manually (data-i18n-placeholder is applied by i18n.js
  // on load, but the element may not have existed at that point).
  const input = document.getElementById("contentQuery");
  if (input && !input.placeholder) {
    input.placeholder = t("search.placeholder");
  }
  // Apply button text
  const btn = document.querySelector("#home-search-form [data-i18n='search.button']");
  if (btn && !btn.textContent.trim()) {
    btn.textContent = t("search.button");
  }
  // Autofocus the search box when the home view is revealed (parity with index.jsp).
  // Deferred so it wins over showView()'s heading focus.
  if (input) { Promise.resolve().then(() => input.focus()); }
  // #1 (parity index.jsp:135-137): attach the shared suggest dropdown to the home
  // search box, forwarding the selected home languages as the suggest lang filter.
  const homeSuggest = document.getElementById("home-suggest-dropdown");
  if (input && homeSuggest && !input.dataset.suggestAttached) {
    input.dataset.suggestAttached = "1";
    search.attachSuggest(input, homeSuggest, {
      // submitOnSelect: true — clicking a suggestion on the home page submits the search
      // form immediately, matching default-JSP suggestor.js and results-page header behavior.
      submitOnSelect: true,
      get lang() {
        // Home and results share the single #searchOptions drawer (JSP parity),
        // so the suggest lang filter reads the drawer's #langSearchOption select.
        const sel = document.getElementById("langSearchOption");
        return sel ? Array.from(sel.selectedOptions).map(o => o.value).filter(v => v !== "") : [];
      }
    });
  }
  // The home options Clear button is the shared drawer #searchOptionsClearButton,
  // wired in search.js attach(); no separate home clear handler is needed.
  // #A (parity index.jsp:123-130): surface a query-param-driven flash message on the
  // home view (e.g. an auth redirect that appends ?error=login_required). Only keys on
  // the explicit allowlist below are rendered, so an attacker cannot reflect arbitrary
  // text into the alert via the query string (phishing primitive); the text itself is
  // resolved through the flash.* i18n bundle, never the raw query value.
  // home-flash-query-message
  const ALLOWED_FLASH_KEYS = new Set(["login_required", "session_expired"]);
  const flashParams = new URLSearchParams(location.search);
  const errKey = flashParams.get("error");
  const msgKey = flashParams.get("msg");
  if (errKey && ALLOWED_FLASH_KEYS.has(errKey)) {
    renderHomeFlash(t("flash." + errKey), "danger");
  } else if (msgKey && ALLOWED_FLASH_KEYS.has(msgKey)) {
    renderHomeFlash(t("flash." + msgKey), "info");
  } else {
    renderHomeFlash(null);
  }
  renderHomePopularWords();
}

/**
 * D.8: Render footer copyright via safe DOM construction (no innerHTML / no sanitizer needed
 * because every node is constructed directly — no user-supplied strings are rendered as HTML).
 * The release year and org name come from i18n keys so they can be updated without code changes.
 */
function renderFooterCopyright() {
  const el = document.getElementById("footer-copyright");
  if (!el) return;
  while (el.firstChild) el.removeChild(el.firstChild);

  // Use a NUL sentinel as a placeholder for the org name so we can split the
  // translated template into text segments and insert the <a> link in the middle.
  const year = t("footer.copyright_year");
  const org = t("footer.copyright_org");
  const SENTINEL = "\x00";
  const rendered = t("footer.copyright", [year, SENTINEL]);
  const parts = rendered.split(SENTINEL);

  el.appendChild(document.createTextNode(parts[0] || ""));

  const a = document.createElement("a");
  a.href = "https://github.com/codelibs";
  a.rel = "noopener noreferrer";
  a.target = "_blank";
  a.textContent = org;
  el.appendChild(a);

  el.appendChild(document.createTextNode(parts[1] || ""));
}

/**
 * D.4: Show the Chat nav link only while rag_chat_enabled is true. The flag depends on the
 * user (rag.chat.permissions), so it is applied again after a login or logout.
 */
function renderChatNavLink() {
  const features = api.getConfig()?.features || {};
  // The chat nav entry is the li.nav-item#chat-nav-item in markup (header.jsp
  // parity). Show or hide it through the hidden attribute on the li wrapper.
  const item = document.getElementById("chat-nav-item");
  if (item) item.hidden = !features.rag_chat_enabled;
}

/**
 * Without RAG the Ask panel of the results page does nothing: hide its toggle and the panel and give
 * the results its column. Applied again after a login or logout, like the nav link.
 */
function renderAskPanel() {
  const enabled = !!api.getConfig()?.features?.rag_chat_enabled;
  const askToggle = document.getElementById("ask-toggle");
  if (askToggle) askToggle.hidden = !enabled;
  const askPanel = document.getElementById("ask-panel");
  if (askPanel) askPanel.hidden = !enabled;
  // A panel the user closed with its button stays closed when it comes back.
  const closed = askToggle?.getAttribute("aria-pressed") === "false";
  document.getElementById("app-shell")?.classList.toggle("ask-collapsed", !enabled || closed);
}

/**
 * The panel counts as open as soon as the results are shown, so its field is built then: building it on
 * the first press of the header button, which closes the panel, left it without one until the second.
 * A no-op while the panel is built.
 */
function mountAskPanel() {
  if (api.getConfig()?.features?.rag_chat_enabled) chat.attachAskPanel(() => search.getSearchContext());
}

/**
 * #F (parity header.jsp:83-89): on the chat route, turn the chat nav link into a
 * "Search" link (href "./", fa-search). On any other route restore the chat label.
 * header-search-link
 */
function setChatNavSearchMode(onChat) {
  const link = document.getElementById("chat-nav-link");
  if (!link) return;
  // data-i18n lives on an inner <span> (not the <a>) so i18n.js's textContent
  // reset keeps the leading icon. Mirror header.jsp: fa-robot for the chat link,
  // fa-search for the "Search" link shown while on the chat route.
  link.removeAttribute("data-i18n");
  while (link.firstChild) link.removeChild(link.firstChild);
  const icon = document.createElement("i");
  icon.setAttribute("aria-hidden", "true");
  const span = document.createElement("span");
  if (onChat) {
    link.href = "./";
    icon.className = "fa fa-fw fa-search";
    span.setAttribute("data-i18n", "nav.search");
    span.textContent = t("nav.search");
  } else {
    link.href = "chat";
    icon.className = "fa fa-fw fa-robot";
    span.setAttribute("data-i18n", "nav.chat_ai_mode");
    span.textContent = t("nav.chat_ai_mode");
  }
  link.appendChild(icon);
  link.appendChild(document.createTextNode(" "));
  link.appendChild(span);
}

// GAP A: The new header is position:sticky (.app-header), so no body padding offset is needed.
// We update the --header-h CSS custom property to match the live rendered height so that
// sticky-positioned children (facet-rail, ask-panel, etc.) use the correct top offset.
function syncHeaderOffset() {
  const header = document.querySelector(".app-header");
  if (!header) return;
  document.documentElement.style.setProperty("--header-h", header.offsetHeight + "px");
}

/** Attach back-to-top button behaviour. */
function attachBackToTop() {
  const btn = document.getElementById("back-to-top");
  if (!btn) return;
  window.addEventListener("scroll", () => {
    btn.classList.toggle("is-hidden", window.scrollY <= 200);
  });
  btn.addEventListener("click", () => {
    window.scrollTo({ top: 0, behavior: "smooth" });
  });
}

/** Returns true when the current URL contains a non-empty q= parameter. */
function hasSearchQuery() {
  return new URLSearchParams(location.search).get("q")?.trim().length > 0;
}

/**
 * Forward the current search state to the "Advanced" links so navigating to
 * /advance carries q, num, sort, lang, and fields.label from the current view.
 * advance.js consumes these to pre-seed the form (parity-r3 A8).
 *
 * The query is taken from whichever search box is populated (header or home),
 * falling back to the current URL's q= param.
 */
function updateAdvanceLinks() {
  const headerVal = (document.getElementById("query-input") || {}).value;
  const homeVal = (document.getElementById("contentQuery") || {}).value;
  const urlParams = new URLSearchParams(location.search);
  const urlQ = urlParams.get("q") || "";
  const q = (headerVal || homeVal || urlQ || "").trim();
  // Build paging/state params from URL (populated by runFromUrl on results view).
  const advParams = new URLSearchParams();
  if (q) advParams.set("q", q);
  // num / sort — forward if present and non-empty in URL
  const num = urlParams.get("num");
  if (num) advParams.set("num", num);
  const sort = urlParams.get("sort");
  if (sort) advParams.set("sort", sort);
  // lang — multi-valued; forward all
  urlParams.getAll("lang").filter(v => v !== "").forEach(v => advParams.append("lang", v));
  // fields.label — multi-valued; forward all
  urlParams.getAll("fields.label").filter(v => v !== "").forEach(v => advParams.append("fields.label", v));

  const qs = advParams.toString();
  const href = "search/advance" + (qs ? "?" + qs : "");
  document.querySelectorAll('a[href^="search/advance"]').forEach(a => {
    a.setAttribute("href", href);
  });
}

/** Wire input/route hooks so the Advanced links stay in sync with the query. */
function attachAdvanceLinkSync() {
  for (const id of ["query-input", "contentQuery"]) {
    const el = document.getElementById(id);
    if (el && !el.dataset.advLinkSync) {
      el.dataset.advLinkSync = "1";
      el.addEventListener("input", updateAdvanceLinks);
    }
  }
  // Refresh on every route change so a freshly shown view reflects the query.
  document.addEventListener("fess:route:change", updateAdvanceLinks);
  updateAdvanceLinks();
}

/* ============================================================ THEME TOGGLE
 *
 * Dark-first. The persisted preference is read from localStorage and applied to
 * <html data-theme>. The static markup defaults to data-theme="dark" so dark
 * users get no flash; only a stored "light" preference flips it after boot.
 */
const THEME_KEY = "codesearch.theme";

function applyTheme(theme) {
  const t = theme === "light" ? "light" : "dark";
  document.documentElement.dataset.theme = t;
  const btn = document.getElementById("theme-toggle");
  if (btn) btn.setAttribute("aria-pressed", String(t === "light"));
}

function attachThemeToggle() {
  // Apply the stored preference (default dark). localStorage may throw in some
  // privacy modes, so guard the read.
  let stored = null;
  try { stored = localStorage.getItem(THEME_KEY); } catch { /* ignore */ }
  applyTheme(stored === "light" ? "light" : "dark");

  const btn = document.getElementById("theme-toggle");
  if (!btn) return;
  btn.addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
    applyTheme(next);
    try { localStorage.setItem(THEME_KEY, next); } catch { /* ignore */ }
  });
}

/* ====================================================== SHELL INTERACTIONS
 *
 * Task-2 wiring that the reused search.js no longer provides because the header
 * search box is #query-input (not #search-form/#query). Tasks 4/6 will own the
 * real search/ask behaviour; these are minimal so the shell is usable and boots
 * without errors.
 */
function attachShell() {
  // NOTE: the header search box (#search-bar / #query-input) submit is now owned by
  // search.attach() (Task 4), which runs the real parseQuery→toFessQuery→navigate
  // path. The Task 2 temporary header-submit + URL-sync placeholder was removed here
  // to avoid double-handling the submit.

  // Ask-panel collapse toggle (desktop) / open drawer (mobile, ≤960px).
  const shell = document.getElementById("app-shell");
  const askToggle = document.getElementById("ask-toggle");
  const askPanel = document.getElementById("ask-panel");
  const askClose = document.getElementById("ask-close");
  const scrim = document.getElementById("drawer-scrim");
  const facetRail = document.getElementById("facet-rail");
  const facetToggle = document.getElementById("facet-toggle");
  const isMobile = () => window.matchMedia("(max-width: 960px)").matches;

  function closeFacetRail() {
    facetRail?.classList.remove("is-open");
    facetToggle?.setAttribute("aria-expanded", "false");
  }

  function closeDrawers() {
    askPanel?.classList.remove("is-open");
    closeFacetRail();
    if (scrim) scrim.hidden = true;
  }

  // The open drawer is in front of a scrim, and it comes before its button in the page: without
  // this, Tab goes on to the controls behind the scrim.
  function focusFacetRail() {
    const target = facetRail.querySelector("summary, input, button, a") || facetRail;
    if (target === facetRail) facetRail.setAttribute("tabindex", "-1");
    target.focus({ preventScroll: true });
  }

  // Filters button (shown at <=960px only): opens the facet rail as a drawer. Opening it
  // closes the Ask drawer, and the Ask toggle below closes the rail, so only one is open.
  facetToggle?.addEventListener("click", () => {
    const open = !facetRail?.classList.contains("is-open");
    askPanel?.classList.remove("is-open");
    facetRail?.classList.toggle("is-open", open);
    facetToggle.setAttribute("aria-expanded", String(open));
    if (scrim) scrim.hidden = !open;
    if (open) focusFacetRail();
  });
  // Focus moved on out of the open drawer: close it, rather than leave the focus under the scrim.
  // An ancestor taking it is no move elsewhere: a click on the drawer's own text does that.
  facetRail?.addEventListener("focusout", ev => {
    const next = ev.relatedTarget;
    if (facetRail.classList.contains("is-open") && next && !facetRail.contains(next) && !next.contains(facetRail)) closeDrawers();
  });
  document.addEventListener("keydown", ev => {
    if (ev.key !== "Escape" || !facetRail?.classList.contains("is-open")) return;
    const hadFocus = facetRail.contains(document.activeElement);
    closeDrawers();
    // The rail slides out of sight: do not leave the focus on a control inside it.
    if (hadFocus) facetToggle?.focus();
  });

  if (askToggle) {
    askToggle.addEventListener("click", () => {
      mountAskPanel();
      if (isMobile()) {
        closeFacetRail();
        const open = askPanel?.classList.toggle("is-open");
        if (scrim) scrim.hidden = !open;
      } else if (shell) {
        const collapsed = shell.classList.toggle("ask-collapsed");
        askToggle.setAttribute("aria-pressed", String(!collapsed));
      }
    });
  }
  askClose?.addEventListener("click", () => {
    const hadFocus = askPanel?.contains(document.activeElement);
    closeDrawers();
    // As for the rail: the drawer slides out of sight, so the focus goes back to its button.
    if (hadFocus) askToggle?.focus();
  });
  scrim?.addEventListener("click", closeDrawers);
  // Close any open drawer on route change so navigation feels clean.
  document.addEventListener("fess:route:change", closeDrawers);
  // NOTE: the Task 2 temporary URL→#query-input sync was removed; search.js now
  // syncs both inputs from the URL via runFromUrl()/syncSearchInputs() on every
  // route dispatch (it owns #query-input and #contentQuery).
}

/**
 * "/" focuses the search box and selects its text (the Help page lists the shortcut).
 * Typed into a field or with a modifier it is left alone, as it is while a dialog is open
 * or during an IME conversion. The header box is used when it is shown, else the home box.
 */
function attachSearchShortcut() {
  document.addEventListener("keydown", ev => {
    if (ev.key !== "/" || ev.ctrlKey || ev.metaKey || ev.altKey || ev.isComposing) return;
    const target = ev.target;
    if (target instanceof Element
      && target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
    if (document.querySelector(".modal.show")) return;
    const input = ["query-input", "contentQuery"]
      .map(id => document.getElementById(id))
      .find(el => el && !el.closest("[hidden]"));
    if (!input) return;
    ev.preventDefault();
    input.focus();
    input.select();
  });
}

/**
 * Paths whose JSP pages required login when login.required is on (RootAction,
 * SearchAction, CacheAction, ChatAction). Help, advanced search and error pages stay
 * open; the profile view asks for login itself.
 */
function isLoginGatedPath(path) {
  return path === "/" || path === "/index" || path === "/index.html" || path === "/search"
    || path === "/chat" || path === "/cache" || path.startsWith("/cache/");
}

// Set once the error-meta route below has rendered the error view for this page load, so a
// later client-side navigate() back to the same URL (the meta tag is never removed from the
// DOM — error.js reads it) routes normally instead of showing the error view forever.
let errorMetaConsumed = false;

/**
 * True when the server marked this response as an error (the x-fess-error-code meta tag
 * ThemeResponder / ErrorPageServlet inject) and no route has rendered it yet this page
 * load. The tag, not the path, is authoritative: the error page is now served in place at the
 * URL that failed, so a path this SPA would otherwise route itself (e.g. "/" or "/search" on a
 * 429 from LoadControlFilter) can carry an error response too.
 */
function hasUnconsumedErrorMeta() {
  return !errorMetaConsumed && document.querySelector('meta[name="x-fess-error-code"]') !== null;
}

/**
 * Ask for login with no view behind the dialog: the one on screen may still show what was
 * searched for before the session ended.
 */
function showLoginGate() {
  showView("");
  // The tab title still names what was searched for.
  setPageTitle();
  auth.promptLogin();
}

/** Run the route for the current URL, or ask for login first when that page needs it. */
function dispatchOrGate() {
  // The server marked this response as an error: show it even on a login-gated path (an
  // anonymous visitor must still see e.g. a 429 from LoadControlFilter, not a login prompt).
  if (hasUnconsumedErrorMeta()) {
    router.dispatch();
    return;
  }
  if (auth.isLoginGateClosed() && isLoginGatedPath(router.currentPath())) {
    showLoginGate();
    return;
  }
  router.dispatch();
}

/**
 * True when running the route as a guest would leave for the identity provider: a page that
 * requires login, or the profile, which asks for a login itself.
 */
function wouldLeaveForSso() {
  const path = router.currentPath();
  return api.getConfig()?.features?.sso_enabled === true
    && (path === "/profile" || (auth.isLoginGateClosed() && isLoginGatedPath(path)));
}

/**
 * For a page that may not leave for the identity provider by itself: say that it needs a login,
 * and offer the way there.
 */
function showLoginRequired() {
  const notice = document.createElement("div");
  notice.className = "alert alert-info";
  notice.setAttribute("role", "status");
  notice.textContent = t("flash.login_required");
  const button = document.createElement("button");
  button.type = "button";
  button.className = "btn btn-primary";
  button.textContent = t("auth.login");
  button.addEventListener("click", () => auth.promptLogin());
  document.getElementById("error-view").replaceChildren(notice, button);
  showView("error-view");
  // The tab title still names what the previous user searched for.
  setPageTitle();
}

/** Fetch the config for the user who just logged in or out, then re-run the route. */
async function refreshForUser(background = false, heldBack = false) {
  try {
    await api.init();
  } catch (e) {
    console.error("Fess /ui/config failed:", e);
  }
  renderChatNavLink();
  renderAskPanel();
  // Nor is a route run for a session that is held back: its requests would end that session.
  if (heldBack || (background && wouldLeaveForSso())) {
    // No route runs to draw the search box and the options again: start them from the new config.
    search.clearSearchState();
    showLoginRequired();
    return;
  }
  dispatchOrGate();
}

function registerRoutes() {
  // The server marks any response it could not otherwise satisfy with a x-fess-error-code
  // meta tag and serves the error page in place, at the URL that failed — which can be a URL
  // this SPA would otherwise route itself (e.g. "/" or "/search" on a 429 from
  // LoadControlFilter). Registered before every other route so the meta tag, not the path,
  // decides: while it is present and unconsumed, it wins over whichever route would otherwise
  // have matched this path. The handler is intentionally identical to the /error route below.
  router.register(
    hasUnconsumedErrorMeta,
    () => {
      errorMetaConsumed = true;
      setChatNavSearchMode(false);
      setSearchFormVisible(true);
      showView("error-view");
      attachErrorView();
    }
  );

  // Home route — "/" with no q= parameter shows the centered home view.
  router.register(
    path => (path === "/" || path === "/index" || path === "/index.html") && !hasSearchQuery(),
    () => {
      setChatNavSearchMode(false);
      setSearchFormVisible(false);
      showView("home-view");
      setPageTitle();
      // JSP parity (index.jsp): home view is re-rendered on every request in the
      // default theme, so all search state is gone.  Replicate that by doing a full
      // silent reset — clears module state, option selects, and both query inputs.
      search.clearSearchState();
      attachHomeView();
    }
  );

  // Search / results routes — show results view and run search.
  router.register(
    path => path === "/" || path === "/search" || path === "/index" || path === "/index.html",
    () => {
      setChatNavSearchMode(false);
      setSearchFormVisible(true);
      showView("results-view");
      // search.attach() is idempotent; wires DOM listeners once.
      search.attach();
      // A.8: re-run search from URL on every dispatch (handles popstate / back-forward).
      search.runFromUrl();
      mountAskPanel();
    }
  );

  // Profile view — password change.
  router.register(
    path => path === "/profile",
    () => {
      setChatNavSearchMode(false);
      setSearchFormVisible(false);
      showView("profile-view");
      setPageTitle(t("profile.title"));
      profile.attach();
    }
  );

  // Advanced search view. Accept both the SPA path (/advance) and the
  // canonical Fess URL (/search/advance) so direct links / bookmarks work.
  router.register(
    path => path === "/advance" || path === "/search/advance",
    () => {
      setChatNavSearchMode(false);
      setSearchFormVisible(false);
      showView("advance-view");
      setPageTitle(t("advance.title"));
      advance.attach();
    }
  );

  // Help view. JSP parity: help.jsp includes header.jsp, which shows the
  // header search box — so keep it visible here (unlike home/advance/profile).
  router.register(
    path => path === "/help",
    () => {
      setChatNavSearchMode(false);
      setSearchFormVisible(true);
      showView("help-view");
      setPageTitle(t("help.title"));
      help.attach();
    }
  );

  // Chat view — full-width standalone chat page.
  router.register(
    path => path === "/chat",
    () => {
      setSearchFormVisible(false);
      setChatNavSearchMode(true);
      showView("chat-view");
      // labels.chat_title is a whole title already ("KI-Suche - Fess" in most locales).
      document.title = t("labels.chat_title");
      chat.attachStandalone();
    }
  );

  // Cache viewer — /cache and /cache/* (e.g. /cache/?docId=...).
  // Renders cached content inside a sandboxed iframe. The legacy CacheAction
  // is bypassed; content is fetched from /api/v2/cache/{docId} instead.
  router.register(
    path => path === "/cache" || path.startsWith("/cache/"),
    () => {
      setChatNavSearchMode(false);
      setSearchFormVisible(false);
      showView("cache-view");
      setPageTitle(t("labels.cache_title"));
      cache.attach();
    }
  );

  // Error routes — /error, /error/*, /error/400, /error/404, etc.
  // JSP parity: error/*.jsp include header.jsp, which shows the header search box.
  router.register(
    path => path === "/error" || path.startsWith("/error/"),
    () => {
      setChatNavSearchMode(false);
      setSearchFormVisible(true);
      showView("error-view");
      attachErrorView();
    }
  );

  // Fallback: unknown paths show error view with code 404.
  router.register(
    () => true,
    () => {
      setChatNavSearchMode(false);
      setSearchFormVisible(false);
      showView("error-view");
      attachErrorView();
    }
  );
}

async function main() {
  try {
    // Apply the persisted theme as early as possible (before any await) so a stored
    // light preference flips before first interaction.
    attachThemeToggle();
    try {
      await api.init();
    } catch (e) {
      console.error("Fess /ui/config failed:", e);
    }
    // ui_locale honours ?browser_lang= and the session, as the JSP pages did.
    await i18n.init(api.getConfig()?.ui_locale);
    // Render warning indicators after config is loaded.
    renderWarnings();
    // Render notification banners from config.notifications.
    renderNotifications();
    // D.8: Render footer copyright with CodeLibs link.
    renderFooterCopyright();
    // D.4: Conditionally insert Chat nav link.
    renderChatNavLink();
    renderAskPanel();
    await auth.attach();
    search.attach();
    // The results page asks through its own Ask panel (#ask-panel, mountAskPanel() in the
    // search routes); #chat-column stays d-none as defined in index.html.
    // The config depends on the user (label options, default labels and sort), so fetch it
    // again after a login or logout and run the current route for the new user.
    document.addEventListener("fess:auth:login", () => {
      // The chat holds the conversation and the session of whoever used it last, and the page
      // is never reloaded: drop them when the user changes (login, logout, or a lost session).
      chat.reset();
      refreshForUser();
    });
    document.addEventListener("fess:auth:logout", ev => {
      chat.reset();
      // A logout found by a check: the search box can still hold the focus, and a focused box keeps
      // its text (syncSearchInputs), here the previous user's query.
      if (ev.detail?.background) document.activeElement?.blur();
      dropUserData();
      // Leaving for the identity provider's logout: do not reload or re-gate this page, which
      // would start a second navigation and cancel single logout.
      if (ev.detail && ev.detail.redirecting) return;
      // A logout from the user menu: start over at the top page, so that whoever uses the browser
      // next finds neither what was on screen (results, chat, cached copy) nor the search in the
      // address bar.
      if (ev.detail?.fromUserMenu) {
        showView("");
        router.redirect("./", { replace: true });
        return;
      }
      // Another user takes over: the login that follows fetches the config and runs the route.
      if (ev.detail?.loginFollows) return;
      refreshForUser(ev.detail?.background === true, ev.detail?.heldBack === true);
    });
    // endSession() (a changed password) ends the session without a logout or login event.
    document.addEventListener("fess:auth:ended", () => {
      chat.reset();
      // The profile view has just said how the password change went: it stays until it is left.
      dropUserData(router.currentPath() === "/profile" ? "profile-view" : undefined);
      mountAskPanel();
    });
    // It has asked for the guest's config by now. Whatever view is on screen, one opened before the
    // password change was answered included, was emptied above: build it for the guest.
    document.addEventListener("fess:auth:ended-config", () => {
      const path = router.currentPath();
      // The profile view stays, as said above. A site that requires login shows nothing until
      // someone logs in.
      if (path === "/profile" || (auth.isLoginGateClosed() && isLoginGatedPath(path))) return;
      router.dispatch();
    });
    // A search answered auth_required: the session ended while the site requires login.
    document.addEventListener("fess:auth:required", async () => {
      chat.reset();
      mountAskPanel();
      if (!auth.isLoginRequired()) return;
      await auth.endSession();
      showLoginGate();
    });

    // Close the search-options drawer on client-side navigation. The JSP dismisses it
    // via a full page reload; in the SPA the Bootstrap collapse would otherwise stay
    // open across view changes (e.g. after submitting a search or opening /search/advance).
    document.addEventListener("fess:route:change", () => {
      const so = document.getElementById("searchOptions");
      if (so && window.bootstrap && window.bootstrap.Collapse) {
        // {toggle:false} is REQUIRED: Bootstrap Collapse defaults to toggle:true, so
        // getOrCreateInstance() would OPEN a freshly-seen (closed) drawer on creation.
        // With toggle:false, hide() just closes it if open (no-op when already closed).
        window.bootstrap.Collapse.getOrCreateInstance(so, { toggle: false }).hide();
      }
    });

    // Wire back-to-top button.
    attachBackToTop();

    // GAP A: sync body offset to live header height; keep in sync on resize.
    syncHeaderOffset();
    window.addEventListener("resize", syncHeaderOffset);
    if (window.ResizeObserver) {
      const header = document.querySelector(".app-header");
      if (header) new ResizeObserver(syncHeaderOffset).observe(header);
    }

    // Keep the "Advanced" links carrying the current query (JSP parity).
    attachAdvanceLinkSync();

    // Task-2 shell wiring: header search submit, ask-panel toggle, mobile drawers.
    attachShell();
    attachSearchShortcut();

    // Client-side routing: register routes, attach listeners, then run the current route
    // (or ask for login first when login.required gates it).
    registerRoutes();
    router.attach();
    dispatchOrGate();
    // The route has shown or hidden parts of the header: measure it again before the page shows.
    syncHeaderOffset();
  } finally {
    // Show the page (see theme-init.js), also when the boot failed. Must stay synchronous with the route above:
    // the focus() a view defers to a microtask needs a visible target.
    document.documentElement.removeAttribute("data-fess-loading");
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", main);
} else {
  main();
}
