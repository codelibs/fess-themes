# SemanticLens — Fess Theme (Hybrid Search)

SemanticLens is a **self-contained** Fess theme derived from the NomadKit theme. It applies an *indigo-violet* brand palette and adds **per-result searcher badges** (keyword / semantic / hybrid) plus a **Search Composition band above results** — surfacing how each document was retrieved when the Fess deployment exposes the `searcher` provenance field.

Activate it by setting `theme.default=semanticlens` in the admin UI (`/admin/theme/`) or by binding it to a virtual host.

## Purpose

SemanticLens targets **hybrid keyword + semantic search** deployments such as the `docker-semanticsearch` stack. When rank-fusion is active and Fess is configured to expose the `searcher` field, each result is labelled:

- **Keyword** — matched by BM25 / full-text search only (`default` searcher)
- **Semantic** — matched by vector / kNN search only (`semantic_chunk` searcher)
- **Hybrid** — matched by both searchers

A Search Composition band above the results list is shown whenever at least one hit carries searcher data, making the mix of retrieval strategies immediately visible to users.

## Requirements

- Fess 15.11+ (`theme.yml#minFessVersion`), with semantic search enabled:
  `content_chunker.enabled=true` in `system.properties` and `rank.fusion.mode=hybrid`
  in `fess_config.properties` (with Docker, `-Dfess.config.rank.fusion.mode=hybrid` in
  `FESS_JAVA_OPTS`; the default `keyword` searches by keyword only, and a change needs a
  restart). Fess 15.10 and earlier have no `rank.fusion.mode` and use
  `content_chunker.search.enabled` in `system.properties` instead.
- To show searcher badges, set in `fess_config.properties` (or via Java system properties):
  ```
  query.additional.api.response.fields=searcher
  ```
  Leave `rank.fusion.searchers` unset so every registered searcher participates.
  The 15.7-era value `default,semantic` names the searcher the deprecated
  `fess-webapp-semantic-search` plugin registered; on 15.8 it excludes the core
  `semantic_chunk` searcher and silently disables semantic search.

The theme still reads the plugin's `semantic` searcher name, so badges remain correct
against an older deployment, but 15.7 is no longer supported — see
[Filters and semantic search](#filters-and-semantic-search).

## Hybrid search experience

### Per-result provenance

Each result card shows three layers of source information, all driven by the card's own `searcher` field — no aggregation:

- **Badge** (top-right of the title row) — a pill labelled Keyword, Semantic, or Hybrid with an icon, colored via `--sl-keyword/-semantic/-hybrid-subtle` + text vars.
- **Left card spine** — a 3 px colored border (`border-left`) on the `li` root, keyed to the same color var family.
- **Microcopy line** — a single `div.result-why` below the title reading "Matched by keyword / meaning / both keyword and meaning", sized at 0.78 rem.

When `searcher` is absent all three are silently omitted (graceful degradation; see below).

### Search Composition band

A full-width frosted band (`#search-composition`, `role="note" aria-live="polite"`) sits above the result list. It shows:

- The server's `record_count` total and a "results" label.
- A proportional 3-segment bar (`.comp-seg--hybrid/semantic/keyword`, widths set inline) reflecting the share of each kind on the current page.
- A plain-language verdict: "A balanced blend" / "Mostly meaning-matched" / "Mostly keyword matches" — chosen by thresholding the page tally (semantic ≥ 60% → semantic, keyword ≥ 60% → keyword, else balanced).
- A color legend (dots + labels, no numbers).

The band is hidden (`d-none`) when `searcher` is absent on all page results (non-hybrid deployments). The tally is read-only display data; it is never used to build filters.

### Count-free unified filter sidebar

The sidebar always shows three option groups — **File type**, **Updated**, and **Size** — sourced from `GET /api/v2/ui/config` (`filetype_options` and `facet_views`). This makes the groups query-independent and always populated, whatever the response's facet buckets hold: with Fess-side fusion (`rank.fusion.mode=legacy`) the buckets come from the keyword searcher alone, so a semantic-only result has none; with engine-side fusion (`hybrid` or `fusion`) they describe the fused result set.

Options are rendered as clickable `li.filter-opt` rows with a `.filter-chk` checkbox (filled when active) and a label. **No counts are shown on these rows** (only the label group, built from the response's `label` buckets, shows counts). Clicking toggles the clause in `state.facetQueries` and re-queries the server.

A **mode-aware caption** (`.facet-cap`) at the top of the sidebar states how the current page was matched and what a filter will do:

- Semantic-dominant page (semantic ≥ 60%): violet-bordered "Most results are meaning-matched. Filters apply to both keyword and meaning matches."
- Otherwise: teal-bordered "Filters apply to both keyword and meaning matches."

The caption is omitted when `searcher` is absent (standard deployments).

### Filters and semantic search

Fess 15.9 splits the assembled query before the semantic branch runs: field clauses — a sidebar option (`filetype:…`, a `timestamp` or `content_length` range), a label (`label:"…"`) — become a filter that is applied to the vector search as well as to the keyword search, and only the free text is embedded. A filtered search therefore keeps its meaning matches, restricted to the documents the filter allows, and the badges on the page show both kinds.

The semantic branch is still skipped for a sort order (`sort:…`), a quoted phrase or a wildcard in the free text, and `allintitle:` / `allinurl:`. Fess 15.8 skipped it for every query that carried any search syntax, which made every filtered search keyword-only.

Up to version 1.0.7 this theme collapsed a multi-word query into a single quoted phrase whenever a filter was active, to dodge an HTTP 400 in the 15.7 `fess-webapp-semantic-search` plugin (`[inner_hits] already contains an entry for key [content_vector]`). **That transform is gone.** The 400 does not exist in 15.8 core, and the quotes it added would themselves be search syntax — the workaround would silently make every filtered search keyword-only *and* narrow the BM25 branch to a phrase match. Queries are now sent verbatim, the same as every other theme.

## Home / landing hero

The `#home-view` opens with a full-bleed dark "semantic-space" hero band (`div.sl-hero`) that replaces the plain logo+search box from NomadKit. All other views (results, help, profile) are unchanged.

### What the user sees

- An animated **vector-constellation** (`#sl-hero-canvas`): ~30–70 nodes drift across the dark background and connect with proximity lines when they draw near. Nodes and lines cycle through the three source-of-match colors (`--sl-keyword` amber / `--sl-semantic` violet / `--sl-hybrid` teal).
- Two soft **converging beams** (`.sl-beam--kw` amber from the left, `.sl-beam--se` violet from the right) that visually represent keyword and semantic signals meeting at the search box.
- A **pulsing spectral lens mark** (`.sl-hero-lens`) centred above the headline.
- A **headline** (`home.hero_title`), a **subline** (`home.hero_sub`), and a **hint** (`home.hero_hint`) in white/translucent text.
- The real `#contentQuery` search input restyled as a **glowing pill** (`.sl-hero-pill`) with the submit button inside and an options ghost-button (`.sl-hero-options`) below.
- Three **match-type cards** (`.sl-match--kw`, `.sl-match--se`, `.sl-match--hy`) that straddle the hero/light boundary, previewing the Keyword / Semantic / Hybrid badges users will see in results.
- `#home-popular-words` is intentionally hidden in this design.

### Typewriter placeholder

`home-hero.js` animates the `placeholder` attribute of `#contentQuery`, cycling through four example queries (`home.example_1` … `home.example_4`). Behavior:

- The cycle runs while the home view is active and the input is empty — **including while the empty box is focused**, so the effect is visible on load.
- As soon as the user **types** (the box becomes non-empty), the typewriter stops and the placeholder is restored to the plain default.
- When the input is cleared and blurred, the cycle resumes.
- Under `prefers-reduced-motion` the first example is shown as a static placeholder; no animation runs.

### Performance and accessibility

- The `requestAnimationFrame` loop in `home-hero.js` is **paused** whenever the home view is hidden (`setActive(false)`, called by `showView()` in `app.js`) and also whenever the browser tab is backgrounded (`document.visibilitychange`). This keeps CPU and battery impact negligible when the user is on the results view.
- The canvas and beam/lens elements carry `aria-hidden="true"`; they are purely decorative.
- All motion (canvas drift, beam pulse, typewriter) is disabled or frozen under `(prefers-reduced-motion: reduce)` in both CSS and JS.
- No inline scripts are used; `home-hero.js` is a standard ES module imported by `app.js`. The theme's CSP (`script-src 'self'`) is satisfied without changes.

## Graceful degradation

When the `searcher` field is absent (standard Fess deployments without hybrid search), **no badges are rendered and the Search Composition band, card spines, microcopy, and sidebar caption are all hidden**. SemanticLens functions as a valid general-purpose search theme with zero visual regressions.

## SemanticLens palette

| Token | Value | Usage |
|---|---|---|
| Brand primary | `#6D28D9` | Buttons, focus rings, active fills |
| Brand hover | `#5B21B6` | Hover / darker accent |
| Secondary | `#0369A1` | Links, secondary actions |
| Page background | `#FAFBFF` | Body background |
| Card surface | `#FFFFFF` | Result cards, panels |
| Secondary surface | `#F4F6FB` | Sidebar, legend background |
| Border | `#E2E8F0` | Card and panel borders |
| Muted text | `#475569` | Secondary labels, descriptions |

### Source-of-match colors (CSS vars)

The redesigned badge system uses three semantic colors, each with a base, subtle background, and accessible text variant. The old hardcoded badge hex has been removed in favor of these vars.

| CSS variable | Value | Subtle bg | Text | Meaning |
|---|---|---|---|---|
| `--sl-hybrid` | `#0D9488` | `#DCF5F1` | `#0B6B62` | Matched by both keyword and meaning — teal |
| `--sl-semantic` | `#7C3AED` | `#F1E9FE` | `#5B21B6` | Matched by meaning/vector only — violet |
| `--sl-keyword` | `#D97706` | `#FEF3E2` | `#9A5A05` | Matched by BM25/keyword only — amber |

These vars drive the composition bar segments, result card left spines, badge backgrounds, sidebar caption borders, and filter active states.

## Layout

```
semanticlens/
├── theme.yml             # manifest (kind: StaticTheme, name: semanticlens)
├── index.html            # SPA shell — semantic HTML5, no Bootstrap
├── thumbnail.png         # shown in /admin/theme/ (512×320 screenshot of the redesign)
├── assets/
│   ├── compat.js         # Bootstrap-JS-API shim
│   ├── theme-init.js     # classic head script: hides the page until app.js has set it up
│   ├── styles.css        # self-contained SemanticLens stylesheet
│   ├── app.js            # entry point
│   ├── search.js         # search + searcher badge/composition/filter logic
│   ├── home-hero.js      # semantic-space hero: constellation canvas + typewriter placeholder
│   ├── logo.png          # home hero logo (the Fess logo)
│   └── logo-head.png     # header brand logo (the Fess logo, white)
├── i18n/
│   ├── messages.en.json  # English (includes searcher.*, composition.*, sidebar.* keys)
│   ├── messages.ja.json  # Japanese
│   └── …                 # 14 more locales
└── help/                 # help page assets
```

Key DOM landmarks added by the redesign:

| Element | Description |
|---|---|
| `#search-composition` | Search Composition band — replaces the old `#searcher-legend` |
| `.comp-seg--{hybrid,semantic,keyword}` | Proportional bar segments inside the band |
| `li.result--{kind}` | Result `li` root — carries source class that drives the left spine color |
| `div.result-why` | Per-card microcopy "Matched by …" line |
| `.filter-opt` | Count-free clickable filter row in the sidebar |
| `.filter-chk` | Checkbox indicator inside each filter row |
| `.facet-cap` / `.cap--semantic` / `.cap--mixed` | Mode-aware sidebar caption |
| `.sl-lensmark` | CSS lens-mark brand element in the header (gradient mark, no image) |
| `.sl-hero` | Home hero container (full-bleed dark band, scoped to `#home-view`) |
| `.sl-hero-bg` | Background layer holding the canvas and beam divs (`aria-hidden`) |
| `#sl-hero-canvas` / `.sl-hero-canvas` | Constellation canvas (`aria-hidden`); `requestAnimationFrame` loop pauses when hidden or tab is backgrounded |
| `.sl-beam--kw` / `.sl-beam--se` | Converging amber (keyword) and violet (semantic) beam divs |
| `.sl-hero-lens` | Pulsing spectral lens mark (`aria-hidden`) |
| `.sl-hero-title` / `.sl-hero-sub` / `.sl-hero-hint` | Hero headline, subline, and hint paragraphs (i18n keys `home.hero_title`, `home.hero_sub`, `home.hero_hint`) |
| `.sl-hero-pill` | Glowing pill wrapper around the real `#contentQuery` search input and submit button |
| `.sl-hero-options` | Ghost-button that opens the search-options drawer from the home view |
| `.sl-match-cards` | Container for the three match-type preview cards below the hero |
| `.sl-match--kw` / `.sl-match--se` / `.sl-match--hy` | Individual Keyword / Semantic / Hybrid match-type cards |

> **Note:** `#searcher-legend` / `.searcher-legend` from the initial badge pass have been removed. `thumbnail.png` is a screenshot of the redesigned search view.

## Customise / repackage

```bash
cd repos/fess-themes
./scripts/package.sh semanticlens
# Produces dist/semanticlens-<version>.zip
```

Upload the ZIP via `/admin/theme/` or place it in Fess's theme directory.
