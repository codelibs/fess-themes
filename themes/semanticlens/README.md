# SemanticLens — Fess Theme (Semantic Search)

SemanticLens is a quiet, light search theme for deployments that search by meaning as well as by
words. The home page says that a question can be typed as it is, each result says how it was found,
and the page says so when a sort order leaves only word matches.

Activate it by choosing `semanticlens` under *Default Theme* in the admin UI (`/admin/theme/`), or by
binding it to a virtual host.

## Requirements

- Fess 15.11+ (`theme.yml#minFessVersion`), with semantic search enabled:
  `content_chunker.enabled=true` in `system.properties` and `rank.fusion.mode=hybrid`
  in `fess_config.properties` (with Docker, `-Dfess.config.rank.fusion.mode=hybrid` in
  `FESS_JAVA_OPTS`). The default, `keyword`, searches by words only, and a change needs a
  restart. The `docker-semanticsearch` stack is set up this way.
- To show how each result was found, set in `fess_config.properties`:
  ```
  query.additional.api.response.fields=searcher
  ```
  Leave `rank.fusion.searchers` unset so every registered searcher takes part.

The home page's headline promises a search by meaning; use this theme only where one is configured.

## What the pages show

### Home

A short headline and subline, and one search box with the search-options button and the submit
button inside it. The box shows a neutral prompt (`home.placeholder`). There are no example queries:
which questions find something depends on what a deployment crawls. Popular words are not shown on
the home page.

### Results

When a hit carries the `searcher` field, a small dot and a label above its title say how it was
found:

| Label | `searcher` |
|---|---|
| Matched words | `default` |
| Close in meaning | `semantic_chunk` |
| Words and meaning | both |

`semantic`, the name of the `fess-webapp-semantic-search` plugin of Fess 15.7 and earlier, is read
like `semantic_chunk`. A name the theme does not know is shown as it is.

When at least one hit on the page was found by meaning, the status line adds "Includes results found
by meaning". Without the `searcher` field none of this appears, and the theme works as a general
search theme.

### Sorting

Fess adds a sort value to the query as `sort:…` and leaves the vector search out of a query that
has one, except `score.desc`, which asks for relevance order. The theme sends relevance order as
**no sort at all**:
`sort=score.desc` stays in the page URL and the search-options drawer (where it also overrides an
administrator's default sort) but is not sent to `/api/v2/search`. Every other value, including a
bare `score` (ascending in Fess), is sent, and the results then show "While sorting, only word
matches are searched." with a **Sort by relevance** button — also when nothing was found.

The notice is not shown for a request that words alone answer in any order: a blank query, the
documents of a collapsed group, or a location filter. An advanced-search URL (`as.*`) shows it only
when Fess has words to embed: `as.q` or `as.oq`, without a phrase (`as.epq`), an excluded word
(`as.nq`) or a title-only or URL-only search (`as.occt`), and `q` is ignored beside those conditions.

The API reports no flag for semantic search, so the only thing the theme takes as a sign that a
deployment has none is hits that carry no `searcher` field: while the latest hits carry none, the
notice is not shown. Results that matched words only are no such sign, since another query may well
be answered by meaning. It follows that a deployment that exposes `searcher` without searching by
meaning shows the notice too, and that one that searches by meaning without exposing `searcher`
never shows it.

### When the results cannot be shown

A partial answer with no hit (the search engine or a searcher could not be reached, or the search
timed out) says nothing about whether a document matches. The page says that the results cannot be
shown and offers **Try again**. A partial answer with hits keeps them, under a warning.

## Which searches use meaning

Since Fess 15.9 the field conditions of a query — a sidebar option (`filetype:…`, a `timestamp` or
`content_length` range), a label — are applied to the vector search as a filter and only the free
text is embedded, so a filtered search keeps its meaning matches. The theme sends the query as
typed.

Fess answers these searches by words only:

- with a sort order other than `score.desc` (see [Sorting](#sorting));
- a quoted phrase, a range, a boost or a negation in the free text;
- `allintitle:` / `allinurl:`;
- a wildcard with no letter or digit (a lone `?` or `*`) — a wildcard beside letters or digits, such
  as `crawl*` or a question ending in `?`, is embedded as text;
- free text OR-ed with a field condition, or a query with field conditions only;
- a location filter, and the documents of a collapsed group;
- pages past the fusion window (`rank.fusion.window_size`) of a search that Fess fuses itself, as
  `rank.fusion.mode=legacy` always does. With engine-side fusion, a page past
  `rank.fusion.pagination_depth` is refused with an error instead.

## Filter sidebar

The sidebar always shows **File type**, **Updated** and **Size**, taken from
`GET /api/v2/ui/config` (`filetype_options` and `facet_views`), so the groups do not depend on the
query. Their rows are checkboxes without counts; checked rows of one group are alternatives and are
joined with `OR`. The label group is built from the response's `label` facet and shows counts.

## Layout

```
semanticlens/
├── theme.yml             # manifest (kind: StaticTheme, name: semanticlens)
├── index.html            # SPA shell
├── thumbnail.png         # shown in /admin/theme/ (512×320 screenshot of the results page)
├── assets/
│   ├── compat.js         # Bootstrap-JS-API shim
│   ├── theme-init.js     # classic head script: hides the page until app.js has set it up
│   ├── styles.css        # self-contained stylesheet (no Bootstrap)
│   ├── app.js            # entry point
│   ├── search.js         # search, provenance, sort notice, unavailable state, filters
│   ├── logo.png          # header logo (the Fess logo, for a light background)
│   └── logo-head.png     # the white Fess logo every theme carries; not used by this theme
├── i18n/                 # 16 message bundles
└── help/                 # 16 help bundles
```

## Customise / repackage

```bash
cd repos/fess-themes
./scripts/package.sh semanticlens
# Produces dist/semanticlens-<version>.zip
```

Upload the ZIP via `/admin/theme/` or place it in Fess's theme directory.
