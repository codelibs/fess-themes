# HelpDesk Design System

## Overview

HelpDesk is a design system for a FAQ / support-site search experience. Its
central idea is that a search result **is** the answer: clicking a result
expands its excerpt inline, in place, with no page navigation. The rest of the
system — palette, typography, layout — is the same blue/purple/gray,
docs-grade foundation used across this repository's `docuforge`-derived
themes, kept deliberately quiet so the accordion interaction stays the
visual focus.

This document describes the actual, current design of the `helpdesk` theme in
this repository (`assets/styles.css`, `assets/search.js`, `assets/helpdesk.js`,
`index.html`). It is an original work written for this theme, not a
third-party artifact.

---

## Design tokens (`--hd-*`)

All tokens are defined once in `assets/styles.css`'s `:root` (lines 18–89) and
consumed throughout the stylesheet, with two classes of exception — 33 hex
literals do appear outside the token block:

- **`#fff`, 22 occurrences** — foreground text sitting on an already-colored
  fill (`.btn-primary`, `.btn-success`, `.df-tooltip`, …), where the literal
  means "the light end of the scale" rather than a palette choice.
- **Eight derived shades that have no token of their own, 11 occurrences** —
  hover darkenings and readable text tints of colors that *are* tokenized:
  `#15803D` (`.btn-success:hover`, :383), `#B91C1C` (`.btn-danger:hover` :386
  and `.btn-outline-danger:hover` :395), `#FACC15`
  (`.warning-indicator .nav-link:hover`, :584), `#60A5FA` (the light stop of
  the `.chat-welcome-icon` gradient, :885), and the four alert text colors
  `#1E40AF` / `#166534` / `#854D0E` / `#991B1B` (:517–520).

All eight shades are inherited verbatim, in the same rules, from the
`docuforge` baseline this theme was built from (`docuforge/assets/styles.css`
lines 377, 380, 389, 511–514, 578, 858). Promoting each to a `--hd-*` token is
an open cleanup, not a deliberate design position.

### Colors

| Token | Value | Role |
|---|---|---|
| `--hd-primary` | `#2563EB` | Links, primary buttons, focus rings, active state |
| `--hd-primary-hover` | `#1D4ED8` | Hover/active shade of primary |
| `--hd-primary-subtle` | `#EFF6FF` | Tinted backgrounds behind primary content |
| `--hd-secondary` | `#7C3AED` | Secondary accents |
| `--hd-secondary-subtle` | `#F5F3FF` | Tinted secondary backgrounds |
| `--hd-success` / `-subtle` | `#16A34A` / `#F0FDF4` | Success state |
| `--hd-warning` / `-subtle` | `#CA8A04` / `#FFF7ED` | Warning state |
| `--hd-error` / `-subtle` | `#DC2626` / `#FEF2F2` | Error state |
| `--hd-info` / `-subtle` | `#2563EB` / `#EFF6FF` | Info callouts |
| `--hd-highlight-bg` | `#fff3bf` | Background behind server-highlighted `<strong>` matches in an answer |
| `--hd-bg` | `#FAFAFA` | Page background |
| `--hd-surface` | `#FFFFFF` | Cards, panels, the answer accordion itself |
| `--hd-zinc-100`…`--hd-zinc-900` | `#F4F4F5` … `#18181B` | Neutral scale for text, borders, muted UI |

### Type

| Token | Stack |
|---|---|
| `--hd-font-head` | `system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", …` |
| `--hd-font-body` | same system stack |
| `--hd-font-mono` | `ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, …` |

HelpDesk deliberately uses the **system font stack**, not a webfont. See
"Why Google Fonts are not used" below.

### Radius / elevation

`--hd-radius-sm` (4px) through `--hd-radius-xl` (16px) and `--hd-radius-pill`
(9999px), plus a three-step shadow scale (`--hd-shadow-subtle` /
`-medium` / `-large`), shared with the other `docuforge`-family themes in
this repository.

---

## The FAQ accordion

This is the theme's reason for existing: a search result's excerpt expands
and collapses **in place**, inside `#result`, instead of sending the user to
a separate page.

### Where the answer text comes from — and why it is never re-escaped

`assets/helpdesk.js`'s `answerHtml(hit)` returns `hit.content_description`
**verbatim**, and `titleHtml(hit)` returns `hit.content_title` verbatim. Both
are assigned directly to `element.innerHTML` in `search.js` (`buildResultCard`).
This is safe, and required, for a specific reason:

The `/api/v2/search` response's `content_description` /  `content_title` have
already been through the server's `ViewHelper.getContentDescription()` /
`getContentTitle()` (`DefaultSearcher` lines 245–246), which runs
`LaFunctions.h()` (full HTML-escaping) over the whole field and then restores
**only** the configured highlight tags (`query.highlight.tag.pre/post`,
`<strong>` by default) — see `ViewHelper.escapeHighlight()`. The value is
therefore already innerHTML-safe HTML, with exactly one live tag.

If this were instead routed through `format.js`'s `renderHighlightedSnippet()`
— which itself escapes plain text before re-inserting `<strong>`/`<em>` — the
already-escaped server string would be **escaped a second time**: a
server-sent `&#039;` would become `&amp;#039;` and render as the literal
string `&#039;` on the page, and a server-sent `&amp;` would render as the
literal text `&amp;`. In a FAQ theme the title *is* the question, so
apostrophes ("What's…", "Don't…") are the common case, not an edge case,
which makes this bug far more visible here than in a plain document-search
result list. (That double-escape has since been fixed at its source:
`renderHighlightedSnippet()` now parses the server snippet instead of escaping
it again, across every theme and the `bootstrap` reference. These helpers still
return verbatim because this module is DOM-free by contract and the fixed
helper needs a `<template>`.)

### Accessibility contract

- **`aria-expanded` / `aria-controls`.** The "Show answer" / "Hide answer"
  toggle button carries `aria-expanded="false"`/`"true"` and
  `aria-controls="answer{n}"`, kept in sync on every click
  (`search.js` `buildResultCard`).
- **The clamp is visual only.** A collapsed answer gets the
  `.hd-answer--clamped` class, which applies `-webkit-line-clamp: 2` /
  `overflow: hidden` — a purely visual truncation. The full answer text is
  **always present in the DOM**, so in-page browser search (Ctrl+F / Cmd+F)
  and screen readers reach the complete text regardless of the clamp's
  visual state. Nothing is removed or lazily rendered.
- **The toggle appears only when the text actually overflows.** After layout
  (`requestAnimationFrame`), the code compares `answer.scrollHeight` against
  `answer.clientHeight`; the "Show answer" control is revealed only if the
  clamp is actually hiding content. A one-line answer never shows a toggle
  that would expand to nothing.
- **Distinct accessible names per card.** Each toggle's `aria-label` is
  suffixed with the plain-text question title (`plainTitle(d)`, which strips
  the server's `<strong>`/`<em>` highlight tags), so a screen-reader user
  tabbing through N result cards hears N distinct names instead of N copies
  of "Show answer".
- **"View original page" is independent of the toggle.** A document with no
  extractable excerpt (`content_description === ""`) renders neither an
  answer box nor a toggle — but if a cache exists, the "View original page"
  link is still shown. An image-only PDF or a near-empty page can have a
  cache with no extractable text; the link must not disappear along with the
  (absent) teaser, since it is the only path to the source for that result.

### Component inventory

- `.hd-answer-wrap` — flex child holding the answer and its actions
- `.hd-answer` / `.hd-answer--clamped` — the answer text and its collapsed state
- `.hd-answer strong` — server-highlighted match, background `--hd-highlight-bg`
- `.hd-answer-actions` — row holding the toggle and the "View original page" link
- `.hd-answer-toggle` — the expand/collapse control
- `.hd-best-bet` / `.hd-best-bet-title` / `.hd-best-bet-body` — the featured-answer
  card sourced from `/admin/relatedcontent/` (admin-authored raw HTML, always
  passed through `format.js sanitizeHtml()` before it reaches the DOM — see
  `bestBets()` in `assets/helpdesk.js`)
- `.hd-categories` / `.hd-category-tile` — the home-view category tiles, built
  from `/api/v2/labels` (see `renderHomeCategories()` in `assets/app.js`). That
  endpoint is not simply "every registered label": `LabelsHandler` passes
  `request.getLocale()` into `LabelTypeHelper.getLabelTypeItemList()`
  (`LabelTypeHelper.java:126-140`), which filters on locale **and** virtual
  host before the role check. A label registered with an explicit locale is
  therefore hidden from browsers asking for a different language; a label with
  no locale set matches every request (`matchLocale()`, :178-187).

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
| `done` | `{cached}` | final: source cards, notice, buttons, chat link appear; the live region is released |
| `no_answer`, `error` | `{}` / `{error_code}` | final: the card and the badges are removed |

**The card disappears on any failure.** Besides `no_answer` and `error`, it is removed on a
transport/HTTP error (`RATE_LIMITED`, a network drop), when the stream ends without `done`,
when no first `chunk` arrives within 8 s of the request (`FIRST_CHUNK_MS`; `sources` does not
stop this clock, since it is sent before the model is called), and when a started answer is
silent for 20 s (`STALL_MS`). A new search, `clearResultsView()` and every `fess:route:change`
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

### Tokens and accessibility

The `--hd-ai-*` tokens (`accent`, `ink`, `tint`, `chip-bg`, `border`) are a second `:root`
block at the end of `styles.css`, next to the card's rules, so the line numbers cited above
for the main token block stay valid; their hex values (`#5B21B6`, `#EDE9FE`, `#DDD6FE`) are
additional literals beyond the count given in "Design tokens". Chip and badge text is 7.6:1 or
better, notice and URL text (`--hd-zinc-600`) 7.0:1 or better.

- `#ai-summary` is an `aria-live="polite"` slot present in `index.html` from the start, and
  carries `aria-busy="true"` while the answer streams, so a screen reader hears the finished
  answer once instead of every chunk.
- The icon buttons, the source cards and the chat link are at least 44px tall; the `[n]` chips
  inside a sentence are smaller by design (the WCAG 2.5.8 inline exception) and their
  `aria-label` carries the source title.
- The caret blink and the skeleton pulse stop under `prefers-reduced-motion: reduce`.
- Below 576px the card has a single column of source cards and tighter padding.

## Accessibility (general)

Following the same pattern documented in this repository's `mosaic` theme
(`mosaic/DESIGN.md`):

- **Never color alone (WCAG 1.4.1).** The highlighted match inside an answer
  is marked up as `<strong>` (a real semantic emphasis element) with a
  background tint, not color alone; the same applies to focus indicators,
  which pair a 2px outline with `outline-offset`, never a color change alone.
- **`aria-live="polite"`** regions announce asynchronous state without
  interrupting the user: `#results-status`, `#results-notification`,
  `#related-queries`, `#similar-doc-banner`, `#ai-summary`, and the featured-answer section
  (`#related-content[aria-live="polite"]`) all update this way after a search.
- **Keyboard and focus.** The search-options drawer is `visibility: hidden` while closed (the
  hide is delayed until the slide-out ends), so its controls are neither Tab stops nor read by
  assistive technology; opening it moves the focus into it, and Escape closes it with the focus
  back on the control that opened it (`app.js` `attachOptionsDrawer()`). `/` focuses the search
  box, except while typing, with Ctrl/Meta/Alt, during an IME conversion, or with the drawer, a
  modal or the facet panel open (`attachSearchShortcut()`).
- **Names.** Every route sets `document.title` (WCAG 2.4.2) in the `{0} - Fess` shape of the
  search title; the header search button carries a visually hidden label; pager links are real
  URLs with `aria-current="page"` on the current page and a "Page N" name on each number.
- **`prefers-reduced-motion`.** Every transition in `styles.css` that actually
  moves something is neutralized in an `@media (prefers-reduced-motion: reduce)`
  block (`styles.css:779` and `:903`): the offcanvas panel's `transform`
  (:659 → :782), the search-options drawer's `right` (:770 → :781), and the
  modal dialog's `transform` (:630 → :783). The transitions still running under
  `reduce` are color, opacity, and box-shadow fades that move nothing (`.btn`
  :369, `.form-control` :434, `.page-item .page-link` :549, `.modal-backdrop`
  :647, `.offcanvas-backdrop` :670). The accordion's clamp/unclamp is a layout
  change, not an animation, so it is unaffected either way.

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

## Facet sidebar: kept deliberately, mostly redundant

`#facet-body` (desktop sidebar), `#facet-body-mobile`, and `#facetOffcanvas`
(the mobile offcanvas panel) are present in `index.html` and are wired by id:
the unmodified `search.js` facet-rendering code resolves `#facet-body` (:1530)
and `#facet-body-mobile` (:1541, :1594) with `getElementById`, and the toolbar
button's `data-bs-target="#facetOffcanvas"` is resolved by `compat.js`'s
Offcanvas shim. Dropping any of them leaves that shared code addressing
nothing, so they are not removed here even though, in this theme's expected
deployment shape, they add little:

- A FAQ site is expected to run with `query.facet.fields=label` (see the
  theme's `README.md`), so the only facet group that ever renders is
  **Category** (`labels.facet_label_title`).
- That single group is a near-duplicate of the home view's category tiles
  (`#home-categories`, built from `/api/v2/labels`) — both let a user filter
  or browse by the same admin-registered label set, just via two different
  UI affordances (a persistent sidebar filter vs. a set of clickable home
  tiles).
- Under that same facet configuration, the file-type facet is never
  registered, which means `labels.facet_filetype_title` ("File Type") and
  its accompanying `labels.facet_filetype_*` strings are **dead** — present
  in every i18n bundle for key-set parity with the other themes in this
  repository, but never rendered by `renderFacets()` because
  `state.fields.filetype` is never populated when `query.facet.fields=label`
  is the only configured facet field.

This is a deliberate trade-off, not an oversight: keeping the sidebar means
the theme still behaves correctly (and non-redundantly) on a deployment that
enables additional facet fields (time, size, file type) alongside labels,
rather than hard-coding an assumption that categories are the only facet a
FAQ site will ever want.

---

## Related documents

- `README.md` (this theme) — installation, the four required server settings,
  admin-panel registration steps, and known limitations.
- `mosaic/DESIGN.md` — the accessibility-pattern precedent this document's
  "Accessibility (general)" section follows.

## License

Apache-2.0 — same as Fess. This document is an original work written for the
`helpdesk` theme; it is not derived from, or a redistribution of, any
third-party design specification.
