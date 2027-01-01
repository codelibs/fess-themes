# SemanticLens Design System

## Concept

The page should show that it searches by meaning through what it says and does, not through
decoration: a headline, a large box that takes a sentence, and one plain line per result saying how
it was found. Everything else stays out of the way. The theme has no animation of
its own, no canvas and no gradient fills.

## Palette

Neutral surfaces and one indigo accent. Text colours meet WCAG AA (4.5:1) on the surfaces they are
used on.

| Token | Hex | Role |
|---|---|---|
| `--df-primary` | `#4338CA` | Primary buttons, focus rings, the "meaning" dot |
| `--df-primary-hover` / `--df-primary-text` | `#3730A3` | Hover, links, indigo text |
| `--df-primary-subtle` | `#EEF0FD` | Selected rows, sort notice |
| `--df-bg` | `#FCFCFD` | Page background |
| `--df-surface` | `#FFFFFF` | Header, search box, drawer, panels |
| `--df-stone-900` | `#16181D` | Headings, body text |
| `--df-stone-500` | `#646B78` | Secondary text |
| `--df-stone-200` | `#E6E7EB` | Borders and separators |
| `--sl-title` / `--sl-title-visited` | `#1F2A6B` / `#54457F` | Result titles |

The header logo keeps the Fess logo's own colours.

## Header and home

A white top bar with a single rule under it, carrying the Fess logo on every view. The home page is
a centred column: headline, subline, and one 56px search box holding the options button and the
submit button. The box shows the focus ring for its input; the buttons and links keep their own.

There are no example queries, and the placeholder quotes none: what finds something depends on the
documents a deployment crawls.

## Results

Results are separated by thin rules, without cards, spines or pills. Above each title:

| Class | Dot | Label |
|---|---|---|
| `.provenance--keyword` | grey | Matched words |
| `.provenance--semantic` | indigo | Close in meaning |
| `.provenance--hybrid` | half grey, half indigo | Words and meaning |
| `.provenance--other` | grey | the searcher names as reported |

The label carries the meaning; the dot is `aria-hidden` and only reinforces it (WCAG 1.4.1). The
page adds at most one summary, at the end of the status line. There is no tally, bar or caption:
what counts is the hit in front of the user.

## Notices

- **`#sort-notice`** (`role="status"`): above the results of any order but relevance, also with no
  hit. It states that only words are matched and holds the way back. The rule for when it may appear
  is in the README.
- **`#unavailable-state`** (`role="alert"`): replaces the results of a partial answer with no hit,
  with a retry button. The "did not match" state and the warning are not shown with it.

## Filters and options

The sidebar keeps count-free checkbox groups for File type, Updated and Size (stable whatever the
query) and the label group with its counts, both in the same quiet style. The search-options drawer
and the small-screen header menu are light, like the rest of the page. The drawer can cover the gear
that opened it, so it has a close button of its own. The current sort, page size, language and labels
are shown by the options bar, and active filters by the chips above the results.

## Responsive and accessibility

- At 390px the header's search box takes a row of its own, the filters move to an offcanvas panel,
  and the sort notice stacks. No view scrolls sideways.
- Controls are at least 24×24 CSS px (WCAG 2.5.8); focus is always visible.
- Transitions of the drawer, panels and dialogs are off under `prefers-reduced-motion`.

## Fonts

System fonts only. The theme's CSP (`font-src 'self'`) blocks external fonts, and system fonts need
no request, cause no layout shift and work in offline deployments.

```css
system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif
```

## Out of scope

- **Counts on the File type, Updated and Size rows.** A real count would take one search per option.
- **Meaning matches under a sort order, and the other word-only searches.** Fess decides them on the
  assembled query; filtering results in the client would break paging and `record_count`.
- **A feature flag for semantic search.** `/api/v2/ui/config` has none; the sort notice infers it
  from the responses.
