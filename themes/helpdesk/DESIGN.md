# HelpDesk Design System

## Overview

HelpDesk is a design system for the public search page of a municipal or corporate site. It
is deliberately ordinary: a navy header, a search band, a plain list of links and a filter
column. The result is not an accordion or a card: it is a link to the page, with enough around
it (where the page sits, an excerpt with the words highlighted, the date, the file type) to
choose between hits. The first requirement is accessibility, to WCAG 2.1 AA and JIS X 8341-3 AA;
the palette, the sizes and the markup follow from that.

This document describes the actual, current design of the `helpdesk` theme (`assets/styles.css`,
`assets/search.js`, `assets/helpdesk.js`, `assets/summary.js`, `assets/textsize*.js`, `index.html`).
It is an original work written for this theme, not a third-party artifact.

---

## Design tokens (`--hd-*`)

All tokens are defined once in the `:root` block at the top of `assets/styles.css`. Every
text/background pair below was computed (WCAG relative luminance), and
`test/helpdesk.redesign.test.js` re-checks the main ones from the stylesheet itself.

### Colors

| Token | Value | Role | Contrast |
|---|---|---|---|
| `--hd-navy` | `#0b2e66` | Header, emblem ring, best-answer bar, filter group underline | white on it 13.2:1 |
| `--hd-primary` | `#0b3d91` | Primary button, current page | white on it 10.0:1 |
| `--hd-primary-hover` | `#082f6e` | Hover of primary | white on it 12.8:1 |
| `--hd-link` / `-hover` | `#0b4fb3` / `#082f6e` | Links | 7.5:1 / 12.8:1 on white |
| `--hd-visited` | `#5b2a86` | Visited result titles | 9.9:1 on white |
| `--hd-ink` | `#1b1f23` | Text | 16.6:1 on white |
| `--hd-muted` | `#4a5560` | Secondary text, meta row | 7.6:1 white, 6.9:1 band, 6.8:1 AI tint |
| `--hd-surface` / `--hd-band` | `#ffffff` / `#f1f4f8` | Page / search band, hero, footer | |
| `--hd-border` | `#c5ccd3` | Decorative separators only | (1.6:1: never the only edge of a control) |
| `--hd-line` | `#6b7780` | The edge of a form control or button | 4.6:1 white, 4.2:1 band |
| `--hd-card-line` | `#8793a0` | The edge of a clickable card (tile, source card) | 3.2:1 white |
| `--hd-on-navy-line` | `#b9c8e3` | The edge of a control on the navy header | 7.8:1 on navy |
| `--hd-highlight` | `#fff0a8` | Background of the highlighted `<strong>`; the ink stays 14:1 | |
| `--hd-ai-bg` / `--hd-ai-border` | `#eef3fa` / `#9db4d6` | The AI summary card, the featured answer | |
| `--hd-experimental` | `#8a4b00` | The "Experimental" badge | 6.8:1 on white |
| `--hd-focus-ink` / `--hd-focus-halo` | `#1b1f23` / `#ffd23f` | Focus indicator | |
| `--hd-danger`, `-success`, `-warning`, `-info` (+ `-ink`, `-tint`) | | Alerts: text on its own tint is 8:1 or better | |

The mock's `#6b7780` border for the text-size buttons on the navy header is only 3.4:1 against
its own navy and disappears against the pressed (white) fill; the theme uses `--hd-on-navy-line`.

### Type, shape, layout

- Font: the system stack (`"Hiragino Kaku Gothic ProN"`, `"Noto Sans JP"`, `"Yu Gothic UI"`,
  Meiryo, `system-ui`, ...). No webfont: see "Why Google Fonts are not used".
- Sizes are in `rem`, line-height 1.7 for body text. `html` is 100%; the text-size control
  switches it to 87.5% or 125% (`html[data-text-size]`). No CSS `zoom`.
- `--hd-touch: 44px` is the minimum target size, **in px on purpose**: it must not shrink with
  the small text size.
- `--hd-wrap: 70rem` (1120px at 100%), gutter 1.5rem. Breakpoints follow the shared modules'
  markup: 576px, 768px, 992px.

---

## Components

- **Header** (`.hd-header`): navy; the brand (the neutral emblem `assets/emblem.svg` on a white plate, then the site name
  as text: `site_name`, or the generic "Site search" label while it is still the theme's own
  name), the text-size group, the site menu (sign in, AI chat, help). Below 768px the text-size
  group moves into the menu panel behind the "Menu" button (it is a list item of the menu). Not fixed:
  it must not take the viewport at the large size or at 200% zoom.
- **Text size** (`.hd-textsize`, `textsize.js`, `textsize-init.js`): three `button`s with
  `aria-pressed`, in a `role="group"` labelled "Text size". `textsize-init.js` is a classic head
  script that sets `data-text-size` on `<html>` before the first paint; `textsize.js` wires the
  buttons. The choice is stored under `hd.textSize` in `localStorage`, always inside `try/catch`
  (a blocked storage only means the choice is not remembered).
- **Search band** (`.hd-band`, `form[role="search"]`): a visually hidden `label`, the input
  (the suggest combobox), a "Search" button with visible text, and under it a quiet link to the Advanced search (which
  holds page size, language and location; there is no options drawer).
- **Home** (`.hd-hero`): the `h1`, a lead line, the search form, the popular words, and the
  category tiles (`ul.hd-categories-list > li > a.hd-category-tile`; the name only).
- **Results heading and status**: `h1#results-heading` holds the query ("Results for X");
  `p#results-status` (`role="status"`) holds the counts only (no exec time). Both sit in the
  toolbar (`.hd-toolbar`): the count on the left, a native `select#sortSearchOption` with a
  visible "Sort by" label on the right. The toolbar is hidden when there is nothing to count.
- **Result item** (`li.hd-hit`): `.hd-crumb` (place line) / `h3.title > a.link` / `p.hd-excerpt`
  (three lines by CSS; the whole text stays in the DOM; a title the excerpt opens with is cut off, see below) / `.info` (meta row).
  - Place line: the label names when the hit carries `label` (`.hd-crumb--label`), else the address
    of the page without its scheme, as one piece of plain text on one line (`.hd-crumb--url`,
    cut by an ellipsis; no chevron crumbs, which read as a broken path). Nothing is made up: a
    hit with neither has none.
  - Meta row: `Updated <time>` (from `last_modified`, else `created`; the browser's locale
    formatting), the file type, the size for non-HTML types only, the view count, similar
    documents, cache link, copy URL, favorite. The cache link's name carries the page title.
- **Filters** (`aside#facet-aside`, a sibling of `<main>` so it is a top-level landmark): an `h2`
  and the facet groups, each `ul.list-group` whose first item holds an `h3`. The selected value is
  bold, has a bar and a check mark, and `aria-current="true"`. Below 768px the aside is hidden and
  the "Filter" button opens the same content in the offcanvas.
- **Pager** (`nav` > `ul#pagination`): 44px boxes; the current page is filled `--hd-primary`,
  bold, with `aria-current="page"`; previous/next show text, and a disabled end is not a link.
- **Featured answer** (`.hd-best-bet`): the admin's related content (sanitized), shown as a
  white card with a navy bar on the left, so that it reads as the editor's answer next to the
  tinted AI summary card; it comes first.
- **Footer**: a link to the help and the copyright line, which names the site only when a real `site_name` is set (nothing while it is the theme's own name).
- **AI summary card** (`.hd-ai-*`): see below.
- **Layers for the shared modules**: `.btn`, `.form-control`, `.card`, `.alert`, `.modal`,
  `.offcanvas`, `.dropdown`, `.list-group`, `.pagination`, the grid and the utilities are
  implemented in `styles.css`; chat, cache, error, profile and help views reuse them.

### Where the excerpt and the title come from, and why they are never re-escaped

`assets/helpdesk.js`'s `excerptHtml(hit)` returns `hit.content_description` **verbatim**, and
`titleHtml(hit)` returns `hit.content_title` verbatim. Both are assigned to `element.innerHTML`
in `search.js` (`buildResultCard`). This is safe, and required: the `/api/v2/search` response has
already been through the server's `ViewHelper.getContentDescription()` / `getContentTitle()`, which
HTML-escapes the whole field and then restores only the configured highlight tags
(`query.highlight.tag.pre/post`, `<strong>` by default). The value is innerHTML-safe HTML with
exactly one live tag. Routing it through `format.js`'s `renderHighlightedSnippet()` is a
different contract (it parses the server snippet instead of escaping it again) and these helpers
stay DOM-free by contract, so they return the strings as they are.

One exception, and only a trim: the page's own heading is part of the text Fess extracts, so an
excerpt often opens with the title that is printed right above it. `excerptHtml` hands the
excerpt to `stripLeadingTitle(html, title)`, which removes that leading title (comparing the
characters, ignoring white space and the `<strong>` tags, and keeping a highlight that goes on
after the title balanced) and leaves any excerpt that does not open with the whole title alone.
It never adds markup. The durable fix is at the source: keep the heading out of the index (for
example with `<!--googleoff: index-->` around the `h1`), which applies to pages crawled afterwards.

---

## The AI summary card

Shown above the result list when `features.ai_summary_enabled` is true (the server sets it
when `rag.summary.enabled` is on and an LLM is available). `assets/summary.js` is helpdesk's
own module (not a shared core file); `search.js` calls `summary.cancel()` when a search starts
and `summary.start(...)` after the results are rendered, so the results never wait for it.

### Contract

`POST api/v2/search/summary` through `api.sseStream`, body
`{q, fields: {label: [...]}, extra_queries: [...]}` (the same `q`, label fields and ex_q
clauses as the visible search). Events:

| Event | Data | Effect |
|---|---|---|
| `sources` | `{sources: [{rank, doc_id, title, url, url_link, go_url, snippet}]}` | sent first; shows the card (skeleton) and tags the result cards whose `doc_id` is a source |
| `chunk` | `{content}` | appended to the answer; the whole text is re-rendered, so a `[1` split over two chunks resolves when `]` arrives |
| `done` | `{cached}` | final: source cards, notice, buttons, chat link appear; the card is released (`aria-busy` off) and the status says it is ready |
| `no_answer`, `error` | `{}` / `{error_code}` | final: the card and the badges are removed (but see the rate limit notice below) |

**A rate limit may say so.** With `features.ai_summary_rate_limit_notice` on (Fess property
`rag.summary.rate.limit.notice.enabled`), an `error` with `error_code: rate_limit` and an HTTP 429
before the stream replace the card with its heading and one line, "too many requests, try again
later", which is also announced through the status element. The badges are removed, and a new search
or route change removes the notice. The line names no provider or quota: the same code is sent when
Fess's own limits refuse the request. With the flag off or absent, these are failures like any other.

**The card disappears on any other failure.** Besides `no_answer` and `error`, it is removed on a
transport/HTTP error (`RATE_LIMITED`, a network drop), when the stream ends without `done`,
when no first `chunk` arrives within 30 s of the request (`FIRST_CHUNK_MS`; `sources` does not
stop this clock, since it is sent before the model is called), and when a started answer is
silent for 30 s (`STALL_MS`). A new search, `clearResultsView()` and every `fess:route:change`
abort the stream, remove the card, and ignore events already read from it (a generation
counter, not only `abort()`).

No summary is requested when the visible list is not the plain search the server would
reproduce: a blank query, no hits, a page after the first, a sort, a language filter, a
collapse group, advanced-search or geo conditions, or a field filter other than `label`
(`requestBody()` returns null). Otherwise the cited sources could differ from the cards on screen.

### Rendering and safety

Model output is never an HTML string. Text is set with `textContent`, paragraphs split on blank
lines, and each `[n]` marker (also `[1, 2]`) whose rank is a known source becomes an
`<a class="hd-ai-cite" href="#ai-summary-src-n">` built with `createElement`; any other
bracket text stays literal. Source cards link to `go_url` (the click-logging redirect), else
`url_link`, each only if `format.js isSafeHref()` accepts it; otherwise the card is not a link.
Source titles are raw strings, shown as text. The card has no feedback buttons: no endpoint accepts
one, and a button that sends nothing would only look like it did. "Continue in AI chat" is shown only when
`features.rag_chat_enabled` is on and links to `chat` **without** the query: the standalone chat
has no way to take a first message.

### Look and accessibility

The card is a block above the list: background `--hd-ai-bg` (`#eef3fa`), border `--hd-ai-border`,
a heading ("AI summary", an `h2`) with an "Experimental" badge in `--hd-experimental`
(`#8a4b00`, 6.8:1 on white). The answer follows, then an `h3` "Sources" and a list of source
cards (the title as the link, the address under it), the notice and the icon buttons.

- **The streamed answer is not a live region.** Announcing every chunk would read the answer
  out token by token. `#ai-summary` has no `aria-live`; it carries `aria-busy="true"` while the
  answer streams, and a separate `#ai-summary-status` (`role="status"`, visually hidden, outside
  the slot) says only "Writing the summary" when the card first appears and "The summary is
  ready" when `done` arrives. It is emptied when the card is removed, and carries the rate limit
  line while that notice is shown.
- The icon buttons, the source cards and the chat link are at least 44px tall; the `[n]` chips
  inside a sentence are smaller by design (the WCAG 2.5.8 inline exception) and carry the source
  title in their name.
- A result the summary cites gets a "Summary source" badge (`[n]` plus text) appended to its meta row.
- The caret blink and the skeleton pulse stop under `prefers-reduced-motion: reduce`.
- Below 576px the card has a single column of source cards and tighter padding.

## Accessibility contract

The theme targets WCAG 2.1 AA / JIS X 8341-3 AA. Verified with axe-core 4 (the `wcag2a`,
`wcag2aa`, `wcag21a`, `wcag21aa` tags) on the home page, the results (with and without the AI
summary), no results, advanced search, help and the error page at 1280px, and on the results
at 390px and at each of the three text sizes; the layout was also checked for horizontal
scrolling at 320px and at the large size, and a keyboard-only walkthrough covered the Tab order,
the suggest combobox, the skip link, the size buttons and the pager. Automated checks do not
replace a review with assistive technology.

- **Landmarks and headings.** `header`, `form[role=search]`, `main#page-root`, `nav` (site menu,
  pager), `aside#facet-aside`, `footer`. One `h1` per view (the home and results views carry a
  visible one; the other views use the visually hidden `#page-heading`), then `h2`/`h3`
  without skipping a level.
- **Skip link.** `a.hd-skip` is the first focusable element, off screen until focused, then
  visible. Each route moves the focus to the view's first heading (H.2 in `app.js`), so a page
  opened by its address starts below the header; Shift+Tab reaches the skip link and the header.
- **Focus.** `:focus-visible` is a 3px outline (`--hd-focus-ink`, white in the header) with a
  2px offset plus a yellow halo that helps on dark fills. The outline alone carries the
  indicator: under `forced-colors: active` the halo is dropped and the outline becomes
  `Highlight`. No rule removes an outline without replacing it, except for programmatic focus
  targets (`tabindex="-1"`).
- **Targets.** Buttons, inputs, pager boxes, facet entries, chips and the meta-row actions are
  at least 44px (a row that is 32px tall has a 44px target by negative margin).
- **Colour is never the only cue.** Text links are underlined at rest: result titles and links in
  running text (best answer, AI summary, footer, help). Tiles, chips, facet entries, the menu, the
  pager and the meta-row actions are not (they are recognised by their shape: border, chevron,
  list) and are underlined on hover and focus instead; the selected facet value is bold with
  a bar and a check; the current page is bold and filled; alerts say what they are in words.
- **Announcements.** `#results-status` and `#results-meta` are `role="status"`; the AI summary
  is announced by `#ai-summary-status` only (see above). The suggest list is a combobox/listbox
  (`aria-expanded`, `aria-activedescendant`).
- **Forced colors and motion.** A `forced-colors: active` block keeps borders real, makes the
  pressed size button and the current page differ by border width and weight, and underlines the
  highlight instead of relying on its background. A `prefers-reduced-motion: reduce` block stops
  animations and transitions.
- **Keyboard.** Every control is a native element in reading order (search box, button, Advanced
  search link, sort select, result titles, meta actions, pager). `/` focuses the search box,
  except while typing, with Ctrl/Meta/Alt, during an IME conversion, or with a modal or the
  filter panel open.
- **Names.** Every route sets `document.title` (WCAG 2.4.2); pager links are real URLs with
  `aria-current="page"` on the current page and a "Page N" name on each number.
- **Zoom.** The page reflows to 320px wide without horizontal scrolling and works at 200%
  zoom and at the large text size (nothing is fixed to the viewport except the back-to-top
  button and dialogs).

---

## `assets/auth.js` is copied from the bundled `bootstrap` theme

This theme (like every theme in this repository derived from `docuforge`) ships
**no Bootstrap**: `assets/compat.js` is a ~13 KB shim that implements only the
subset of the `window.bootstrap` API (`Modal`, `Collapse`, `Dropdown`, `Offcanvas`,
`Tooltip`) the shared SPA modules call, in place of the real Bootstrap and Popper
scripts the bundled `bootstrap` reference theme loads from its own `assets/vendor/`.

`compat.js`'s `Modal` now fires the same `hide.bs.modal` (cancelable) and
`hidden.bs.modal` events real Bootstrap does, so `auth.js`'s login-modal lock and
login-form reset — which listen for exactly those two events — work unchanged on
top of the shim. `assets/auth.js` is therefore copied unmodified from the fess
bootstrap theme, like the other shared core modules (`router.js`, `api.js`,
`i18n.js`, `help.js`, `cache.js`, `error.js`, `profile.js`): see "Shared core
files" in the root `CLAUDE.md` for the update procedure. It no longer needs the
`MutationObserver` fallback the pre-15.9 version of this theme used to work
around `compat.js` dispatching no `*.bs.modal` events.

---

## Why Google Fonts are not used

`index.html`'s `Content-Security-Policy` meta tag is:

```
default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline';
img-src 'self' data:; connect-src 'self'; frame-src blob:; child-src blob:;
base-uri 'self'
```

There is no `font-src` directive. Per the CSP specification, a directive that
is not explicitly listed falls back to `default-src`, which here is
`'self'` — so any attempt to load a font from `fonts.gstatic.com` (or any
other external host) is blocked by the server-sent header CSP, regardless of
what the theme's own `<meta>` tag says. Browsers enforce the **intersection**
of the meta-tag CSP and any `Content-Security-Policy` response header Fess
itself sends, so relaxing only the theme's meta tag is not sufficient on a
server that also sends a stricter header. This is why `--hd-font-head` /
`--hd-font-body` / `--hd-font-mono` are system font stacks rather than
`@font-face` webfont references: they render correctly with **zero** CSP
changes, on any Fess deployment, offline or online.

(Contrast this with `docsearch`, which self-hosts its fonts as same-origin
`.woff2` files under `assets/fonts/` — a same-origin font load needs no CSP
relaxation at all. HelpDesk uses the system stack instead because a FAQ/
support UI benefits more from zero extra network requests and instant text
render than from a custom display face.)

---

## Why Google Fonts are not used

`index.html`'s `Content-Security-Policy` meta tag is:

```
default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline';
img-src 'self' data:; connect-src 'self'; frame-src blob:; child-src blob:;
base-uri 'self'
```

There is no `font-src` directive. Per the CSP specification, a directive that
is not explicitly listed falls back to `default-src`, which here is
`'self'` — so any attempt to load a font from `fonts.gstatic.com` (or any
other external host) is blocked by the server-sent header CSP, regardless of
what the theme's own `<meta>` tag says. Browsers enforce the **intersection**
of the meta-tag CSP and any `Content-Security-Policy` response header Fess
itself sends, so relaxing only the theme's meta tag is not sufficient on a
server that also sends a stricter header. This is why `--hd-font-head` /
`--hd-font-body` / `--hd-font-mono` are system font stacks rather than
`@font-face` webfont references: they render correctly with **zero** CSP
changes, on any Fess deployment, offline or online.

(Contrast this with `docsearch`, which self-hosts its fonts as same-origin
`.woff2` files under `assets/fonts/` — a same-origin font load needs no CSP
relaxation at all. HelpDesk uses the system stack instead because a FAQ/
support UI benefits more from zero extra network requests and instant text
render than from a custom display face.)

---

## Related documents

- `README.md` (this theme) — installation, server settings, admin-panel registration, known
  limitations.
- `mosaic/DESIGN.md` — the accessibility-pattern precedent this document follows.

## License

Apache-2.0 — same as Fess. This document is an original work written for the `helpdesk` theme;
it is not derived from, or a redistribution of, any third-party design specification.
