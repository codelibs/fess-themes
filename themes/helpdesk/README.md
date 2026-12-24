# HelpDesk — Fess Theme for Municipal and Corporate Sites

HelpDesk is a **self-contained** Fess theme that ships **no Bootstrap**: a plain,
standard-looking search UI for the public site of a city hall, an agency or a company.
Results are an ordinary **list of links** — where the page sits on the site, the page title as
a link, a highlighted excerpt, the date and the file type — with a navy header, a filter
column and a pager. Accessibility is a requirement, not a polish step: it is built to meet
WCAG 2.1 AA (JIS X 8341-3 AA) — contrast of 4.5:1 for text (most of it 7:1), a 3px focus
outline, 44px targets, landmarks, a skip link, a text-size control in the header, and support
for forced colors and reduced motion. See [`DESIGN.md`](DESIGN.md) in this theme for the
tokens, the components and the accessibility contract.

Activate it by setting `theme.default=helpdesk` in the admin UI
(`/admin/theme/`) or by binding it to a virtual host.

## Features

| Feature | Notes |
|---|---|
| **Result list** | Each hit: a place line, the title (a link), a highlighted excerpt (three lines, the full text stays in the page), and a meta row — date (`last_modified`, else `created`), file type, size for non-HTML files only, view count, cache link, "copy URL", favorite. |
| **Place line** | The `label` field of the hit, shown by label name (`/api/v2/labels`), when the server sends it; otherwise the address of the page (`url`, without the scheme) as plain text. Nothing is invented: a hit with neither has no place line. See "Server settings". |
| **Filters** | A "Narrow down" column (category, period, size, file type — what the server facets) on wide screens, a "Filter" button and panel on small ones; the selected value is bold, barred and checked, not only coloured. |
| **Category tiles** | The home page renders one tile per label that `/api/v2/labels` returns (the name only), linking into `?q=&fields.label=<value>`. That endpoint filters by role, virtual host, **and the request's `Accept-Language`** — see "Known limitations". |
| **Popular searches** | The words of `/api/v2/popular-words` as bordered chips on the home page and in the empty state (not above the results) when `features.popular_word` is on. Related searches show above the results only when the server has some. |
| **Results toolbar and options** | The count on the left and a native "Sort by" select on the right. There is no options drawer: page size, language and location (a collapsed group, which only means something on an index with a geo field) are in **Advanced search**, linked under the search box. |
| **Featured answer** | An admin-authored "best bet" card (`/admin/relatedcontent/`) sourced from `related_contents` and sanitized before render. |
| **Text size** | Small / Standard / Large buttons in the header (inside the Menu below 768px) scale the whole page (the root font-size is 87.5% / 100% / 125%, everything else is in `rem`); the choice is kept in `localStorage` and applied before the first paint. |
| **Site name and emblem** | The header shows a neutral emblem (`assets/emblem.svg`, a plain mark on a white plate that does not imitate any real municipality) and the site name as text. The name is `site_name` from `/api/v2/ui/config`, which is the `displayName` of this `theme.yml`; while it is still `HelpDesk` (or `Fess`, or empty) the generic label "Site search" is shown instead, in the visitor's language, and the footer prints no copyright line. **To brand it**: set `displayName` in `theme.yml` to your site's name (restart or reload the theme so Fess re-reads it) and replace `assets/emblem.svg` (any square image or SVG; keep it on a solid plate so that it stays visible in forced-colors mode) and `assets/favicon.svg` (the tab icon; `logo.png` / `logo-head.png` are the Fess logo and are not used). |
| **AI summary card** | With `features.ai_summary_enabled` on, a card above the results summarizes the top hits with `[n]` citations that link to the cited pages, an "Experimental" badge and an "AI-generated, check the sources" notice, and tags each cited result with a "Summary source" badge. Results render first and never wait for it; on "no answer", an error, a timeout or a stream that ends early the card is removed with the badges; when the summary is rate limited and `features.ai_summary_rate_limit_notice` is on (`rag.summary.rate.limit.notice.enabled` of Fess), a short notice takes its place. The streamed text is not a live region; a status element announces "writing" and "ready". See `DESIGN.md`. |
| **Optional AI chat** | The RAG chat view (gated by `features.rag_chat_enabled`) is linked from the header and from the summary card. |
| **Everything else** | Suggest combobox, advanced search, login / profile, help, the error page, sort, language, related searches, pagination — as in the other themes. |

The theme works on stock Fess defaults. The settings under "Server settings" make the
place line and the excerpts better; none is required.

## Layout

```
helpdesk/
├── theme.yml           # manifest (kind: StaticTheme, name: helpdesk)
├── index.html          # SPA shell — semantic HTML5, landmarks, skip link, no Bootstrap
├── thumbnail.png       # shown in /admin/theme/ (≤512KB, ≤512x512)
├── assets/
│   ├── compat.js       # Bootstrap-JS-API shim (Modal/Collapse/Dropdown/Offcanvas/Tooltip)
│   ├── theme-init.js   # classic head script: hides the page until app.js has set it up
│   ├── styles.css      # self-contained stylesheet: --hd-* tokens, utilities, components
│   ├── textsize-init.js# classic head script: applies the saved text size before first paint
│   ├── textsize.js     # the header text-size buttons (aria-pressed, localStorage in try/catch)
│   ├── app.js          # entry point; header brand, views, home category tiles, footer
│   ├── api.js          # centralised fetch wrapper (CSRF, envelope)
│   ├── auth.js         # login, logout, /auth/me probe
│   ├── search.js       # search, result list, filters, pagination, sort, favorite
│   ├── helpdesk.js     # pure helpers (excerpt/title HTML, place line, file type, cache href, best bets) — DOM-free, unit tested
│   ├── summary.js      # AI summary card (features.ai_summary_enabled): POST /api/v2/search/summary over SSE
│   ├── advance.js      # advanced-search form
│   ├── chat.js         # optional RAG chat (rag_chat_enabled feature flag)
│   ├── cache.js        # document cache viewer (sandboxed iframe)
│   ├── profile.js      # password change form
│   ├── error.js        # error pages (400/404/429/500/503)
│   ├── help.js         # help page renderer
│   ├── format.js       # date/size/HTML-sanitiser helpers
│   ├── markdown.js     # minimal markdown renderer (chat)
│   ├── i18n.js         # JSON bundle loader; navigator.language → locale
│   ├── router.js       # client-side SPA router
│   ├── logo.png        # not used by this theme
│   ├── logo-head.png   # not used by this theme (shared byte-identical file)
│   └── emblem.svg      # header emblem (neutral placeholder; replace it for your site)
├── i18n/               # messages.<locale>.json (16 locales)
├── help/               # <locale>.json help content (16 locales) — includes a "results" section
└── README.md
```

> **`thumbnail.png`:** the preview shown in the `/admin/theme/` picker
> (≤512×512, ≤512 KB). Swap in an updated screenshot if the UI changes.

## Derivation

The shared SPA core (`api.js`, `auth.js`, `router.js`,
`markdown.js`, `profile.js`, `error.js`, `cache.js`, `advance.js`, `chat.js`,
`compat.js`, `i18n.js`, `format.js`) is **byte-for-byte identical** to the
`docuforge` theme this one was built from, except for the hard-coded
`/themes/<name>/…` asset paths and in-file theme-name mentions. `format.js`
carries the `DROP_WITH_CONTENT` guard in `sanitizeNode()` — the rule that
raw-text elements like `<script>`/`<style>`/`<textarea>` are dropped whole
instead of unwrapped, fixing a rendering defect where their source
resurfaced as visible text. Every theme in this repository shares that same
`sanitizeNode()` copy and carries the identical guard, so keep them in sync
by **porting** any future change to it into every theme's `format.js`, never
by overwriting one theme's file with another's — an overwrite would clobber
whichever theme happens to pick up a change first. `search.js` and `app.js`
carry this theme's real deltas (the result list, the filters, the header, the home category
tiles), and `assets/helpdesk.js`, `assets/textsize.js` and `assets/textsize-init.js` are
new. `helpdesk.js` is a small, DOM-free module of helpers (`excerptHtml`, `titleHtml`,
`crumbParts`, `fileType`, `hasCache`, `cacheHref`, `plainTitle`, `bestBets`), kept separate from `search.js`
so it can be unit tested under plain Node with no browser or DOM shim required.

## Bootstrap compatibility shim (`assets/compat.js`)

The unmodified SPA still drives a few widgets through the Bootstrap 5 JS API
and declarative `data-bs-*` attributes. `compat.js` re-implements exactly that
surface and assigns it to `window.bootstrap` **before** `app.js` runs:

| Widget | API used by the modules | Trigger |
|---|---|---|
| Modal | `bootstrap.Modal.getOrCreateInstance(el).show()/.hide()` + `data-bs-toggle="modal"` / `data-bs-dismiss="modal"` | login dialog |
| Collapse | `bootstrap.Collapse.getOrCreateInstance(el,{toggle:false}).hide()` + `data-bs-toggle="collapse"` | (unused here: there is no options drawer; the shared module still supports it) |
| Dropdown | `data-bs-toggle="dropdown"` (auto-init) | header user menu |
| Offcanvas | `data-bs-toggle="offcanvas"` / `data-bs-dismiss="offcanvas"` | mobile facet panel |
| Tooltip | `new bootstrap.Tooltip(el)` + `data-bs-toggle="tooltip"` | header EOL / dev-mode warnings |

The shim is XSS-safe (no `innerHTML` with dynamic data), honours
`prefers-reduced-motion`, and dispatches **no** `*.bs.modal`/`*.bs.collapse`
events — code that depends on those (e.g. the bundled `bootstrap` reference
theme's `auth.js`) cannot be copied in as-is. See `DESIGN.md` for why this
theme's own `auth.js` avoids that dependency.

---

## Server settings

Nothing here is required. Two things improve what the list shows.

**1. The place line needs `label` in the API response.** Fess returns a hit's `label`
only when it is listed in **both** of these (`SearchHandler.filterDocuments` keeps a field only
if the API response-field config allows it, and `QueryFieldConfig.isApiResponseField` checks the
second one):

```properties
query.additional.response.fields=label
query.additional.api.response.fields=label
```

(Append to the values you already have, comma-separated.) Without them the theme falls back
to the address of the page (without the scheme), as plain text, and says nothing
when there is none.

**2. The excerpt length.** The excerpt shows three lines of `content_description`. The stock
highlight settings give about 120 characters; for a longer excerpt raise
`query.highlight.fragment.size` (a global setting: every search response grows with it, on
every theme), and for category browsing without a query raise
`query.highlight.no.match.size` and `crawler.document.html.max.digest.length` (a re-crawl is
needed; PDFs and Office files use `crawler.document.file.max.digest.length`). Set
`query.highlight.boundary.position.detect=false` if the excerpt should not start at the clause
containing the first match. Measure your own corpus before choosing numbers.

## Admin-panel registration

HelpDesk's home view and result cards are driven entirely by data an admin
registers — there is no theme-side configuration beyond the server settings
above:

- **Labels** (`/admin/labeltype/`) — power the home page's category tiles, the filter column's
  Category group and (with the settings above) the place line. A label with no documents still
  appears as an (empty) tile.
- **Related content** (`/admin/relatedcontent/`) — admin-authored raw HTML
  shown as the "Featured answer" card above the results for a matching
  query. Sanitized client-side (`format.js sanitizeHtml()`) before render.
- **Related query** (`/admin/relatedquery/`) — related-search suggestions.

> **Registering a related query changes the search results themselves, not
> just a UI chip row.** Fess's `QueryStringBuilder` (`buildBaseQuery()`,
> `QueryStringBuilder.java:177-190`) **OR-expands** every registered related
> query into the actual search query sent to OpenSearch — the original
> query and each related query are combined with `OR` and the whole group is
> executed as one search. This means a related-query registration changes
> **which documents match and how many results are returned**, not merely
> what appears as a suggestion chip. Review related-query registrations with
> the same care as a query rewrite, because that is exactly what they are.

## Known limitations

1. **The excerpt is flat text.** It comes from `content` / `digest`, passed through
   `TextUtil.normalizeText()` server-side, which collapses line breaks; paragraphs, lists
   and code in the source page become one run of text. The cache link opens the real page.
2. **No images in the excerpt.** The excerpt HTML only ever contains `<strong>` from
   server-side highlighting.
3. **Registering a related query changes the result set** — see above.
4. **"Popular searches" depends on search-log history.** On a freshly
   deployed instance with no query history, the section renders nothing and
   is hidden entirely, not shown empty.
5. **The place line is only as good as the data.** Without `label` in the API response (see
   "Server settings") it shows the host and folders of the location, which for a site that
   keeps its pages in a flat folder is little more than the host name.
6. **`crawler.document.html.max.digest.length` only covers the HTML/web
   crawl.** It is read by `FessXpathTransformer` (`:548`), which handles
   web-crawled pages. File-crawled documents (PDF, Office, plain text) take a
   different path — `AbstractFessFileTransformer` (`:280`) reads
   **`crawler.document.file.max.digest.length`**, whose default is **200**
   (`fess_config.properties:409`). An FAQ published as PDFs is therefore
   untouched by the setting documented above, and needs the `file` variant
   raised instead. Both are index-time settings: changing either requires a
   re-crawl.
7. **Opening a cached page could return 500 on Fess 15.7.** If the query
   contained a `$` followed by a digit — a price like `$12` in a billing FAQ is
   the realistic case — `ViewHelper.replaceHighlightQueries()` passed the
   replacement to `Matcher.replaceAll()` unquoted, so `$1` was read as a group
   reference into a pattern with no groups and threw, which the cache handler
   turned into a 500. Search itself was unaffected (it is token-based, so `$12`
   matched fine and the results rendered); only "View original page" failed,
   which is the theme's fallback for the structure the excerpt flattens. Fixed upstream by
   [codelibs/fess#3186](https://github.com/codelibs/fess/pull/3186), which
   landed after the `fess-15.7.0` tag and is included in `fess-15.8.0`. This
   theme declares `theme.yml#minFessVersion: "15.11"`, so any Fess build
   that meets the theme's own requirement already carries the fix; no
   theme-side workaround is needed.
8. **Category tiles are not "every registered label".** `/api/v2/labels`
   filters the label set by role, by virtual host, **and by locale**
   (`LabelTypeHelper.getLabelTypeItemList()`, `:126-140`), using the request's
   `Accept-Language` (`LabelsHandler.java:65`). A label registered with an
   explicit locale of `ja` will not appear for a browser asking for `en`, so a
   multilingual FAQ can legitimately show different tiles — or none — to
   different visitors. A label with no locale set matches every request, which
   is why this is invisible on a single-locale deployment.

---

## Design system

`assets/styles.css` defines the HelpDesk tokens (`--hd-*`) and implements the
full utility/component layer on top of them; see [`DESIGN.md`](DESIGN.md) for
the full token tables, the accessibility contract, and the
rationale behind several choices (why `content_description` is assigned
verbatim, why Google Fonts are not used, why the facet sidebar is kept).

- **Palette:** navy header `#0b2e66`, primary `#0b3d91`, links `#0b4fb3`, ink `#1b1f23`
  (text 7:1 or better on white), a light band `#f1f4f8`, the AI card tint `#eef3fa`.
- **Type:** system font stack throughout — no webfont request, so the theme renders with zero
  extra network round trips and needs no font-related CSP relaxation. Sizes are in `rem`.
- **Layout:** a 70rem column: results on the left, a "Narrow down" column on the right (wide
  screens), a "Filter" button and panel on small ones. The header is not fixed, so it never
  eats the viewport at the large text size or at 200% zoom.

## API endpoints consumed

All under `/api/v2` — identical to the reference theme, plus `/labels` for
the home-view category tiles and, when `features.ai_summary_enabled` is on,
`POST /search/summary` (SSE; see `DESIGN.md`). See `api.js` (the single source of truth) and
the Fess theme API reference doc.

## CSP

`index.html` uses a strict `Content-Security-Policy`:

```
default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline';
img-src 'self' data:; connect-src 'self'; frame-src blob:; child-src blob:;
base-uri 'self'
```

No relaxation is required for fonts or any other external resource — the
theme runs fully offline / strictly self-hosted out of the box. See
`DESIGN.md` for why this is possible (system fonts, no webfont host).

## Customising

Copy this directory, rename it, edit `theme.yml#name` to match, update the
hard-coded `/themes/helpdesk/…` paths in `index.html`, `help.js`, and
`i18n.js`, then upload as a ZIP via `/admin/theme/`.

## License

Apache-2.0 — same as Fess.

Unlike some other themes in this repository, [`DESIGN.md`](DESIGN.md) here is
an **original document** written for this theme, not a third-party design
specification — it is Apache-2.0, the same as the rest of this theme.
