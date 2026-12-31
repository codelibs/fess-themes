# fess-themes — theme JavaScript unit tests

Executable unit tests for the shared JavaScript that ships inside every theme
(`themes/<name>/assets/*.js`).

## What this is

Every theme under `themes/<name>/` carries its own copy of the same shared ES
modules (`format.js`, `markdown.js`, `router.js`, ...). These tests **import
and run each theme's real, unmodified copy** and assert on its behaviour — not
on its source text. A source string-match cannot observe what the code
actually *does*: a heading regex can be present in `markdown.js` yet produce
output that the `format.js` sanitizer strips before display.

Most suites parametrize over every theme (`describe.each`), so each theme's
own copy is exercised and a new theme is picked up automatically. A handful of
suites instead exercise only **docuforge's copy** of a module that
`parity.test.js` proves byte-identical across every theme — `router.js`
(`router.test.js`), `auth.js` (`auth.test.js`), `profile.js`
(`profile.test.js`), `api.js`/`i18n.js` (`locale.test.js`), and the login-modal
lock in `login-modal.test.js` (which also has a `describe.each` half for the
new-password form markup, checked in every theme). Running the same behaviour
ten times over provably-identical source would add nothing.

The suites:

- `format.test.js` / `format.nodom.test.js` — `escapeHtml`, `isSafeHref`,
  `sanitizeHtml` (asserts **H1–H6 are all preserved**), `formatFileSize`,
  `formatDate`, `renderHighlightedSnippet`; the `.nodom` file locks that
  `isSafeHref` fails loudly rather than laundering a missing DOM into "unsafe".
- `markdown.test.js` — `parseMarkdown`: headings, lists, blockquotes, tables,
  horizontal rules, inline/fenced code, and safe-vs-unsafe autolinks.
- `pipeline.test.js` — the real chat pipeline `parseMarkdown() -> sanitizeHtml()`,
  asserting every heading level survives to the DOM and that dangerous payloads
  (a `javascript:` link, raw `<script>`, an `onerror` attribute) are neutralized
  end to end.
- `scheme.test.js` — regression lock for the file:/smb: link fix: every
  theme's `search.js` admits the file-system crawl schemes alongside
  http/https/ftp/ftps when gating result links.
- `search.test.js` — theme-specific `search.js` unit cases: the accessible
  copy-URL button, `plainTitle`, facet-chip recoverability / zero-count
  suppression, and the `features.osdd_link` gate on the OpenSearch
  description link.
- `search-flows.test.js` — the full `runSearch()` render pipeline (results,
  facets, pagination, active-filter chips, related content, favorites,
  similar docs) plus the type-ahead suggest (`attachSuggest`), across every
  theme's own `search.js`.
- `search-ime.test.js` — the header search box's suggest list in every theme's own `search.js`:
  the keys of an IME conversion (keydown with `isComposing`, or `keyCode` 229 as Safari reports
  the confirming Enter) neither move the highlight nor take the highlighted suggestion; plain keys
  still do.
- `search-offset.test.js` — the rank-fusion `offset` through paging, in every theme's own
  `search.js`: taken from the response (missing or invalid is 0), sent to `/search` only with
  `start > 0`, kept in the address bar and read back, carried on the prev/next/numbered page
  links, and forgotten wherever the search returns to the first page.
- `search-lifecycle.test.js` — every theme while a search is awaited, on its shipped `index.html`:
  the previous results, counts, pages and filters are gone before the server answers; an answer (or
  failure) that arrives after a newer search or after the results view was left changes nothing,
  and `app.js` cancels the search on leaving; the filter panel of a narrow screen, filesearch's
  preview, mosaic's lightbox, codesearch's count line and helpdesk's drawer focus.
- `helpdesk.plaintitle.test.js` — characterization test for helpdesk's own
  DOM-free `plainTitle()` entity decode (it does not route through
  `format.js` like the other themes' `search.js`).
- `helpdesk.shell.test.js` — helpdesk's page shell for keyboard and screen-reader users: the
  closed options drawer being `visibility: hidden` (out of the tab order), Escape closing it
  with the focus returning to its opener and opening moving the focus in, the `/` shortcut
  (not while typing, with a modifier, composing, or over the drawer), the tab title of every
  route, and the accessible name of the header search button (the theme's real `index.html`,
  `styles.css`, `compat.js`, `app.js` and English bundle).
- `helpdesk.results.test.js` — helpdesk's pager (real hrefs, `aria-current`, page names, a
  disabled end that is not a link, modified clicks left to the browser), the label name in the
  active-filter chip, and the stylesheet contract of the layout fixes (read back from the
  parsed `styles.css`; jsdom has no layout).
- `helpdesk.searchstate.test.js` — helpdesk's header search box carrying only the
  categories the user picked in the drawer (not the one a home tile put in the URL),
  a related-searches chip being a link to its own `/search?q=` URL that the router
  follows, and a search the server rejects with HTTP 400 clearing the previous
  query's cards, status line, featured answer, pager, facets and related searches.
- `helpdesk.suggest.test.js` — helpdesk's home search box suggest list: the
  ArrowDown/ArrowUp/Enter/Escape model (`aria-selected`, `aria-activedescendant`) and no
  reaction to the keys of an IME conversion.
- `helpdesk.exectime.test.js` / `helpdesk.favorite.test.js` — helpdesk's status line reading
  `exec_time` sent as a decimal string, and a favorited star that offers no removal and sends
  nothing on a click (cases shared with the other standard-theme-result themes).
- `mosaic.searcher.test.js` / `semanticlens.searcher.test.js` — searcher-
  provenance and query-verbatim behaviour for the two vector-search themes
  against Fess's core semantic search.
- `semanticlens.results.test.js` — what semanticlens' `runSearch()` leaves on the
  page: a search the server rejects with HTTP 400 clears the previous results,
  sort notice, status line, pager, facet sidebar and related searches under
  the error banner; the `(0.06 seconds)` suffix reads `exec_time` sent as a
  string; the document title carries a query containing `$&` or `$$` literally.
  It primes the theme's real `i18n.js` with the English bundle.
- `semanticlens.notices.test.js` — what semanticlens says about the meaning search:
  relevance order sent as no sort, the notice and the way back under any other
  order, when it is withheld (hits with no `searcher`, or a request that could not
  search by meaning), the "results cannot be shown" state with its retry, the
  status-line summary and the home page's header logo and search prompt (which boots the theme's real `app.js`).
- `no-external-hosts.test.js` — every theme's `index.html` loads nothing from a third-party host
  (no absolute http(s) stylesheet, script, image or preconnect target) and its `<meta>` policy names
  no host: Fess's own Content-Security-Policy header on the entry page would refuse it anyway.
- `docuforge.shell.test.js`, `nomadkit.shell.test.js`, `rawblock.shell.test.js`,
  `voicebox.shell.test.js` — the page shell of the four themes forked from docuforge, one file each
  (cases in `helpers/familyShell.js`; `compat.js` installs document-level listeners, so each theme
  needs a window of its own): the closed options drawer out of the tab order, Escape returning the
  focus to the opener, the `/` shortcut, the tab title of every route, the name of the header
  search button.
- `docuforge.headermenu.test.js`, `helpdesk.headermenu.test.js`, `nomadkit.headermenu.test.js`,
  `rawblock.headermenu.test.js`, `semanticlens.headermenu.test.js`, `storefront.headermenu.test.js`,
  `voicebox.headermenu.test.js` — the header nav of those themes below 768px (cases in
  `helpers/headerMenu.js`): closed behind a labelled toggle, opened and closed by it, closed again by
  a choice, a route change and Escape.
- `docuforge-family.results.test.js` — the results page of those four themes and scholarly (whose
  `search.js` keeps the same contract): a rejected (400) search
  clears the previous output, the string `exec_time`, `$&` in the title, the pager as real links,
  the add-only favorite star, and the stylesheet contract of the layout fixes.
- `docuforge-family.suggest.test.js` — the keyboard model of the home search box's suggest list
  (`attachSuggest`) and its IME handling in the same five themes.
- `mosaic.gallery.test.js` — mosaic's label-filter chip and options bar for a
  label set through `ex_q`, the lightbox's no-thumbnail fallback, and the
  single popular-words request on the home view.
- `advance-link.test.js` — the "Advanced" link of every theme that has one keeps the labels, sort,
  page size and languages of a search, with or without a keyword.
- `storefront.shell.test.js` — the page shell of storefront for keyboard and screen-reader
  users: the closed options drawer being `visibility: hidden` (out of the tab order), Escape
  closing it with the focus returning to its opener and opening moving the focus in, the `/`
  shortcut (not while typing, with a modifier, composing, or over the drawer), the tab
  title of every route, and the accessible name of the header search button. The cases are in
  `helpers/heroFamilyShell.js`, shared by the three themes with a hero home page (mosaic,
  storefront, semanticlens); `compat.js` installs document-level listeners, so each theme runs
  in a window of its own.
- `storefront.facets.test.js` — storefront's field facets: the fields it asks for from
  `facet_fields` of `/ui/config`, and the quoting and URL restore of their `ex_q` clauses.
- `storefront.search.test.js` — storefront's search page (cases in `helpers/heroFamilySearch.js`,
  shared with mosaic and semanticlens): a search the server rejects with HTTP 400 clears the
  previous tiles, status line, pager, facets and related searches; the string `exec_time`; `$&` in
  the title; the pager as real links; the keyboard model of the home suggest list
  (`attachSuggest`); and the stylesheet contract of the layout fixes.
- `mosaic.shell.test.js` — the page shell of mosaic for keyboard and screen-reader
  users: the closed options drawer being `visibility: hidden` (out of the tab order), Escape
  closing it with the focus returning to its opener and opening moving the focus in, the `/`
  shortcut (not while typing, with a modifier, composing, or over the drawer or the result
  preview), the tab title of every route, and the accessible name of the header search button.
  The cases are in `helpers/heroFamilyShell.js`, shared by the three themes with a hero home
  page (mosaic, storefront, semanticlens); `compat.js` installs document-level listeners, so each
  theme runs in a window of its own.
- `mosaic.search.test.js` — mosaic's search page (cases in `helpers/heroFamilySearch.js`, shared
  with storefront and semanticlens): a search the server rejects with HTTP 400 clears the previous
  tiles, composition band, status line, pager, facets and related searches; the string `exec_time`;
  `$&` in the title; the pager as real links; the keyboard model of the home suggest list
  (`attachSuggest`); the add-only favorite star of the list view; and the stylesheet contract of
  the layout fixes.
- `semanticlens.shell.test.js` — the page shell of semanticlens for keyboard and screen-reader
  users: the closed options drawer being `visibility: hidden` (out of the tab order), Escape
  closing it with the focus returning to its opener and opening moving the focus in, the `/`
  shortcut (not while typing, with a modifier, composing, or over the drawer), the tab
  title of every route, and the accessible name of the header search button. The cases are in
  `helpers/heroFamilyShell.js`, shared by the three themes with a hero home page (mosaic,
  storefront, semanticlens); `compat.js` installs document-level listeners, so each theme runs
  in a window of its own.
- `semanticlens.search.test.js` — semanticlens' search page (cases in
  `helpers/heroFamilySearch.js`, shared with mosaic and storefront): the pager as real links, the
  keyboard model of the home suggest list (`attachSuggest`), the add-only favorite star, and the
  stylesheet contract of the layout fixes. What a rejected search, the exec time and the title
  leave on the page is in `semanticlens.results.test.js`.
- `notification-banners.test.js` — the five notification/error banners whose
  visibility the shared JS owns through the `d-none` class alone
  (`#home-notification`, `#results-notification`, `#home-flash`,
  `#login-notification`, `#login-error`). It boots each theme's real `app.js`
  and `auth.js` against that theme's **shipped `index.html` body** and asserts
  the banner ends up renderable, then re-states the invariant as a markup
  contract: none of those five may ship the `hidden` attribute, because
  `[hidden] { display: none !important; }` outlives every `d-none` removal. A
  final suite pins the opposite case — the codesearch elements that are driven
  through the `hidden` DOM *property* (`#search-error`, `#empty-state`,
  `#chat-nav-item`, `#drawer-scrim`) must keep the attribute.
- `parity.test.js` — locks the cross-theme invariant that every theme's copy of
  `format.js` and `markdown.js` is byte-identical (line 2 included), and that
  every theme's copy of `router.js`, `api.js`, `i18n.js`, `help.js`, `cache.js`,
  `error.js`, `auth.js` and `profile.js` — copied unchanged from the fess
  standard theme — is byte-identical too. Nothing else in the repo enforces
  either invariant.
- `wire-error-codes.test.js` / `wire-error-codes.contract.test.js` — the
  shared JS branches on the lowercase snake_case v2 API error codes the
  server actually sends, compared on the same case the server writes them in.
- `relative-urls.test.js` — every URL in a theme's shipped `index.html` and
  `assets/*.js`, and every `url()` in its CSS, is relative to the `<base
  href>` Fess 15.9 inserts (or to the stylesheet), never root-absolute.
- `compat-modal.test.js` — `compat.js`'s `Modal` fires a cancelable
  `hide.bs.modal` before closing and `hidden.bs.modal` after, from Escape,
  the backdrop, `data-bs-dismiss` and a direct `hide()` call, in every theme
  (`compat.js` itself is not byte-identical across themes, so every theme's
  copy runs here, unlike the docuforge-only suites above).
- `rebuild-refusal.test.js` — a favorite refused while the configuration indices are rebuilt, in
  every theme that has a star, with its real English bundle: a line at the result says why, and it
  goes away once the favorite is added.
- `view-switch-favorites.test.js` — the favorite stars after filesearch's and mosaic's view switch
  draws the rows again without a new search: they keep their state and still add a favorite.
- `favorite-stale-token.test.js` — a favorite refused with 403 (a CSRF token that went stale) opens
  the login dialog, in every theme that has a star.
- `i18n-keys.test.js` — the JSP wording shared with the fess standard theme
  (the permission notice, the forced password change, the view count) is
  present with the same keys in every theme's locale bundles.
- `filesearch.results.test.js` — filesearch's result page: the status line reading `exec_time` sent
  as a decimal string, a title that keeps `$&` / `$$` in the query literal, a pager of real links
  (`aria-current`, "Page N" names, a disabled end that is not a link), and a search the API rejects
  (HTTP 400) clearing the previous rows, preview, status line, pager, filter panel and related
  searches under the error banner (the theme's real `index.html`).
- `filesearch.shell.test.js` — filesearch's tab title on every route (including a client-side move
  from a search to Help) and its options drawer: closed it is out of the tab order, opening it
  moves the focus in, Escape closes it with the focus back on the opener.
- `filesearch.suggest.test.js` — filesearch's home search box suggest list: the
  ArrowDown/ArrowUp/Enter/Escape model (`aria-selected`, `aria-activedescendant`) and no
  reaction to the keys of an IME conversion.
- `search-parity.test.js` — view counts, the permission notice, and the
  `fess:auth:required` signal that lets `app.js` ask for login again — JSP
  parity for the themes that carry them (storefront and codesearch opt out
  of view counts by design).
- `search-defaults.test.js` — the user's default labels and sort, and the
  page size remembered per tab (`initialNum`/`forgetNum`), for the themes with
  the standard-theme search contract (its `DNONE_THEMES` list), plus codesearch's
  own default-sort-only case.
- `search-conditions.test.js` — `collapse_group` and `as.*` carried by JSP-made
  `/search` URLs, a facet click narrowing the search with an `ex_q` clause,
  and the header search form dropping both while carrying the labels picked
  in the drawer — for the same themes.
- `partial-empty.test.js` — a partial result with no hit in the themes it lists (every theme but
  codesearch and intraportal): the incomplete-search warning stands alone and the empty state is
  not shown, while a complete result with no hit still shows it. semanticlens shows its "results
  cannot be shown" state instead of the warning.
- `label-names.test.js` — a label from `ui/config`'s `label_options`
  (`{ value, name }`) is shown by its name, falling back to its value: in the
  search-options label select (every theme but codesearch), the current-filters
  badge and the options bar (those but filesearch, which shows chips), and in the
  advanced-search checkboxes and the chat filter panel (every theme).
- `empty-state.test.js` — the popular words of the empty state in the themes it lists: requested once when a search has no hit, not
  by `search.attach()` on the home page, and not for a partial result with no hit.
- `results-status.test.js` — the results-status banner for a blank query (a
  category tile's `/search?q=&fields.label=x`): it names the active labels in
  place of `{bq}`, or uses the `_noquery` wording when there is no label either,
  rendered with each theme's real English bundle (the themes `results-status.test.js` lists).
- `docsearch.drawer.test.js` — docsearch's search-options drawer and clipped legacy
  header form: both are `visibility: hidden` while closed (out of the tab order and
  the accessibility tree), and the drawer closes on Escape and on a click outside it,
  with the focus going back to the control that opened it (the theme's real
  `index.html`, `styles.css`, `compat.js`, `app.js` and `palette.js`).
- `docsearch.palette.test.js` — docsearch's command palette: the keys of an IME
  conversion (synthetic composition events) are not commands, Escape closes it
  wherever the focus is inside it, and a logout takes what it shows off the screen.
- `docsearch.suggest.test.js` — docsearch's two suggest lists: the home search box's
  ArrowDown/ArrowUp/Enter/Escape model (`aria-selected`, `aria-activedescendant`), and
  no list acting on the keys of an IME conversion.
- `docsearch.headermenu.test.js` — docsearch's header nav below 768px: the toggle
  opens it as a menu and `app.js` closes it after a choice, on a route change and on
  Escape (focus back on the toggle).
- `docsearch.layout.test.js` — docsearch's small-screen and long-query polish: the
  stylesheet declarations that carry it (read back from the parsed `styles.css`; jsdom
  has no layout), and a failed search hiding the previous search's "did not match" panel.
- `voicebox.styles.test.js` — voicebox's tertiary text colour (the footer, the info line of a result,
  the facet headings) reaches 4.5:1 on the page and on a card, computed from the tokens in
  `styles.css`.
- `docsearch.styles.test.js` — docsearch's contrast, overflow, card layout and print, read back from the
  parsed `styles.css` (jsdom has no layout): alert and accent-fill text colours with 4.5:1 in both
  palettes, `color-scheme`, long unbroken text that wraps, the type icon sharing the title's row, a
  24px copy-URL target, and the print palette with what it hides.
- `focus.test.js` — the keyboard focus after a search renders in the themes it lists: a pager link or
  facet entry that was replaced hands the focus to the count line (or to the view with no hits), a
  focus in the search box is left alone, a page opened by its address keeps the focus on `<body>`,
  and `showView()` does not focus a result title of the results view.
- `docsearch.a11y.test.js` — docsearch's keyboard and screen-reader behaviour, on the theme's real
  `index.html`, `search.js` and `app.js`: a search without hits announced in the live region, focus on
  the results heading after paging, `prefers-reduced-motion` honoured by the pager and back-to-top,
  named option chips, `aria-current` on the selected facet, "Close" on the similar-results banner, the
  phone's "more" button, and every static `aria-label` carrying a `data-i18n-aria-label`.
- `docsearch.i18n.test.js` — docsearch's bundles are translated and not only present: a list of
  sentence-length keys that must differ from English in the 14 translated locales, `{placeholders}`
  intact in every value, and every key `index.html` names present in all 16 bundles.
- `docsearch.filters.test.js` — docsearch's active-filter chip names a label by its
  `label_options` name (value kept in the URL and the request), and the "Similar Results"
  view is written to the URL as `collapse_group` (a new history entry; shown again from a URL that
  carries it).
- `docsearch.results.test.js` — docsearch's result page: the status line reading `exec_time` sent as
  a decimal string, a title that keeps `$&` / `$$` in the query literal, a pager of real links
  (`aria-current`, "Page N" names, a disabled end that is not a link), a favorited star that offers
  no removal and sends nothing on a click, and the stylesheet contract (read back from the parsed
  `styles.css`): cache metadata values that wrap, and a tertiary text colour with 4.5:1 on every
  surface in both palettes.
- `docsearch.linkschemes.test.js` — docsearch's result links following `result_link_schemes` of
  `/api/v2/ui/config` (a listed scheme linked, an unlisted one not, an empty list allowing none, the
  default list when the field is absent), and `javascript:` / `data:` / `vbscript:` never linked.
- `linkschemes.test.js` — the result link schemes of every theme but docsearch follow
  `result_link_schemes` of `/api/v2/ui/config`, as in docsearch: a scheme the administrator added is
  linked, a removed one is not, an empty list links nothing, a response without the field gets the
  default list, and `javascript:`, `data:` and `vbscript:` are never linked.
- `docsearch.searchstate.test.js` — docsearch's search the server rejects with HTTP 400 replacing the
  previous results (cards, status line, facets, chips, pager, related content) with the error banner,
  and a network error leaving none of them on the page.
- `docsearch.viewcount.test.js` — docsearch's view count on a result card: "1 view" against "2 views"
  and the singular of the other locales, picked with `Intl.PluralRules`.
- `viewcount.test.js` — the view count on a result card of docuforge, helpdesk, mosaic, nomadkit,
  rawblock, semanticlens and voicebox: "1 view" against "2 views" and the singular of the other
  locales, as in docsearch.
- `chat-hitcount.test.js` — the hit count of the chat's search phase in every theme: "1 document
  found" against "2 documents found" and the singular of the other locales.
- `chat-reset.test.js` — the chat forgets the previous user when the user changes, in every theme:
  `chat.reset()` aborts the running stream, forgets the session id and empties the mounted views, and
  each theme's real `app.js` calls it first on `fess:auth:login`, `fess:auth:logout` (also the one
  that leaves for the identity provider) and `fess:auth:required` (also when login is optional).
- `chat-stale-token.test.js` — a chat request refused because the CSRF token went stale (a login in
  another tab) is sent once more with a new token, for the same user only: the streaming question and
  the deletion of the session, in every theme, and codesearch's ask panel.
- `chat-interrupted.test.js` — every theme's chat views (codesearch's Ask panel included) after an
  answer did not arrive as planned: left mid-answer they are usable again, a refusal before the stream
  says what happened (rate limit, login, permission), an `auth_error` event asks for no login, and the
  copy button is named after what it does.
- `chat-nav-user.test.js` — each theme's real `app.js` shows and hides the chat link (and codesearch's
  Ask panel) on a login or logout, without a reload.
- `helpdesk.summary-token.test.js` — the AI summary request refused for a stale CSRF token is sent once
  more with a new one, for the same user and the same search only.
- `plural-messages.test.js` — the singular messages of every theme in all 16 locales through the real
  `t()`, for the counts 0, 1, 2, 5, 21 and 1000: each reads as a sentence that names the count, with
  no fixed "1", unreplaced brace, `NaN` or `undefined`.
- `docsearch.titles.test.js` — docsearch's tab title on every route (home, search, Help, Advanced
  Search, password, cache, chat, errors), including a client-side move from a search to Help (the
  theme's real `index.html`, `app.js`, `router.js`, `search.js` and English bundle).
- `form-control-names.test.js` — every input, select and textarea in each theme's `index.html` has an
  accessible name (an `aria-label`, `aria-labelledby`, `<label>` or `title`).
- `codesearch.query.test.js` — codesearch's query box -> Fess query translation (`query.js`):
  qualifier values escaped for the Lucene parser, `path:` as a prefix or an exact path, ranges,
  phrases (`"foo bar"~3`) kept as one term, a leading `--` read as text, the facet and chip
  clicks sending what a submit sends, and the suggest / Ask panel helpers built on the same parse.
- `codesearch.paging.test.js` — codesearch's pager steps by the `page_size` the server served
  when `num` is above its cap (page 2 of `num=500` starts at 100, not 500).
- `codesearch.shell.test.js` — codesearch's Filters button (the facet rail as a drawer below
  960px: open, close on Escape / scrim / route change, never open together with the Ask drawer),
  the stylesheet rules that carry it (read back from the parsed `styles.css`), and the `/`
  shortcut that focuses the search box.
- `codesearch.results.test.js` — codesearch's result page: a failed search (HTTP 400 or a server
  error) clearing the previous cards, summary, pager, facet rail and qualifier chips under the error
  banner, the summary reading `exec_time` sent as a decimal string, a title that keeps `$&` / `$$`
  in the query literal, and a pager of real links (`aria-current`, "Page N" names, a disabled end
  that is not a link, modified clicks left to the browser).
- `codesearch.titles.test.js` — codesearch's tab title on every route (home, search, Help, Advanced
  Search, password, cache, chat, errors), including a client-side move from a search to Help.
- `app-boot.test.js` — the UI language `app.js` requests at boot
  (`?browser_lang=`, session, `Accept-Language`), in every theme.
- `app-auth.test.js` — the `login.required` gate at boot, and what a login, a
  logout and a lost session do to the page, in every theme; each case's
  `detach()` removes the listeners its boot added so an earlier theme never
  answers a later case's events.
- `user-recheck.test.js` — ported from the fess repository: when an open page asks `/auth/me` again
  (tab shown or focused, restored from the back/forward cache, a search answered), when it leaves the
  session alone, and what a changed user does to it. `auth.js` is byte-identical, so only docuforge's
  copy is exercised.
- `user-recheck-app.test.js` — what each theme's real `app.js` does with such a change: the previous
  user's chat, stored preferences and search are dropped (docsearch's open palette too), and a check in
  the background never leaves for the identity provider.
- `router.test.js` — behavioural coverage of the predicate-driven SPA router
  (register / navigate / dispatch / attach). `router.js` is byte-identical in
  every theme (`parity.test.js`), so only docuforge's copy is exercised.
- `locale.test.js` — `api.init()`'s `?browser_lang=` forwarding and `i18n.js`
  preferring the server's `ui_locale` over `navigator.language`, the Chinese script and
  Portuguese region rules of `pickLocale()`, and the ICU plural choice of `t()`. `api.js` and
  `i18n.js` are byte-identical, so only docuforge's copies are exercised.
- `auth.test.js` — ported from the fess repository's standard theme test:
  `getCurrentUser`, `promptLogin`, `endSession`, `isSessionGone`,
  `localizePasswordError`, `probeMe`, `attach()`. `auth.js` is byte-identical,
  so only docuforge's copy is exercised.
- `profile.test.js` — ported the same way, for the profile / password-change
  view. `profile.js` is byte-identical, so only docuforge's copy is exercised.
- `login-modal.test.js` — every theme ships the new-password form `auth.js`
  switches the login modal to (checked in every theme); the modal *lock* itself
  (Escape, the backdrop and `hide()` all refused while login is required) is
  exercised once, against docuforge's `compat.js` + `auth.js`, since both are
  proven identical or behaviourally locked elsewhere (`parity.test.js`,
  `compat-modal.test.js`).

## Not shipped

This `test/` directory is **not** part of any theme ZIP. `scripts/package.sh`
zips only `themes/<name>/`, so nothing here (its `package.json`, `node_modules/`,
or coverage output) is ever distributed or served. The modules are authored as
native ES modules that call browser APIs (`document`, `window`, `URL`,
`<template>`); a JVM JS engine cannot run them, so the tests run on Node with
[vitest](https://vitest.dev) and a [jsdom](https://github.com/jsdom/jsdom) DOM.

## Running

```bash
cd test
npm install   # or: npm ci   (needs network; generates/uses package-lock.json)
npm test
```

`npm test` runs the suite under V8 coverage and enforces the thresholds declared
in `vitest.config.js` (it fails if coverage of `format.js` / `markdown.js`, or of
`search.js`, drops below them — each glob has its own gate). CI runs the same
command via `.github/workflows/theme-js.yml` (Node 22, `npm ci` against the
committed `package-lock.json`). These tests are independent of
`scripts/verify-bundles.mjs` (the locale-bundle contract) and of the
Maven-less packaging flow.

## Layout

```
test/
├── package.json / package-lock.json / vitest.config.js
├── helpers/
│   ├── themes.js         # enumerate themes; load a theme's own asset module (no cache-bust query);
│   │                     # read/parse/mount a theme's shipped index.html
│   ├── loadSearch.js     # import a theme's search.js with api/router doubles injected
│   ├── loadShell.js      # import a theme's auth.js / profile.js / boot its app.js against the real index.html
│   ├── searchFlow.js     # DOM scaffold + /search fixtures for the runSearch() flows
│   ├── resultsContract.js # exec time / title / pager / favorite cases shared by themes with the standard-theme result DOM
│   ├── net.js            # Response-like fetch stubs used by auth.test.js
│   └── dom.js            # serialise a sanitized DocumentFragment for assertions; reset/mount helpers
├── format.test.js  format.nodom.test.js  markdown.test.js  pipeline.test.js
├── scheme.test.js  search.test.js  search-flows.test.js  helpdesk.plaintitle.test.js
├── helpdesk.shell.test.js  helpdesk.results.test.js
├── scheme.test.js  search.test.js  search-flows.test.js  helpdesk.plaintitle.test.js  helpdesk.searchstate.test.js
├── mosaic.searcher.test.js  semanticlens.searcher.test.js  semanticlens.results.test.js
├── semanticlens.notices.test.js
├── notification-banners.test.js  parity.test.js
├── wire-error-codes.test.js  wire-error-codes.contract.test.js
├── relative-urls.test.js  compat-modal.test.js  i18n-keys.test.js
├── search-parity.test.js  search-defaults.test.js  search-conditions.test.js  search-offset.test.js
├── app-boot.test.js  app-auth.test.js
├── user-recheck.test.js  user-recheck-app.test.js  chat-stale-token.test.js
├── chat-interrupted.test.js  chat-nav-user.test.js  helpdesk.summary-token.test.js
└── router.test.js  locale.test.js  auth.test.js  profile.test.js  login-modal.test.js
```

Tests import the shipped files by absolute file URL; they are never copied.
`error.js` is byte-identical across every theme (`parity.test.js`) but exposes
only a DOM-mutating `attach()` (its path→code mapping is module-private), so
there is no clean pure function to assert on and no suite covers its
behaviour beyond that byte-identity check. `i18n.js` is byte-identical too;
unlike `error.js` its behaviour is exercised, in `locale.test.js` and
`auth.test.js`, on docuforge's copy.
