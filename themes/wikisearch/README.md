# WikiSearch — Fess Theme for Internal Wikis and Knowledge Bases

WikiSearch is a **self-contained** Fess theme (no Bootstrap, no external font or
image) for the search of an internal wiki, a knowledge base or a handbook:
sites where the same question has been answered several times, in several
places, in different years. It answers the two questions a reader of such a
site asks about every hit — **where does this page live** and **can I still
trust it** — before the reader opens it.

Activate it by choosing it as the default theme in the admin UI (**Admin > Theme**,
`/admin/theme/`) or by binding it to a virtual host. Requires Fess 15.11+.

## What it does

| Feature | Notes |
|---|---|
| **Spaces navigation** | The left column lists the *spaces* of the wiki (the Fess labels, in the order the administrator set) with their hit counts. A click searches that space only; **All spaces** searches everything again. Once a space is chosen the others stay listed (without a count) so the reader can switch. |
| **Space chips** | Each hit shows the spaces it belongs to as chips; a chip filters to that space. The colour of a space is stable (6 AA colour pairs, picked from the label value). Needs one Fess setting — see below; without it the chips are simply absent. |
| **Trail from the URL** | `eng › platform › deploy` above the title: the folders of the page, read from its URL. Ids (`/pages/48213/`), UUIDs and the words every wiki puts in its URLs (`wiki`, `spaces`, `pages`, ...) are dropped, `-` `_` `+` read as spaces, percent escapes are decoded (Japanese paths too), and a long trail is folded to its first level and its last two. The host is shown only when the hits on the page come from more than one host. |
| **Freshness** | Every card has a four-step meter (signal bars), a rail on its left edge in the colour of its age and the words "Updated 3 days ago" (`Intl.RelativeTimeFormat`, so in the language of the page without a message per language). A page nobody has edited for more than a year is flagged **May be outdated**. The date is `last_modified` (then `created`); the crawl time (`timestamp`) is never used. |
| **Updated filters** | *Any time / Past week / Past month / Past year* in the navigation, with the counts the same request brings (`facet.query`), as `ex_q=last_modified:[now/d-7d TO *]` clauses. The group of the crawl time that Fess configures in `query.facet.queries` (`timestamp:[now/d-1d TO *]`) is not shown: it asks the same question about the wrong date. |
| **Recently updated first** | Above the results, two buttons: **Best match** and **Recently updated** (`sort=last_modified.desc`). One click, kept in the address. |
| **Home view** | A left-aligned search box, then two shelves: the **spaces** (a tile per label, with its page count) and the **recently updated** pages (six, with trail and age; the links go through `go/`, so clicks are logged) and a link to all recent updates. A shelf the server has nothing for stays hidden. |
| **Editor and file kind** | "by Alice" when Fess knows who last edited the page (`last_modifier`: Office documents, file crawls), and a PDF / Word / Excel / PowerPoint / Text badge for files that are not web pages. |
| **Everything of the shared SPA** | Suggest (arrows, Enter, IME), popular words, related queries, favorites, advanced search, document cache viewer, login (SSO, password change, passkey), optional AI chat, help, error pages, 16 languages, the page held back until the theme has set itself up. |

## What Fess has to send

WikiSearch is built on what `/api/v2/search` and `/api/v2/ui/config` return
with the default configuration, and leaves out what is not there.

| Taken from | Used for | When it is missing |
|---|---|---|
| `ui/config` `label_options` (`value`, `name`) | the spaces of the navigation and of the home tiles; the names of the chips | no spaces block, no tiles; the rest works |
| `search` `facet_field` `label` (the default `query.facet.fields=label`) | the count of every space | the spaces are listed without a count |
| `search` `facet_query` (the three `last_modified` clauses the theme asks for) | the counts of the Updated filters | the filters are listed without a count |
| hit `url_link` / `url` | the trail | no trail (a page at the root of the site has none either) |
| hit `last_modified`, then `created` | the meter, the rail, "Updated ...", the flag, the home shelf | no meter, no date; the card is otherwise the same |
| hit `label` | the space chips | **no chips** (see below) |
| hit `last_modifier` | "by ..." | not shown |
| hit `filetype` | the file kind badge | not shown (a web page gets no badge) |
| hit `content_description`, `title`, `url_link`, `site_path`, `content_length`, `has_cache`, `thumbnail`, `click_count`, `favorite_count`, `doc_id` | the excerpt, the title link (through `go/`), the URL line, the size, the cache link, the thumbnail, the view count, the favorite star | as in every theme |
| `ui/config` `sort_options` | the "Recently updated" button needs `last_modified.desc` | the button is not shown |
| `ui/config` `facet_views` | the other filter groups (size, file type, ...) the administrator configured | not shown |

### Show the spaces on each hit

Fess does not send `label` with a hit unless it is asked to. Add it in
`fess_config.properties` (both lines: the first fetches the field from the
index, the second lets the API send it) and restart Fess:

```properties
query.additional.response.fields=label
query.additional.api.response.fields=label
```

If you already list other fields, append `,label` to each line. A space is a
Fess **label** (Admin > Crawler > Label): create one per space of the wiki and
give it the path of that space as its included path.

## Layout

```
wikisearch/
├── theme.yml             # manifest (kind: StaticTheme, name: wikisearch)
├── index.html            # SPA shell — semantic HTML5, no Bootstrap
├── thumbnail.png         # shown in /admin/theme/
├── assets/
│   ├── theme-init.js     # classic script in <head>: holds the page back until app.js has set it up
│   ├── styles.css        # self-contained stylesheet (tokens, utilities, components, the wiki card)
│   ├── compat.js         # Bootstrap-JS-API shim (Modal/Collapse/Dropdown/Offcanvas/Tooltip)
│   ├── app.js            # entry point; routes; the home shelves are started here
│   ├── search.js         # search, suggest, the page card, the spaces navigation, sort buttons, home shelves
│   ├── wikisearch.js     # pure helpers: trail from a URL, freshness, spaces of a hit, navigation entries
│   ├── api.js auth.js router.js i18n.js help.js cache.js error.js profile.js   # shared core, byte-identical copies
│   ├── format.js markdown.js                                                  # shared core, byte-identical copies
│   ├── advance.js chat.js                                                     # the docuforge copies (line 2 names the theme)
│   ├── logo.png logo-head.png
│   └── vendor/fontawesome/   # Font Awesome Free (icons + two woff2), same-origin
├── i18n/                 # messages.<locale>.json (16 locales)
├── help/                 # <locale>.json help content (16 locales)
├── DESIGN.md
└── README.md
```

## Differences from the other themes

WikiSearch is built on the `docuforge` baseline and keeps its SPA core, so the
login modal, suggest, popular words, favorites, advanced search, cache viewer, AI
chat and the pages for errors and help behave as they do there. What differs:

| Area | WikiSearch |
|---|---|
| Result card | spaces chips + trail above a serif title; a freshness line (meter, "Updated ...", stale flag, editor, kind); a rail in the colour of the age. docsearch has an icon and a breadcrumb but no notion of age; helpdesk is a plain link list. |
| Left column | spaces first, then Updated, then the groups the server configures. A choice is a real link (`fields.label`, `ex_q`), so it opens in a new tab, survives a reload and is shared with the address. |
| Sort | two buttons above the results instead of a drawer-only select. The drawer still has the full list. |
| Home | heading and search box on the left, two shelves below (spaces, recently updated). |
| Dark mode | none. The theme has a light palette only (as 8 of the 11 existing themes do), checked for AA contrast. |
| Not shown | user tags (`features.user_tag`) are not drawn on a card; the geo-location filter of the drawer is inherited from docuforge. |
| Home request | every visit to the home view runs one blank search (`q=`, `sort=last_modified.desc`, `num=6`, `facet.field=label`) to fill the two shelves. With the search log on (`search.log`), each visit adds one search with an empty keyword to the log, which then mixes into its statistics. Where that matters, remove the two `<section>`s of the shelves (`#home-spaces-section`, `#home-recent-section`) from `index.html`: the theme then makes no request, and the home view is the search box alone. |
| New keyword from the header | a search made from the header box with a new word starts over, as in the JSP pages: the *Updated* range (`ex_q`) is dropped. The space stays, because it also sits in the label select of the options drawer, which the header form carries along. |
| Where "stale" and "Past year" meet | the "May be outdated" flag counts more than 365 days on the visitor's clock from the date of the page; the *Past year* filter is the server's `last_modified:[now/d-365d TO *]`, which starts at the beginning of today 365 days ago. A page can sit on one side in one and on the other side in the other, for up to a day. |

## The theme contract

What a Fess theme has to handle (the fess-docs page *Building a theme*, "What a theme has to do") and where
WikiSearch does it. The shared core is a byte-identical copy of the bundled theme's, checked by
`test/parity.test.js`; nothing in this table is special to WikiSearch.

| The contract | Where |
|---|---|
| Reading a response (`status`, `error.code`; a body with no `response` is an error) | `api.js` |
| CSRF token on `POST`/`PUT`/`DELETE`, refreshed at login, logout and password change | `api.js`, `auth.js` |
| Login when `login_required` or on `401 auth_required`; the login link, SSO (`sso/`) | `auth.js`, `app.js` |
| Forced password change (`password_change_required`), a local login for it under SSO | `auth.js`, `profile.js` |
| Bot challenge (`403 challenge_required`) | `api.js` |
| `content_title` / `content_description` are HTML from the server, every other field is text | `search.js` (`renderHighlightedSnippet`, `textContent`) |
| Result links through `go/` (click log), `fess:search:after` for analytics | `search.js` |
| `partial` with no hit is "could not search", not "no match" | `search.js` |
| Collapsed results (`collapsed_docs_count`, `collapse_group`, `features.collapse_type`) | `search.js` |
| Error pages (`x-fess-error-code`) | `error.js`, `app.js` |
| Logout leaves nothing of the last search on screen, in Back or in storage | `app.js`, `auth.js`, `router.js` |
| The page is held back until the theme has set itself up (not the login dialog) | `theme-init.js`, `styles.css`, `app.js` |

## Customising

- **Palette and type**: the tokens at the top of `assets/styles.css` (`--wk-*`). Titles use the system serif stack,
  the interface the system sans stack; nothing is loaded from outside.
- **Freshness bands**: `FRESH_DAYS`, `RECENT_DAYS`, `AGING_DAYS` in `assets/wikisearch.js` (14, 90 and 365 days).
- **Updated filters**: `UPDATED_RANGES` in `assets/wikisearch.js` (a clause and a message key each).
- **Words dropped from a trail**: `NOISE_SEGMENTS` in `assets/wikisearch.js`.
- **Copy**: the keys `wiki.*` in `i18n/messages.<locale>.json`; the help section `wiki` in `help/<locale>.json`.

To make a theme of your own from this one, copy the directory, rename it, set
`theme.yml#name` and `#displayName`, update every `themes/wikisearch/` path in `index.html`, and
upload the ZIP at `/admin/theme/`.

## Building and Installing

```bash
./scripts/package.sh wikisearch
# → dist/wikisearch-15.11.10.zip
# In Fess: /admin/theme/ → Upload ZIP → choose it as the Default Theme and Set
#   (or theme.default=wikisearch in system.properties, or -Dfess.system.theme.default=wikisearch
#    while system.properties has no theme.default key; fess_config.properties is not read)
#   Per virtual host: bind the theme name to the virtual host entry
```

## Supported Locales

16 message bundles and 16 help bundles ship, and `theme.yml#supportedLocales` declares all 16 (`en`, `ja`, `de`, `es`,
`fr`, `ko`, `pt-BR`, `zh-CN`, `hi`, `id`, `it`, `nl`, `pl`, `ru`, `tr`, `zh-TW`). The `wiki.*` messages and the help
section about spaces and freshness are translated in all 16.

## API endpoints consumed

All under `/api/v2` — `ui/config`, `search` (with `facet.field=label` and the `facet.query` clauses of the
Updated filters), `labels`, `suggest-words`, `popular-words`, `related-queries`, `related-content`, `favorites`,
the auth endpoints and, when enabled, `chat`. `api.js` is the single source of truth.

## CSP

`index.html` enforces a strict `Content-Security-Policy`
(`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: http: https:; connect-src 'self'; frame-src blob:; child-src blob:; base-uri 'self'`).
No inline script, no external font, no CDN.

## License

Apache-2.0 — same as Fess. Font Awesome Free under `assets/vendor/fontawesome/` keeps its own license file.
