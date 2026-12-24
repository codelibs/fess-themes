# VoiceBox — Fess Magazine-Style Theme

VoiceBox is a **self-contained** Fess theme that ships **no Bootstrap**.
It applies the *VoiceBox design system* (see [`DESIGN.md`](DESIGN.md) in this
theme) to deliver a bold, editorial search experience: a stark black masthead,
a persistent left **facet sidebar**, massive Archivo Black headlines, and a
high-contrast black / white / red palette. It is derived from the bundled
`bootstrap` reference theme and exercises the same `/api/v2/*` surface, so it
remains a drop-in alternative.

Activate it by setting `theme.default=voicebox` in the admin UI
(`/admin/theme/`) or by binding it to a virtual host.

## What makes it "self-contained"

The reference `bootstrap` theme loads Bootstrap and Popper (`assets/vendor/bootstrap/`,
`assets/vendor/popper/`) of its own. VoiceBox
loads **none** of those:

| Concern | bootstrap theme | VoiceBox |
|---|---|---|
| CSS framework | `assets/vendor/bootstrap/bootstrap.min.css` | `assets/styles.css` only — every utility/component class is re-implemented from scratch on top of the VoiceBox tokens |
| JS framework | `assets/vendor/popper/popper.min.js` + `assets/vendor/bootstrap/bootstrap.min.js` | `assets/compat.js` — a ~9 KB shim exposing the exact `window.bootstrap` API (Modal/Collapse/Dropdown/Offcanvas/Tooltip) the modules call |
| Icons | `assets/vendor/fontawesome/` | its own copy of Font Awesome Free 7 (solid and regular styles, v4 icon names included); the `fa fa-*` glyphs are unchanged |
| Fonts | system | No web font is loaded: the font stacks in `styles.css` name Archivo Black / Work Sans / Space Mono first (used when the viewer has them installed) and fall back to system fonts |

The SPA JavaScript modules (`app.js`, `search.js`, `chat.js`, `auth.js`, …)
are **byte-for-byte identical** to the reference theme except for the
hard-coded `/themes/<name>/…` asset paths (`index.html`, `help.js`, `i18n.js`)
which point at `/themes/voicebox/`. This keeps full feature parity (search,
facets, suggest, favorites, advanced search, RAG chat, cache viewer, profile,
help, error pages, i18n) with zero functional changes.

## Layout

```
voicebox/
├── theme.yml             # manifest (kind: StaticTheme, name: voicebox)
├── index.html            # SPA shell — semantic HTML5, no Bootstrap
├── DESIGN.md             # VoiceBox design spec (reference; excluded from the ZIP)
├── thumbnail.png         # shown in /admin/theme/ (≤512KB, ≤512x512)
├── assets/
│   ├── compat.js         # Bootstrap-JS-API shim (Modal/Collapse/Dropdown/Offcanvas/Tooltip)
│   ├── theme-init.js     # classic head script: hides the page until app.js has set it up
│   ├── styles.css        # self-contained VoiceBox stylesheet (tokens + utilities + components)
│   ├── app.js            # entry point; loads modules in order
│   ├── api.js            # centralised fetch wrapper (CSRF, envelope)
│   ├── auth.js           # login, logout, /auth/me probe
│   ├── search.js         # search, suggest, facets, pagination, sort, favorite
│   ├── advance.js        # advanced-search form
│   ├── chat.js           # optional RAG chat (rag_chat_enabled feature flag)
│   ├── cache.js          # document cache viewer (sandboxed iframe)
│   ├── profile.js        # password change form
│   ├── error.js          # error pages (400/404/429/500/503)
│   ├── help.js           # help page renderer
│   ├── format.js         # date/size/HTML-sanitiser helpers
│   ├── markdown.js       # minimal markdown renderer (chat)
│   ├── i18n.js           # JSON bundle loader; navigator.language → en/ja
│   ├── router.js         # client-side SPA router
│   ├── logo.png          # home hero logo
│   └── logo-head.png     # header brand logo (sits on the stark black masthead)
├── i18n/                 # messages.<locale>.json (16 locales)
├── help/                 # <locale>.json help content (16 locales)
└── README.md
```

> **`thumbnail.png`:** the preview shown in the `/admin/theme/` picker
> (≤512×512, ≤512 KB). The shipped image is a placeholder — capture an updated
> screenshot from a running instance of this theme to replace it.

## Bootstrap compatibility shim (`assets/compat.js`)

The unmodified SPA still drives a few widgets through the Bootstrap 5 JS API
and declarative `data-bs-*` attributes. `compat.js` re-implements exactly that
surface and assigns it to `window.bootstrap` **before** `app.js` runs:

| Widget | API used by the modules | Trigger |
|---|---|---|
| Modal | `bootstrap.Modal.getOrCreateInstance(el).show()/.hide()` + `data-bs-toggle="modal"` / `data-bs-dismiss="modal"` | login dialog |
| Collapse | `bootstrap.Collapse.getOrCreateInstance(el,{toggle:false}).hide()` + `data-bs-toggle="collapse"` | search-options drawer, chat filter/collapse panels |
| Dropdown | `data-bs-toggle="dropdown"` (auto-init) | header user menu |
| Offcanvas | `data-bs-toggle="offcanvas"` / `data-bs-dismiss="offcanvas"` | mobile facet panel |
| Tooltip | `new bootstrap.Tooltip(el)` + `data-bs-toggle="tooltip"` | header EOL / dev-mode warnings |

The shim is XSS-safe (no `innerHTML` with dynamic data) and honours
`prefers-reduced-motion`.

## Design system

`assets/styles.css` defines the VoiceBox tokens (`--vb-*`) and maps them onto
the `--bs-*` custom properties the theme CSS references, then implements the
full utility/component layer. Key choices from `DESIGN.md`:

- **Palette:** primary `#0A0A0A` (black), accent `#EF4444` (red), background
  `#FAFAFA` (white). A single aggressive red is used sparingly — one element
  per viewport — while the dominant tone is stark black-on-white.
- **Type:** Archivo Black (headings, massive and unapologetic), Work Sans (body,
  1.7 line height), Space Mono (code/inline code).
- **Radius / elevation:** 0px corners on every component — VoiceBox is
  completely flat. All hierarchy comes from weight, scale, and black/white
  contrast. Borders (2px) do all structural work; shadows are never used.
- **Layout:** persistent 280px facet sidebar on the left (sticky on desktop),
  results to the right; the sidebar collapses to an offcanvas on mobile. The
  header is a stark black editorial masthead.

## API endpoints consumed

All under `/api/v2` — identical to the reference theme. See `api.js` (the
single source of truth) and the Fess theme API reference doc.

## Requirements

Fess **15.10** or later.

## CSP

`index.html` keeps the strict `default-src 'self'` policy: scripts, styles and fonts all come
from the theme itself (`script-src 'self'`, `font-src 'self'`), so the page makes no request to a
third-party host. The server sends a Content-Security-Policy header of its own for the theme's
entry page, which applies on top of this one; a stylesheet from another host would be refused by
it and logged as a CSP violation on every page load. To use a web font, ship the font file inside
the theme and load it with `@font-face`.

## Customising

Copy this directory, rename it, edit `theme.yml#name` to match, update the
hard-coded `/themes/voicebox/…` paths in `index.html`, `help.js`, and
`i18n.js`, then upload as a ZIP via `/admin/theme/`. Brand logos are
`assets/logo.png` (home hero) and `assets/logo-head.png` (header masthead).

## License

Apache-2.0 — same as Fess.

The design specification (`DESIGN.md`) is a third-party artifact by
Chef ([@chef](https://designmd.ai/chef)), obtained from
[designmd.ai](https://designmd.ai/chef/voicebox) and licensed under the
**MIT License** — the only non-Apache-2.0 file in this theme.
