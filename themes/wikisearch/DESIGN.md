# WikiSearch Theme — Design Document

## The reader and the job

The reader of an internal wiki is not looking for *a* page, they are looking for *the current page that
their team agrees on*. The site holds several pages on the same topic, written in different years in
different spaces, and a search engine ranks them by words, not by trust. So the page card of this theme
answers two questions the reader would otherwise open each hit to answer:

1. **Where does this page live?** — which space, which folders. The URL of a wiki is its table of contents.
2. **Can I still rely on it?** — when was it last edited, and by whom.

Everything else (the spaces navigation, the Updated filters, the sort buttons, the home shelves) is a way
to act on those two answers: narrow to a space, narrow to what was edited lately, put the latest edits first.

How the other themes of the repository differ: docsearch is a command palette over grouped hits with a
breadcrumb and a content-type icon; helpdesk is a plain link list for the public; docuforge is the neutral
documentation baseline; filesearch is a file manager. None of them has a notion of *age*, and none treats
the folders of the URL and the labels of the index as two different kinds of place.

## Information design

### Home

A left-aligned heading and the search box, then two shelves side by side (stacked on a phone):

- **Spaces** — a tile per Fess label with its page count (the label facet of one blank search). A tile opens that space.
- **Recently updated** — the six pages edited last (the same request, sorted by `last_modified`), each with
  its trail and its age, and a link to all recent updates. These links go through `go/`, so a click is logged.

Both come from **one** request (`q=` blank, `sort=last_modified.desc`, `facet.field=label`, `num=6`). A shelf the
server has nothing for stays hidden; the home view is then the search box alone.

### Results

```
 Results 1 - 10 of 41 for deploy             Sort [Best match|Recently updated]  Num  Language  Labels
 ─────────────────────────────────────────────────────────────────────────────────────────────────────
 SPACES               │ ▌ (Engineering)  eng › platform › deploy
 ▌All spaces      41  │ ▌ Rollback runbook                                   <- serif title, 2 lines at most
   Engineering    28  │ ▌ This runbook lists the exact deploy steps ...      <- excerpt, hit words marked
   IT and Security 9  │ ▌ ▂▄▆█ Updated 9 hours ago · by Alice · PDF
   Product         4  │ ▌ [copy] wiki.example/eng/platform/deploy/...
 UPDATED              │ ▌ 476 bytes  Cached
 ▌Any time        41  │
   Past week       5  │
   Past month     12  │
   Past year      30  │
 (groups the server configures)
```

The left column is **navigation**, not a facet box: it is drawn as a tree of the site (a rule on the left, the
chosen entry marked by a bar and a tint), every entry is a real link, and a choice lives in the address
(`fields.label`, `ex_q`), so it can be shared and survives Back.

### The page card

| Part | What it says | Source | Without it |
|---|---|---|---|
| Space chips | which spaces the page is in; press to filter | hit `label` (needs `query.additional.*response.fields=label`) | no chips |
| Trail | the folders above the page | `url_link` / `url` | no trail |
| Title | the page, in a serif face (system stack) | `content_title` / `title` | the URL |
| Excerpt | where the words are | `content_description` | the digest |
| Meter, "Updated 3 days ago" | how fresh | `last_modified`, then `created` | no meter |
| Flag "May be outdated" | not edited for more than a year | the same | none |
| "by Alice" | who edited it last | `last_modifier` | none |
| Kind badge | PDF, Word, Excel, PowerPoint, text, file | `filetype` | none for a web page |
| Rail | the age as a colour on the left edge of the card | the same | transparent |

**Why the host is not in the trail.** On one wiki every hit has the same host, so it would be the same word
at the start of every trail. It is shown only when the hits on the page come from more than one host.

**Why a trail from the URL and chips from the labels.** They are different information. A label is a decision of
the administrator (this path belongs to the space *Engineering*); the folders are the author's own structure
inside it. The chip is the coarse filter, the trail the fine position.

**Freshness is four bands, not a date.** `fresh` (14 days or less), `recent` (90), `aging` (365), `stale`
(older). The meter is four ascending bars, so the band is readable by shape alone (colour is not the only
cue), the rail repeats it at card scale, and the words say it in the language of the page. Only `stale`
gets a flag in words: a warning on every card would mean on none.

**The date is the page's.** `last_modified` is the date of the page; `timestamp` is when the crawler came
by, so it would call a ten-year-old page "new". The server's own *Time stamp* facet group (`timestamp:[now/d-1d TO *]`)
is therefore not shown, and the Updated filters ask about `last_modified` instead.

## Design language

| Property | Value |
|---|---|
| Idea | a handbook: paper, ink, a green that reads as "current", serif page titles |
| Paper / card | `#FAF8F3` page, `#FFFFFF` card, warm stone neutrals (`--wk-zinc-*`) |
| Accent | evergreen `#0E6B50` (hover `#0A5440`, tint `#E3F1EA`) |
| Bar on top | deep evergreen `#0F2F26` with a 3px evergreen rule; the (white) header logo sits on it |
| Page titles | system serif stack (Iowan Old Style, Palatino, Charter, Georgia, Hiragino Mincho, Yu Mincho, Noto Serif CJK) |
| Interface | system sans stack |
| Corners | 3 / 6 / 10 / 14 px, pill for chips |
| Highlight | the hit words get a marker stroke under them (`#FFE58F`), not a heavier face |

No font file, no external request: the CSP needs no `font-src` entry for the theme's own text. (Font Awesome
Free is the one self-hosted font, as in the other themes.)

### Freshness colours (rail and bars)

| Band | Colour | Contrast with the card |
|---|---|---|
| fresh | `#1E7A3C` | 5.4:1 |
| recent | `#5B7F2B` | 4.7:1 |
| aging | `#9A6B00` | 4.7:1 |
| stale | `#8C8279` | 3.8:1 |

These mark a state and the card says it in words, so 3:1 is the bar; all four clear it.

### Space colours

Six pairs (background / text), each 7:1 or more, picked from the label value so a space keeps its colour
on every page: green, blue, plum, ochre, teal, rose (`.wk-tone-0` … `.wk-tone-5`).

### Contrast (WCAG 2.1 AA, checked in `test/wikisearch.styles.test.js`)

| Pair | Ratio |
|---|---|
| body text `#292524` on paper | 14.3:1 |
| muted text `#57534E` on paper | 7.2:1 |
| faint text / separators `#6B6560` on paper | 5.4:1 |
| link `#0E6B50` on paper | 6.1:1 · on its tint 5.6:1 |
| white on the primary button | 6.5:1 |
| "May be outdated" on its tint | 5.4:1 |
| bar text `#D8E6E0` on the bar | 11.2:1 |

The theme has a **light palette only**, as 8 of the 11 existing themes do; `prefers-color-scheme` is not read.
Targets (sort buttons, chips, the copy button, navigation entries) are 24px or more.

## Delta from docuforge

WikiSearch is copied from `docuforge` and keeps its SPA core (`api`, `auth`, `router`, `i18n`, `help`, `cache`,
`error`, `profile`, `format`, `markdown` byte for byte; `advance`, `chat`, `compat` with a theme name on line 2).

| Area | Change |
|---|---|
| `styles.css` | new tokens (`--wk-*`), system serif/sans stacks, the page card, the navigation, the sort buttons, the home shelves; the dark docs bar becomes the evergreen bar; the Bootstrap utilities are kept |
| `index.html` | the home view (heading, box, two shelves), the toolbar that holds the count and the sort buttons, a labelled navigation `<aside>` |
| `search.js` | `buildResultCard` (lead, meta), `renderOptionsBar` (sort buttons), `renderFacets` (spaces, Updated), `renderActiveChips`, `renderHomeShelves`, `goSearch` / `searchHref` (the address is the state), the three Updated clauses in `facet.query` |
| `wikisearch.js` | new: the pure helpers (trail, freshness, relative age, spaces of a hit, navigation entries) |
| `app.js` | one call: `search.renderHomeShelves()` from the home view |
| `theme-init.js` | the classic script that holds the page back; the rule in `styles.css` leaves the login dialog alone so its focus works |
| `i18n/`, `help/` | the keys `wiki.*` and the help section `wiki` in all 16 locales |

## Maintenance note

Port upstream fixes from `docuforge` rather than copying wholesale. The shared core files stay byte-identical
(`test/parity.test.js`); `search.js` follows docuforge's except in the functions listed above.
