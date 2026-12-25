# IntraPortal — Fess Theme for an Intranet Portal

IntraPortal is a **self-contained** Fess theme (no Bootstrap, no CDN, no web font) for the search
page that opens an intranet: the search box is the first thing on every page, and under it the
home view is a small portal — quick-link tiles, notices, the popular words and the documents you
starred — before it is a list of results. Results are a **dense list**: one row per document, with
the labels of the hit (department, area) as tags.

It talks to Fess only over `/api/v2/*`. Requires Fess 15.11 or later.

## Features

| Area | What the theme does |
|---|---|
| **Home** | A search band on top (the h1 is the portal's title), then two columns: **quick-link tiles** grouped under headings (left) and **notices**, **popular words** (ranked 1, 2, 3 …) and **favorites** (right). The tiles and the notices come from one file, [`assets/portal.json`](#editing-the-tiles-and-the-notices). |
| **Search at the top** | The home band has the search box; every other page has it in the header. Suggestions (arrow keys, Enter, Escape, Shift+Tab, IME), an *Options* drawer (page size, sort, language, label, location) and a link to *Advanced search* that keeps the conditions of the page. |
| **Results** | A dense list: title, a tag row, a two-line excerpt, the address, then the date, size, view count, cached copy and the star. The facet column on the left (labels, period, size, file type) is a narrow list; on a phone it is the *Filter* panel. |
| **Tags** | The labels of a hit by their display names (the department, the area), and the file type as a badge (not for a plain web page). Needs `label` in the API response — see [Server settings](#server-settings). |
| **Popular words** | `/api/v2/popular-words` as a ranked list on the home view; the same words also appear on the results page and in the empty state. Hidden while the server has them off. |
| **Favorites** | The star on a result adds the document to the server's favorites (a signed-in user) **and** to the *Favorites* panel of the home view, a list kept **in this browser**. A *Favorites* link in the header leads to that panel. See [Known limitations](#known-limitations). |
| **Sign-in** | Login dialog (local, SSO redirect, passkey, forced password change), `login.required` gate, logout that leaves nothing of the last search on screen, Back or in the history. |
| **Also** | AI chat entry (`rag_chat_enabled`), help page, cached-copy viewer, profile (password change), error pages, GA4/GTM events when the server has them on (`fess:search:after` and the `go/` result links). |

## Editing the tiles and the notices

Everything the portal shows that is *yours* — the title, the tiles, the notices — is one file:
**`assets/portal.json`**. No server setting, no admin screen, no code. The theme ships a sample
(search shortcuts that work on any site); replace it.

```jsonc
{
  "title": { "en": "Acme portal", "ja": "社内ポータル" },       // the h1 of the home view (optional)
  "links": [                                                     // up to 8 groups
    {
      "title": { "en": "Daily work", "ja": "日々の業務" },        // the heading of the group (optional)
      "items": [                                                 // up to 24 tiles per group
        {
          "title": { "en": "Expenses", "ja": "経費精算" },       // required
          "url": "https://expenses.example.com/",                // required, see the rules below
          "icon": "file-invoice-dollar",                         // optional: a Font Awesome Free solid icon name, without "fa-"
          "description": { "en": "File a claim", "ja": "申請する" } // optional, short
        },
        { "title": "Leave rules", "url": "search?q=leave%20rules", "icon": "book" }
      ]
    }
  ],
  "notices": [                                                   // the 6 newest are shown
    {
      "date": "2026-12-22",                                      // YYYY-MM-DD, optional (an undated notice goes last)
      "title": { "en": "Year-end schedule", "ja": "年末年始の予定" }, // required
      "level": "important",                                      // "info" (default) or "important" (a red mark and the word)
      "url": "https://news.example.com/year-end",                // optional: makes the title a link
      "body": "Closed 12/29 – 1/3."                              // optional, short
    }
  ]
}
```

- **Languages.** Any text is a plain string, or an object keyed by locale (`en`, `ja`, `pt-BR`, …):
  the visitor's locale, then its language, then `en`, then the first value.
- **Addresses (`url`).** A relative path (`search?q=…`, `help`, `/wiki/`), `http`, `https`, `mailto` or
  `tel`. A web address is written with its two slashes (`https://host/…`). Anything else (`javascript:`, `data:`, `file:`, `//host/…`, `https:host`, an address with a backslash) makes the tile or the link disappear.
  `search…`, `search/advance`, `help`, `chat` and `./` are followed inside the page; an `http(s)` address
  opens in a tab of its own (`rel="noopener noreferrer"`, announced to a screen reader).
- **Safe by construction.** Every text is put on the page as text, never as HTML: a title with `<b>` shows
  the characters `<b>`. `icon` is one class name (`a–z`, `0–9`, `-`); an invalid one falls back to a link icon, a
  name Font Awesome does not know shows an empty square.
- **Limits.** Groups, tiles and notices past the limits are dropped, titles are cut at 80 characters
  (notices 120), descriptions at 140, bodies at 400.
- **A bad entry costs only itself.** A tile with no title or an unsafe address, a notice with no title
  is skipped; the rest is shown.
- **If the file is missing or broken** (404, not JSON, a server that answers an unknown file with the
  app's own page, a request that hangs for more than 8 seconds) the title falls back to the bundle's line, the
  tile and notice panels are hidden and the console says why. **Search, popular words and favorites keep
  working** (the page waits at most 1.5 seconds for the file before it is shown; the tiles then appear when it arrives).
- **Not for secrets.** A theme's files are served to anyone who can open the site — also before
  sign-in when *Login required* is on. Do not put in `portal.json` what a visitor who is not signed in
  must not read.

**How to change it.** Either unzip the theme, edit `assets/portal.json`, zip again (without a parent
folder) and upload it at **Admin → Theme** (*Set* it as the default again if asked); or edit the installed copy
(`app/themes/intraportal/assets/portal.json` under the Fess installation) in place. The file is requested
with `cache: "no-cache"`, so a reload shows the edit; no restart is needed. A re-upload of the theme
replaces your file with the one in the ZIP: keep your `portal.json` next to your build, not only on the server.

## Server settings

Nothing here is required. Two things improve what the list shows.

**1. Tags need `label` in the API response.** Fess returns a hit's `label` only when it is listed in
**both** of these settings of `fess_config.properties` (add to the values you already have, comma-separated;
restart Fess):

```properties
query.additional.response.fields=label
query.additional.api.response.fields=label
```

Without them the tag row has no labels: the file-type badge and the address line stay, nothing is
made up. The *Labels* facet in the left column works either way, as does the label filter of the Options drawer.

**2. Favorites** need the favorite setting on in **Admin → General**. Off: no star on a result, no
*Favorites* link, no panel.

**3. The popular words** come from Fess's suggest data (the popular-word API is on by default); a new
site has none until people have searched and the suggest index has been built.

Labels (**Admin → Label**) are the departments of this theme: the tags, the *Labels* facet and the
*Label* choice of the Options drawer all list them. Name them as a person would ("Human resources", not `hr`).

## Layout

```
index.html                        the single page; the sections below are shown by app.js
assets/
  app.js        boot, routes, the home view, the header (shared structure of the docuforge lineage)
  search.js     search, results, tag row, facets, pager, suggest, favorites hook
  portal.js     the home view's portal: portal.json, tiles, notices, ranked popular words, favorites list
  intraportal.js  pure helpers (DOM-free, unit-tested): the file's normalisation, safeLink, tags, favorites list
  portal.json   the editable file (this theme's only customisation point)
  styles.css    tokens (--ip-*), the shared component set, the portal layer
  theme-init.js classic script: keeps the page hidden until app.js has set it up
  api.js auth.js cache.js error.js help.js i18n.js profile.js router.js format.js markdown.js   shared core
  advance.js chat.js compat.js                                                                  docuforge lineage
i18n/messages.<locale>.json, help/<locale>.json  16 locales each
```

`router.js`, `api.js`, `i18n.js`, `help.js`, `cache.js`, `error.js`, `auth.js`, `profile.js`, `format.js`
and `markdown.js` are byte-identical to the other themes (`test/parity.test.js`). `advance.js`, `chat.js`
and `compat.js` are the docuforge copies with this theme's name in the comment (`compat.js`: the `ip-`
class prefix).

## Derivation

IntraPortal is forked from [`docuforge`](../docuforge/): the DOM contract (ids, the JSP-parity result row,
the options drawer, the login dialog) is the same, so the shared `search-*`, `popular-words`,
`loading-hidden`, `history-logout` … suites run over it. What is its own: the palette and tokens
(`--ip-*`), the header, the home view (`portal.js`, `intraportal.js`, `portal.json`), the dense result
row with its tag row, and the favorites list. See `DESIGN.md` for why it looks the way it does.

## Customising

- Tiles, notices, title: `assets/portal.json` (above).
- Brand: replace `assets/logo-head.png` (white, shown 28px high on the deep-green header) and
  `theme.yml#displayName`; the colours are the `--ip-*` tokens at the top of `styles.css`.
- Copy the directory to make another theme: change `theme.yml#name`, and the `themes/intraportal/…` paths
  in `index.html` and `portal.js` (`PORTAL_URL` in `intraportal.js`).

## Differences from the other themes (by design)

- **No dark mode.** One light design, checked for AA contrast (`test/intraportal.styles.test.js`).
- **No AI summary card.** The AI chat entry is there (`rag_chat_enabled`); the summary above the results is not.
- **Favorites list is per browser.** `/api/v2` can add a favorite but cannot list them, so the home view's
  list is what *this browser* starred. See below.

## Known limitations

1. **The favorites panel is not the server's list.** It holds the last 10 documents starred in this browser
   (`localStorage`, key `ip.favorites`, one list per signed-in user, cleared at logout). A favorite made on
   another browser, or before the theme was installed, is on the server but not in the panel. The star of a
   result is the server's truth. Removing an entry from the panel does not remove the server-side favorite
   (the API has no way to do that). An entry keeps the address the result itself links to, so a document on
   a file server (`smb:`, `file:`, `ftp:`, `s3:` …) is listed too (a browser may refuse to open `file:` and `smb:`
   from a web page, as it does from the result list); a document whose scheme the page may not link to is
   starred on the server and not listed. A session that ends **without** a logout (a timeout) leaves the list in
   the browser's storage under that user's own key: it is shown only to that user again, and is cleared by the
   next logout.
2. **A removed or renamed document stays in the panel** until you remove it there; the list stores the
   title and address of the moment it was starred.
3. **Tags need the server setting** above. Without it a hit has the address line only.
4. **Popular words are only as good as the suggest data**; the home panel is hidden while there are none.
5. **`portal.json` is public** (see above) and is read by the browser, not the server: there is no
   per-role tile. Role-specific links belong in the pages the tiles lead to.
6. **No advanced-search link inside the results header**: it is on the home band and in the Options drawer
   (it keeps the conditions of the search).

## The theme contract

How this theme meets what a theme has to do (`dev/theme-tutorial`, *テーマで対応すること*):

| The contract | Where it is met |
|---|---|
| Read `{"response": {"status": 0, …}}`, branch on `error.code`, treat a body without `response` as an error | `api.js` (shared core) |
| `X-Fess-CSRF-Token` on `POST`/`PUT`/`DELETE` (not on login); the token changes at login, logout and password change | `api.js`, `auth.js` |
| Login form when `login_required` is true or an API answers `401 auth_required`; login link by `features.login_link`; SSO (`features.sso_enabled`, `sso/`) | `auth.js`, `app.js` (`dispatchOrGate`) |
| Forced password change (`password_change_required`) as a form, also after a reload | `auth.js`, `profile.js` |
| Bot challenge (`403 challenge_required`): reload the search page, or go to `challenge_url` | `api.js` |
| `content_title` / `content_description` as the server's escaped HTML; every other field as text; results link through `go/`; `partial` with no hit is not "no match" | `search.js` (`buildResultCard`, `renderResults`) |
| Collapsed results (`collapsed_docs_count`, `collapsed_docs_group`, `collapse_group`) | `search.js` |
| Error pages from `<meta name="x-fess-error-code">` | `app.js`, `error.js` |
| Hidden until set up, not blank when a script fails | `theme-init.js`, `styles.css`, `app.js` (`main()`'s `finally`) |
| Events `fess:search:after`, `go/` links (GA4/GTM) | `search.js` |
| Relative URLs only (`<base href>`), no external host | `index.html`, all assets (`test/relative-urls.test.js`, `test/no-external-hosts.test.js`) |

## API endpoints consumed

`/api/v2/ui/config`, `/search`, `/labels`, `/suggest-words`, `/popular-words`, `/related-queries`,
`/related-content`, `/documents/{id}/favorite`, `/favorites`, `/cache/{id}`, `/chat` (when enabled),
`/auth/*`, `/health`. `portal.json` is the only other request: a static file of the theme itself.

## CSP

```
default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self';
img-src 'self' data: http: https:; connect-src 'self'; frame-src blob:; child-src blob:; base-uri 'self'
```

No inline script, no external host. `style-src 'unsafe-inline'` is for the style attributes the shared
modules set.

## Building and installing

```bash
./scripts/package.sh intraportal        # → dist/intraportal-15.11.12.zip
# Fess admin → System → Theme → upload the ZIP, then choose it as the default theme.
# (or theme.default=intraportal in system.properties)
```

## Supported locales

The same 16 as every theme: en, ja, de, es, fr, ko, pt-BR, zh-CN, hi, id, it, nl, pl, ru, tr, zh-TW.
The text of `portal.json` is yours: add the locales you need to each text (any text with no entry for the
visitor's locale falls back to `en`).

## License

Apache-2.0. See the repository `LICENSE`.
