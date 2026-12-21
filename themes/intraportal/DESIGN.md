# IntraPortal Design System

## Overview

IntraPortal is the search page of an **intranet portal**: the page people open first in the morning,
use to reach the tools they use every day, and use to find the one document they half remember. Its
information design follows from that, and it is what separates it from the other themes of this
repository:

- It is a **portal before it is a results page.** The home view is a dashboard of the organisation's
  own links and notices; the search sits above it and is the first thing on every page.
- The content that makes a portal a portal — the tiles, the notices, the portal's name — is **owned by
  an editor, not by the server**: one JSON file in the theme (`assets/portal.json`). Nothing else in this
  repository asks the site owner to edit a file to make the home page theirs; nothing here asks them to
  change a server setting either.
- A result is a **row in a dense list**, not a card or a paragraph: people on an intranet scan titles
  and *who owns this* — the department or area — before they read a word of the excerpt.

This document describes the actual design of the `intraportal` theme (`assets/styles.css`,
`assets/portal.js`, `assets/intraportal.js`, `assets/search.js`, `assets/app.js`, `index.html`). It is an
original work written for this theme.

## How it differs from the neighbours

| Theme | Its centre of gravity | What IntraPortal does differently |
|---|---|---|
| `docuforge`, `docsearch` | Documentation: a facet sidebar or a ⌘K palette, breadcrumb cards, an accent that is blue or indigo. | IntraPortal's home is not a logo and a box: it is two columns of the organisation's own links and notices. A result carries department tags instead of a breadcrumb. No command palette. |
| `helpdesk` | A public site's answer finder: a navy hero with a search box, category tiles **generated from the labels**, a link list, a text-size control, an AI summary. | The tiles here are **hand-written** (title, address, icon, description, in the visitor's language) and may point anywhere, not only to a label's search; the notices and the ranked popular words share the page; the search is a band at the top, not a hero. No text-size control, no AI summary. |
| `filesearch` | A file manager: a folder tree, details/tile views, a preview pane. | Nothing about folders or files: the unit is a *document of a department*. |
| `storefront` | Product cards with price and stock. | Dense rows; a label is a department, not a brand. |
| `mosaic`, `semanticlens`, `nomadkit`, `rawblock`, `voicebox`, `codesearch` | Galleries, hybrid search, brand languages, code. | — |

## Information design

### The home view

```
┌────────────────────────────────────────────────────────────┐
│ header: logo · (search is below) · Favorites · Login · Help │  deep green
├────────────────────────────────────────────────────────────┤
│ band:   <h1>  the portal's title (portal.json "title")      │  pale green
│         [ search box ........................ ] [ Search ]  │
│         Advanced search · Options                           │
├───────────────────────────────────────┬────────────────────┤
│ GROUP HEADING                          │ NOTICES            │
│ ┌ tile ┐ ┌ tile ┐                      │  date  [Important] │
│ ┌ tile ┐ ┌ tile ┐                      │  Title  — body     │
│ GROUP HEADING                          │ POPULAR SEARCHES   │
│ ┌ tile ┐ ┌ tile ┐                      │  1 …  2 …  3 …     │
│                                        │ FAVORITES          │
└───────────────────────────────────────┴────────────────────┘
```

- **Search first.** The band is the top of the page content; the header carries only the way around
  (brand, Favorites, sign-in, help). On every other view the search box moves into the header, so the
  search is at the top of every page and never has to be looked for.
- **Tiles are navigation, notices are news, popular words are crowd wisdom, favorites are mine.** Four
  panels, four jobs, each with its own shape — a tile has an icon and is a button-sized target; a notice
  has a date and an importance; a popular word has a rank; a favorite has a remove control — so they are
  not mistaken for one another.
- **The editor's file is the source of the left column and of the notices.** Tiles are grouped under
  headings the editor writes (an unnamed group still gets a visually hidden heading, so the outline is
  complete). The title in the band is the portal's name (the h1); without one the bundle's line is used.
- **Nothing breaks when the file does.** A missing, unreadable, or invalid file leaves the two panels hidden;
  the search band, the popular words and the favorites stay. The layout follows: with no tiles the side
  panels spread over the full width (`.ip-grid--solo`).
- **The page does not change after it is shown.** `main()` starts reading `portal.json` while the
  session is checked and waits for it (at most 1.5 s) before the page is revealed, so the h1 and the tiles
  are in the first paint instead of replacing the bundle's line a moment later.

### The result list

```
Title of the document (link)
[ Department ] [ Area ]  PDF          <- tag row: the labels of the hit, then the file type
excerpt, two lines, the words highlighted …
host / folder / page.html   (copy)    <- the address
2026-12-16 06:40 · 529 B · Cached · ☆ <- date, size, views, cache, the star
```

- One row per document, separated by a hairline; no card, no shadow. Ten rows fit where three cards would.
- **Tags are the departments.** The labels of the hit by their display names (`label_options`, so the
  language of the visitor); at most four; the file type as an outlined badge (not shown for a plain web
  page, which is almost everything). The tag row is the **only** place the layout reads `label` from
  the hit; without the server setting (README) the row is simply absent — the address line is what
  says where the page lives.
- The facet column is a narrow list on the left (15rem) with the same hairlines; on a phone it is the
  *Filter* panel. A chosen label is shown by its display name in the chip above the list, not by its value.
- A search that fails (400, 5xx, a dropped connection) takes the previous results off the page: they answered another question.
- On a phone the excerpt is one line and the info line is behind *More* (the JSP pages did the same).

### Favorites

The server can **add** a favorite but has no call that lists them. The home view therefore keeps a
list **in the browser**: starring a result puts `{id, title, url}` in `localStorage` (key
`ip.favorites`, one list per signed-in user, 10 entries). The list is cleared at logout and is never
shown to a different signed-in user. An entry keeps the address the result links to (also a file server's
`smb:` / `file:` address; the `/go/` link of one search would be dead tomorrow). It is labelled as what it is
("Documents you starred in this browser"). An empty list says how to fill it. The panel is drawn before and
independently of `portal.json`: a request for the file that hangs must not hide it. The alternative — pretending the panel is the server's
list — was rejected: a favorite made elsewhere would silently be missing.

## Visual language

### Tokens (`--ip-*`, `:root` in `styles.css`)

| Token | Value | Role |
|---|---|---|
| `--ip-primary` / `-hover` / `-subtle` | `#0F6B4F` / `#0A5440` / `#E3F0E9` | Buttons, links, tile accent, tags |
| `--ip-zinc-900` | `#0E3A2D` | Header, drawer (the white logo of every theme needs a dark bar) |
| `--ip-zinc-800` … `-100` | `#1C2A24` … `#EDF2EE` | Text, secondary text, lines (green-grey neutrals) |
| `--ip-bg` / `--ip-band` | `#F1F5F2` / `#DDEBE3` | Page / the search band |
| `--ip-edge` | `#6B7F75` | The edge of a form control (3:1 on white and on the band) |
| `--ip-error` | `#B3261E` | The *Important* mark (white on it 6:1) |
| `--ip-warning` | `#9A5A00` | A starred document (amber, 5:1 on white) |

Every text/background pair the stylesheet uses was computed (WCAG relative luminance) and
`test/intraportal.styles.test.js` re-checks them from the stylesheet itself: body text 7:1 or better, all
other text 4.5:1 on white, on the page and on the band.

**Why green.** The neighbours are blue (docuforge, helpdesk), indigo (docsearch), teal (filesearch),
purple (mosaic, semanticlens, storefront), sand (nomadkit), black (rawblock, voicebox). A calm forest green
reads as "internal, and ours" and leaves red and amber free for the one thing that must stand out on
a portal: an important notice.

### Type, shape, layout

- Font: the system's own (`"Hiragino Sans"`, `"Yu Gothic UI"`, `"Noto Sans JP"`, Meiryo, `system-ui` …).
  No web font: the CSP forbids an external host and a bundled CJK font is megabytes.
- Squarer than docuforge: radii 3–5px; hairlines, no shadows except on the suggest list.
- One width for the header, the home and the results: `.container` is 66rem from 992px up — a portal
  reads as a column, not as a wall.
- Small caps headings (`.8rem`, `+.06em` tracking) for the group titles and the panel titles: they label,
  they do not shout; the tiles and the h1 carry the weight.

## Components

- **Header** (`.ip-header`): deep green; brand (the white logo), search box (hidden on the home view),
  *Favorites* (when the server has favorites on), user menu, AI search (when enabled), help. Not a new
  structure: the same `nav.navbar` the shared modules and tests expect, restyled.
- **Search band** (`.ip-band`): the h1, a 3rem input joined to a *Search* button, the *Advanced search* and *Options*
  links as text (the Options drawer is the shared one: page size, sort, language, label, location).
- **Tile** (`a.ip-tile`): a 56px-high link with a 32px icon square, the title, and a two-line description (not
  shown on a phone). An address outside the site opens in a new tab and says so to a screen reader.
- **Notice** (`li.ip-notice`): a `<time>`, an *Important* badge (a word, not only a colour) on a red
  rule, the title (a link when the notice has an address), a short body.
- **Ranked popular words** (`ol.ip-rank`): numbers from a CSS counter, the first three in the accent colour.
- **Result row, tag row, facet list, pager**: as above; the pager and the offcanvas filter panel are the shared components.

## Safety of the editor's file

`portal.json` is treated as untrusted data even though an administrator writes it:

- every string goes in through `textContent` — there is no `innerHTML` for it anywhere;
- an address passes `safeLink()` (relative, `http`, `https`, `mailto`, `tel`; nothing else, no control characters,
  no backslash, no scheme-relative `//host`; a relative address must resolve to the page's own origin);
- an icon is one `[a-z0-9-]` class name;
- counts and lengths are bounded (8 groups, 24 tiles, 6 notices, titles 80/120 characters);
- one bad entry is dropped, not the file; a file that is not an object is an empty portal;
- the request is `cache: "no-cache"`, so an edit is seen on the next load.

`test/intraportal.portal.test.js` and `test/intraportal.home.test.js` check each of these.

## Accessibility

- WCAG 2.1 AA contrast (above); focus is the shared `:focus-visible` outline in the accent colour.
- One h1 per view (the home's is the portal title); h2 for every panel and group; a screen-reader-only h2 for
  an unnamed group, and one ("Search results") ahead of the result titles, which are h3.
- Every control has an accessible name (search boxes have visually hidden labels, the tag list has an
  `aria-label`, the remove button names its document).
- Targets (WCAG 2.5.8, 24px): tiles 56px high, the favorites remove button 28px, the search controls 44–48px, the facet
  rows, the options-bar badges, the popular-word links, the copy-address button and the checkboxes of the advanced search
  24px or more (the last four were smaller in the docuforge lineage and are enlarged here). A text link inside a sentence is
  exempt.
- The page is hidden only until `main()` has run, and not blank if it never does (`theme-init.js`, a classic script);
  the login dialog is excluded from the hiding so that its first field takes the focus when login is required.
- Reflow: one column at 767px and below; tiles two to a row down to 340px; long words wrap (`overflow-wrap: anywhere`)
  in tiles, notices, favorites, tags and excerpts.
- No colour-only meaning: *Important* is a word; the star changes shape (outline → solid) and its name.
- Light only. Dark mode is not offered; the same decision as the other eight themes without one.

## What was kept from docuforge, and why

The DOM contract (ids and structure of the JSP-parity result row, the options drawer, the login dialog, the
suggest lists) is unchanged, so the shared behaviour — suggestions with arrow keys and IME handling, the
advanced-search link that keeps the conditions, the cached-copy viewer, logout that leaves nothing behind —
works and is covered by the shared test suites that run over every theme. The shared core modules are
byte-for-byte copies; this theme adds `intraportal.js` and `portal.js` and changes `app.js`, `search.js`,
`index.html` and `styles.css`.
