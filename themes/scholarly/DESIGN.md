# Scholarly — design rationale

The other themes of this repository answer "which document?" (docuforge, docsearch, helpdesk), "which file?"
(filesearch), "which product?" (storefront), "which picture?" (mosaic). A reader of a library catalogue asks a
different question: **"which work is this, who wrote it, when, and how do I cite it?"** The answer is a record,
not a snippet with a link. Scholarly is designed around that one question.

## Principles

1. **A result is a bibliographic record.** The order of its lines is the order in which a reader decides:
   *what kind of thing* (the badge above the title), *its title*, *who* (authors), *where and when* (publisher,
   year), *what it says* (the abstract), *where it is* (the address), and last the *actions* (Cite, DOI, cached copy).
   The title is a book-face serif at the largest size of the page; the authors are the only bold text in the record.
2. **Citing is a first-class action.** Cite is the first button of every record, not a menu item, and it works
   with nothing but what the record already holds, in the browser, with no request. Plain text and BibTeX cover what
   people actually paste (a document and a reference manager).
3. **The year is a distribution, not a filter list.** Facets of years as a list of numbers hide the one thing a
   researcher looks at: how the literature is spread in time. A timeline of at most ten bars shows the spread and
   narrows with one press.
4. **Degrade, never invent.** Fess documents do not carry authors or years unless a deployment fills them. Every
   part of the record is optional and left out when missing, and the page never presents something else in its place:
   without `pub_year` the line says "Updated <date>" (the last change of a file is not the year of publication) and the
   citation says "(n.d.)"; without `doc_type` the badge names the file format; a record with nothing at all is still a
   title, a place and a Cite button. The same code serves a stock Fess and a catalogue.
5. **Refine in the order a literature search is refined**: when (year) → what kind (type) → by whom (author) →
   on what (subject) → the server's own groups (period, size, file type). Authors and subjects combine (a paper can
   have both); the year is one contiguous selection (a work has one year, so two years would find nothing).

## What differs from the nearest themes

| | docuforge | helpdesk | storefront | **scholarly** |
|---|---|---|---|---|
| Unit of a result | a page with a snippet | a link with a place and a date | a product card | a **record**: kind, title, authors, venue, year, abstract |
| Most visible text | the title in a sans face | the title, large, plain | the price | the title in a **book face**, the authors in bold |
| Facets | a list per group; counts as badges | one "Narrow down" column | counts as bars | **the year as a timeline**, then plain lists with counts as numbers; a long list folds |
| Sorting | in the options drawer | a select | price / rating | a select in the toolbar: **newest / oldest first**, by `pub_year` when the deployment has it |
| First action on a result | copy the URL | copy the URL | — | **Cite** (text / BibTeX) |

The look follows from the unit: ink on parchment with one oxblood accent and a brass rule under the masthead; **square corners, ruled lines and no
shadow**, because a catalogue is printed matter, not a stack of cards.

## The record

```
[ARTICLE]                                      kicker: the kind of item; outline badge, one colour per kind (all AA)
Notes on the Analytical Engine                 title: serif, 1.32rem, the link (through go/)
Lovelace, Ada; Babbage, Charles et al.         authors: bold; first three, then "et al."
Taylor's Scientific Memoirs · 1843             publisher · year: italic, quiet
… a translation of Menabrea's memoir …         abstract: serif, up to four lines (Fess's extract)
repo.example.org/notes.pdf                     place: the address, with a copy button
[ Cite ] [ DOI ] [ Cached ]  2.0 kB · 12 views actions: outlined buttons of at least 28 px; facts in plain text
┌ Text ◉  BibTeX ○ ───────────────────────┐    the citation panel, opened by Cite: radio, read-only box, Copy / Close
```

The abstract is not a column of its own: a Fess hit has no stored abstract, only the extract around the query words
(`content_description`). The theme says so (README) and does not pretend otherwise.

## The timeline

- At most **ten bars**, each at least 24 px wide, so every bar is a real target (WCAG 2.5.8). The span of years is cut
  into buckets of 1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500 or 1000 years (so that any span of four-digit years has ten bars at most), aligned to a multiple of the width (`2010–2019`), the smallest width
  that fits. Years without records are a flat tick, not a gap.
- Each bar is a button named by its content ("Records in 2019: 12"), with `aria-pressed`; the axis shows the first and the
  last bucket only (the bars carry the rest, and the axis is `aria-hidden`).
- Heights are relative to the tallest bar and never below 4%, so a year with one record is visible. There is no vertical
  scale: the number is in the name of the bar (and its tooltip), and the bars only show the shape.
- The facet is computed within the current filters (that is how Fess facets work), so after a year is chosen the
  timeline shows that year only; the pressed bar, the chip above the results and the reset link at the foot of the column all clear it.

## Colour and type

| Role | Value | Contrast |
|---|---|---|
| Page (parchment) | `#F8F4EA` | — |
| Text | `#332E2A` | 12.2 : 1 on the page |
| Secondary text, counts, axis | `#5F5851` | 6.4 : 1 |
| Link, selected value, primary button | oxblood `#7A1E3A` | 9.2 : 1 on the page, 10.0 : 1 under white-ish text, 8.5 : 1 on its tint |
| Visited link | `#5B3E6B` | 8.1 : 1 |
| Masthead | `#43152A` with cream text `#F3E9D6` | 12.6 : 1; the Fess logo for dark bars is white |
| Search button | brass `#C9A24B` with ink text | 6.8 : 1; also the 3 px rule under the masthead |
| Timeline bars | `#9C6B79` | 4.0 : 1 against the page (graphics need 3 : 1) |
| Type badges | article oxblood, book green, chapter blue, thesis purple, report amber-brown, conference teal, preprint rust, dataset olive, web slate | each ≥ 6.3 : 1 on the page and on a panel |

`test/scholarly.styles.test.js` recomputes these from the stylesheet, so a palette change that breaks AA is red.

Type: a **book face** (`"Iowan Old Style", "Palatino Linotype", Palatino, "Source Serif 4", "Noto Serif", Georgia, "Hiragino
Mincho ProN", "Yu Mincho", "Noto Serif CJK JP"…`, whatever the system has) for titles, abstracts, the tagline and the subject
chips — the things read; the **system sans** for controls, badges, facets and the toolbar — the things used. No web font is
loaded: the CSP forbids the CDN, and a self-hosted face would add weight to a theme whose point is not a particular typeface.
CJK falls to the system Mincho / Song faces, which suit a catalogue.

## Home

The search box is the page. Under it the **subjects** (the site's labels) are a quiet row of square, serif chips — the
shelves of the library — because a reader with no query yet browses by subject. They come from `/api/v2/labels`, so they are
named as the administrator named them, filtered by role, and the section is absent when there are no labels.

## Accessibility

- Every control has a name; the bars of the timeline say what they hold; the facet values are links marked `aria-current` when
  selected (and by a bar and bold, not only by colour).
- Targets: actions ≥ 28 px, facet values ≥ 28 px, timeline bars ≥ 24 px wide and as high as the chart, chip remove buttons 24 px.
- The Cite panel is a labelled group; opening it moves the focus into the box, Escape and Close return it to Cite; the Copy
  result is announced in a `role="status"` region; if the clipboard is refused the text stays selected for the user's own copy.
- Headings: the hidden page `h1`, "Refine results" as `h2`, the title of each record as `h3`.
- The page is hidden until the theme has set itself up, except the login dialog, which a login-required site opens at once and
  which cannot take the focus while hidden.

## Not done, on purpose

- **No guessing of names.** Citation styles want "Lovelace, A." or "A. Lovelace"; a theme cannot know the family name of
  "van der Berg" or "山田 太郎". Names are printed as the catalogue holds them.
- **No claim of precision where there is none:** no year from `last_modified`, no abstract from `digest` presented as one.
- **No dark mode, no grid view, no AI summary:** a different design, kept out so that this one stays a catalogue.
- **No multi-select of years and no free range slider:** one contiguous selection covers "this year" and "this decade";
  anything finer is the query (`pub_year:[2015 TO 2018]` in the box, since the field is searchable).
