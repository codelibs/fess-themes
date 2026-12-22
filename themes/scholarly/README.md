# Scholarly — Fess Theme for Literature and Library Search

Scholarly is a **self-contained** Fess theme for searching papers, books, theses, reports and other
scholarly material: a result is a **bibliographic record** (type badge, title, authors, publisher and year,
abstract, DOI), the left column refines by **year, type, author and subject**, the order can be **newest
first**, and every record can hand out its **citation** as plain text or BibTeX, built in the browser.

It is derived from the `docuforge` theme (page shell, suggest, advanced search, login, profile, help, chat,
favorites, related searches — unchanged in behaviour) and replaces its result list, its facet sidebar and its
look. It has **no Bootstrap** and loads **no web font**: the book face is the system serif stack.

Requires Fess 15.11+. It works on a stock Fess; the catalogue fields below make it a catalogue.

## Installation

```bash
cd repos/fess-themes
./scripts/package.sh scholarly
# Produces dist/scholarly-<version>.zip
```

Upload the ZIP via **Admin > Theme** (`/admin/theme/`) and choose it under **Default Theme** there.
`theme.default` is a **system property**: it can also be set in `system.properties` or with the JVM option
`-Dfess.system.theme.default=scholarly` (read only while `system.properties` has no `theme.default` key).

## What it does

| Feature | Notes |
|---|---|
| **Record** | Kicker badge (the kind of item, else the file format), the title as a link through `go/` (so the click is logged), the authors (the first three, then "et al."), the publisher and the year in italics, the abstract (`content_description`, three to four lines), where the document is (`site_path`) with a copy-link button, and the actions **Cite**, **DOI**, **Cached**, similar documents, favorite, size and views. |
| **Cite** | Opens a panel under the record: the reference as **Text** (`Authors (Year). Title. Publisher. DOI-link`) or **BibTeX**, in a read-only box that takes the focus, with **Copy citation**. Escape and Close return the focus to Cite. Nothing is sent to the server. See "Citations". |
| **Refine column** | **Year** (a timeline of at most ten bars, each a button named "Records in 2019: 12"), **Type**, **Author**, **Subject** (the labels), then any other facet field, then the facet groups the server defines (Updated, Size, File type). A value of a long list shows the first eight and "Show more"; a selected value is always shown. A selected value is marked by a bar, bold and `aria-current`, not by colour alone. Several authors or subjects combine (each narrows further); one year or range at a time. |
| **Sort** | A "Sort by" select in the toolbar: Relevance, **Newest first**, **Oldest first**, then the server's other options. It searches again on change, keeping the query and filters. |
| **Subjects on the home page** | The labels of `/api/v2/labels` (named as the administrator named them, filtered by role) as links to their records. Nothing is shown while there are none. |
| **Title** | The highlighted `content_title`; when the server cut it short (`response.max.title.length`, 50 by default) the whole `title` is shown instead, without highlight. |
| **Everything else** | Suggest combobox, advanced search, login / SSO, profile, help, error page, language and page-size options, pagination, related searches, AI chat entry — as in `docuforge`. |

## Where each part of a record comes from

Nothing is invented: a part the hit does not have is left out, not shown empty.

| Part of the record | Field of the hit | When it is missing |
|---|---|---|
| Title | `content_title` (highlighted), `title` when `content_title` is cut short or missing, then `url` | — |
| Authors | `author`: a multi-valued field, or one string in which authors are separated by `;`, `\|` or a line break (a comma is part of a name and never splits) | no author line; the Author group is not in the column; the citation starts with the title |
| Publisher | `publisher` (journal, press, repository, institution) | no publisher in the line |
| Year | `pub_year`: **store four digits** (`2019`). The record line also reads a year out of longer text (a stored `2019/05/12` shows as 2019), but the timeline and the year filter ask the server for `pub_year:2019`, which a stored `2019/05/12` does not match; the `field.script` below keeps the first four characters | the line says "Updated <date of `last_modified`>" instead, and the citation says "(n.d.)" — the last change of a file is never presented as the year of publication |
| Type | `doc_type`: `article`, `book`, `chapter`, `thesis`, `report`, `conference`, `preprint`, `dataset`, `web` (and aliases such as `journal-article`, `dissertation`, `inproceedings`, `working-paper`); any other value is shown as written | the badge names the file format (`filetype`: "HTML", "PDF", ...); no badge when there is none |
| DOI | `doi`: bare (`10.1000/xyz`), `doi:...` or a doi.org link | no DOI button; the citation links the document |
| Abstract | `content_description` (Fess's highlighted extract, **not** the whole abstract), else `digest` | — |
| Place | `site_path`, `site`, `url` | — |
| Subject | the facet `label` (and `/api/v2/labels` on the home page); `label` is **not** in the default API response, so a record does not print its subjects | — |

## Server settings

On a stock Fess the theme shows file-format badges, the date of the last change and the Subject facet. To get
authors, years, types, DOIs and the timeline, give the documents the five fields and let the API return,
search, facet and sort them. Add to `fess_config.properties` (restart Fess):

```properties
query.additional.response.fields=author,publisher,pub_year,doc_type,doi
query.additional.api.response.fields=author,publisher,pub_year,doc_type,doi
query.additional.search.fields=author,publisher,pub_year,doc_type,doi
query.additional.facet.fields=author,publisher,pub_year,doc_type
query.additional.sort.fields=pub_year
query.additional.not.analyzed.fields=author,publisher,pub_year,doc_type,doi
query.facet.fields=label,doc_type,author,pub_year
response.max.title.length=300
```

`query.additional.response.fields` fetches a field from the index and `query.additional.api.response.fields`
lets `/api/v2/search` return it: both are needed. What each list is for, and how it fails:

- **`search.fields` — omit a field and `author:"Lovelace, Ada"` does not fail.** The field name is dropped and
  the rest is matched as text against the default fields, so the facet click returns wrong results.
- `facet.fields` — else the search is refused ("Invalid facet field"). `query.facet.fields` names the facets
  to show; the theme learns them from `facet_fields` of `/api/v2/ui/config` and asks for each. **`pub_year` in
  `query.facet.fields` is also what tells the theme that the year is there**: only then does "Newest first" sort
  by `pub_year`. Without it, it sorts by the last change of the document.
- `sort.fields` — else sorting by `pub_year` is refused (the page shows the server's message).
- `not.analyzed.fields` — the five fields are exact values (keywords), not text.
- `response.max.title.length` — optional; the theme shows the whole title anyway when it was cut.

**The index mapping.** Facets and sorts need `keyword` fields. Fess does not guess them from a name; a field that
a document introduces first becomes analysed text with a `.keyword` sub-field, which cannot be faceted by its name.
Add the five fields to the index before the first crawl that fills them — either in your own `doc.json`
(`fess_indices/_<type>/fess/doc.json` with `search_engine.type=<type>`, as for the `storefront` theme) or on the
running index:

```bash
curl -XPUT 'http://localhost:9200/fess.<date>/_mapping' -H 'Content-Type: application/json' -d '
{"properties":{"author":{"type":"keyword"},"publisher":{"type":"keyword"},"pub_year":{"type":"keyword"},"doc_type":{"type":"keyword"},"doi":{"type":"keyword"}}}'
```

(`fess.<date>` is the index behind the `fess.search` alias.) A field that already holds documents as text has to be
re-crawled into a new index. A keyword `pub_year` sorts correctly as long as every value is four digits.

### Getting the fields from crawled pages

Use the **config parameters** of a Web crawl configuration. This reads the Highwire / Dublin Core tags that
repositories put in their pages:

```
field.xpath.author=//META[@name='author']/@content
field.script.author=value == null ? null : Java.to(value.split(';').map(function (s) { return s.trim(); }), 'java.lang.String[]')
field.xpath.pub_year=//META[@name='citation_publication_date']/@content
field.script.pub_year=value == null ? null : value.toString().substring(0, 4)
field.xpath.publisher=//META[@name='citation_publisher']/@content
field.xpath.doc_type=//META[@name='DC.type']/@content
field.xpath.doi=//META[@name='citation_doi']/@content
```

Things that cost an afternoon (all measured on Fess 15.11 with the default JavaScript script engine):

- **The XPath joins every matching node with a space.** One `<meta name="citation_author">` per author arrives as
  `Okafor, Ngozi Lindqvist, Emil` and cannot be split again. The page has to hold the authors in **one** element,
  separated by semicolons (`<meta name="author" content="Okafor, Ngozi; Lindqvist, Emil">`), which the script above
  splits into a multi-valued field. That is also what makes the Author facet list people and not whole author lines.
- **The script has to return a Java array** (`Java.to(..., 'java.lang.String[]')`). A plain JavaScript array makes the
  crawler fail to store the page ("Class is not registered ... ScriptObjectMirror"), and the page is lost from the index.
- `citation_publication_date` is a full date; the script keeps the year, which is what the timeline and the sort use.
- A data store (database, CSV, JSON ...) fills the same five fields from its own columns; make `author` a list there.

## Citations

Built in the browser from the record the card shows (`assets/scholarly.js`); names are written as the catalogue holds
them, the theme does not guess a family name.

- **Text:** `Lovelace, Ada; Babbage, Charles (1843). Notes on the Analytical Engine. Taylor's Scientific Memoirs. https://doi.org/10.1000/xyz`.
  Without authors the title comes first. Without a year it says `(n.d.)`; a record with neither a year nor a DOI (a web
  page) ends with `Retrieved <today>, from <link>`. The link is the DOI when there is one, else the address of the document.
  The words "n.d." and "Retrieved ... from ..." are translated.
- **BibTeX:** `@article` (the publisher is the `journal`), `@book`, `@incollection` and `@inproceedings` (the publisher is the
  `booktitle`); every other kind is `@misc`. The key is the family name of the first author, the year and the first long word of
  the title in ASCII (`lovelace1843notes`; `ref…` for a name that has no ASCII letters). Characters BibTeX reads as markup are
  escaped; the DOI and the link are written as they are; a page with neither year nor DOI gets `urldate`.

## URLs

Every state is in the address bar, so a record list can be shared and reloaded. The selections are `ex_q` clauses:
`ex_q=author:"Lovelace, Ada"` (quoted when the value needs it), `ex_q=label:computing`, `ex_q=doc_type:article`,
`ex_q=pub_year:2019` or `ex_q=pub_year:[2010 TO 2019]`, with `sort=pub_year.desc`.

## Differences from the other themes

Deliberate, not gaps:

- Light only: there is no dark mode.
- The year is one contiguous selection (a bar, or a bucket of 2, 5, 10, 20, 25, 50, 100, 200, 250, 500 or 1000 years); two separate
  years cannot be combined, because the clauses of a facet are ANDed and a document has one year.
- While years are chosen, the bars are drawn from the results of that choice, year by year when they span ten years or fewer, and pressing
  any of them clears the choice; narrowing to one year inside a chosen range is not offered. To look at one year, press the bar of a
  single year before choosing a range, or clear the range with its chip and press that year.
- No list/grid toggle, no AI summary card (the chat entry of `docuforge` stays).
- The timeline can show at most ten bars so that each is a control of at least 24 × 24 px.
- Sorting by title or author is not offered: the theme adds Newest first and Oldest first to the sort options the server sends and nothing else.
- The abstract is Fess's extract around the query words, not the stored abstract.

## Layout

```
scholarly/
├── theme.yml  index.html  thumbnail.png
├── DESIGN.md                  rationale (not shipped)
└── assets/
    ├── scholarly.js           pure helpers: the record of a hit, citations, timeline, ex_q clauses, sort options
    ├── search.js              results: records, the Cite panel, the refine column, sort (own copy of docuforge's)
    ├── app.js  styles.css  compat.js  theme-init.js  advance.js  chat.js
    └── api.js auth.js cache.js error.js format.js help.js i18n.js markdown.js profile.js router.js   (shared, byte-identical)
```

`i18n/messages.<locale>.json` and `help/<locale>.json` exist for the 16 locales; the theme adds 40 `scholarly.*` messages and a "Citations" help section.

## Theme contract (what the Fess theme tutorial asks for)

| Contract | Where |
|---|---|
| `{"response": {...}}` envelope, `error.code`, no message matching | `api.js` |
| CSRF token on `POST`/`PUT`/`DELETE` | `api.js` (`ui/config`, login) |
| Login, `login_required`, SSO (`features.login_link === "sso/"`, `sso_enabled`), logout, session loss | `auth.js`, `app.js` |
| Forced password change (`password_change_required`) | `auth.js`, `profile.js` |
| Bot challenge (`challenge_required`) | `api.js` |
| `content_title`, `content_description` are Fess's escaped HTML; every other field is text | `search.js` (`renderHighlightedSnippet`; `textContent` for the catalogue fields) |
| Result links through `go/` | `search.js` (`buildGoUrl`) |
| `partial` with no hit is "could not search", not "no match" | `search.js` |
| Collapsed hits (`collapsed_docs_count`, `collapsed_docs_group`, `collapse_group`) | `search.js` |
| Error pages (`x-fess-error-code`) | `app.js`, `error.js` |
| GA4 / GTM events (`fess:search:after`, the `go/` links) | `search.js` |
| The page stays hidden until the theme has set itself up (the login dialog does not) | `theme-init.js`, `styles.css`, `app.js` |

## Tests

`test/scholarly.*.test.js` (run with the suite of the repository): the helpers with and without catalogue fields, the record card
(a catalogue field is never markup), the Cite panel, the refine column, the sort, the home page, the page shell, and the stylesheet
(WCAG AA contrast of the palette, 24 px targets, nothing loaded from outside).

## CSP

`index.html` ships `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; ...`: no CDN, no external
font, no inline script. Font Awesome ships in `assets/vendor/`.

## License

Apache-2.0.
