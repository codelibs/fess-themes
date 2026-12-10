// SPDX-License-Identifier: Apache-2.0
// Pure helpers for the HelpDesk theme: the excerpt, title, cache link, breadcrumb and file type
// of a result, and the featured answers.
//
// DOM-free on purpose, so these helpers can be imported and unit-tested under
// plain node (no browser, no jsdom). Keep DOM work in search.js/app.js.

/**
 * The excerpt of a result, as an HTML string safe to assign to innerHTML.
 *
 * Returned VERBATIM. content_description is already innerHTML-safe: the v2 path
 * (SearchHandler -> SearchHelper -> DefaultSearcher:246 -> ViewHelper
 * .getContentDescription -> escapeHighlight) runs LaFunctions.h() over the whole
 * body and then restores only query.highlight.tag.pre/post, i.e. <strong>.
 *
 * Not routed through format.js renderHighlightedSnippet(): that helper parses
 * with a <template>, and this module is DOM-free by contract (see the file
 * header), so it cannot call it. It also used to escape a second time (a
 * server-sent &amp; came back as &amp;amp;), which is the original reason this
 * returns verbatim; search.js may wrap the value in renderHighlightedSnippet() at
 * the innerHTML boundary if client-side sanitizing is ever wanted here.
 *
 * There is no digest fallback: getContentDescription() iterates hl_content AND
 * digest and only returns "" when both are blank.
 *
 * How much text arrives is SERVER config, not theme config: see the theme README.
 *
 * @param {object|null} hit - one entry of the /api/v2/search `data` array
 * @returns {string} HTML string (safe for innerHTML), or "" when unavailable
 */
export function excerptHtml(hit) {
  if (!hit) return "";
  return hit.content_description || "";
}

/**
 * The result-card title, as an HTML string safe to assign to innerHTML.
 *
 * Returned VERBATIM, symmetric with excerptHtml() above. content_title is
 * innerHTML-safe for exactly the same reason content_description is: the v2
 * path (SearchHandler -> SearchHelper -> DefaultSearcher:245 -> ViewHelper
 * .getContentTitle -> escapeHighlight) runs the identical LaFunctions.h() +
 * <strong>-splice logic that DefaultSearcher:246 runs for the description.
 *
 * Not routed through format.js renderHighlightedSnippet() for the same reason
 * as answerHtml(): this module is DOM-free and that helper needs a <template>.
 * The double-escape it used to cause — a server-sent &#039; (or &amp;/&#034;)
 * doubled into a literal entity in the H3 heading — is fixed. That mattered
 * most here: an apostrophe in a title is common.
 *
 * @param {object|null} hit - one entry of the /api/v2/search `data` array
 * @returns {string} HTML string (safe for innerHTML), or "" when unavailable
 */
export function titleHtml(hit) {
  if (!hit) return "";
  return hit.content_title || "";
}

/**
 * Whether a cached copy of the source page exists.
 *
 * has_cache is the STRING "true" (Constants.TRUE), not a boolean: the field is
 * not declared in fess_indices/fess/doc.json and is dynamically mapped. A bare
 * `if (hit.has_cache)` is a latent bug — "false" is truthy.
 *
 * @param {object|null} hit
 * @returns {boolean}
 */
export function hasCache(hit) {
  if (!hit) return false;
  return hit.has_cache === "true" || hit.has_cache === true;
}

/**
 * Href for the full original page, or null when there is no cache.
 *
 * Forwards hq (the highlight terms), which is the ONLY query parameter
 * /api/v2/cache accepts (CacheHandler.java:155). queryId is a /thumbnail/ thing
 * and is ignored here — sending it instead of hq silently loses highlighting.
 *
 * A plain link to the existing /cache/ route rather than an inline iframe:
 * cache.js exposes only a route-bound attach() that reads docId from
 * location.search and hard-targets #cache-view. There is no per-docId render
 * seam, and the sandboxed-iframe security model is not worth reworking.
 *
 * @param {object|null} hit
 * @param {string|null} highlightParams - state.highlightParams, e.g. "&hq=a&hq=b"
 * @param {string} q - the raw query, used when highlightParams is absent
 * @returns {string|null}
 */
export function cacheHref(hit, highlightParams, q) {
  if (!hasCache(hit) || !hit.doc_id) return null;
  const hl = highlightParams || ("&hq=" + encodeURIComponent(q || ""));
  return "cache/?docId=" + encodeURIComponent(hit.doc_id) + hl;
}

/**
 * Plain-text title for a result document, for use in aria-label and other
 * text-only contexts. Strips server-injected highlight markup (<strong>/<em>)
 * from content_title, then decodes the closed set of HTML entities
 * LaFunctions.escape() emits (&amp; &lt; &gt; &#034; &#039;) so the accessible
 * name matches the visible title instead of reading raw entities to a
 * screen-reader user.
 *
 * Decoding happens ONLY on the content_title branch. The d.title / d.url
 * fallback (used when content_title is absent) are raw, unescaped indexed
 * fields the server does NOT escape, so they must never be decoded — and,
 * for the same reason, this does a targeted string replace rather than the
 * usual `div.innerHTML = raw; div.textContent` idiom: that idiom cannot tell
 * an escaped content_title apart from a raw title/url fallback, so it would
 * parse attacker-influenced markup on the fallback path.
 *
 * @param {object|null} d - result document object
 * @returns {string}
 */
export function plainTitle(d) {
  if (!d) return "";
  const fromContentTitle = !!d.content_title;
  const raw = d.content_title || d.title || d.url || "";
  const stripped = String(raw).replace(/<\/?(?:strong|em)>/g, "");
  if (!fromContentTitle) return stripped;
  // Decode &amp; LAST: decoding it first would turn a literal "&amp;#039;"
  // (an escaped ampersand followed by the literal text "#039;") into "'",
  // silently corrupting the source text.
  return stripped
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#034;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&amp;/g, "&");
}

/**
 * Featured-answer ("best bet") HTML snippets from a search response.
 *
 * related_contents is admin-authored RAW HTML from /admin/relatedcontent/ and is
 * NOT escaped by core — callers MUST pass each entry through
 * format.js sanitizeAdminHtml() before it reaches the live DOM.
 *
 * @param {object|null} env - the unwrapped /api/v2/search envelope
 * @returns {string[]}
 */
export function bestBets(env) {
  if (!env || !Array.isArray(env.related_contents)) return [];
  return env.related_contents.filter(s => typeof s === "string" && s.trim() !== "");
}

/**
 * The place line of a result (the "breadcrumb"). Fess has no breadcrumb field, so it is built
 * from what the document does carry:
 *
 *  1. the document's labels (the `label` field, a list of label values), as the names the
 *     caller can resolve. `label` is in the /api/v2/search response only when the server lists
 *     it in BOTH query.additional.response.fields and query.additional.api.response.fields.
 *     A value the caller cannot name is skipped, never shown as a code.
 *  2. otherwise the location of the document: the host and the folders of `site_path` (or of the
 *     URL), without the file name.
 *
 * Nothing is invented: a document with neither has no place line.
 *
 * @param {object|null} d - result document
 * @param {function(string):string} [nameOf] - label value -> display name ("" when unknown)
 * @returns {{kind:"label"|"path"|"", parts:string[]}}
 */
export function crumbParts(d, nameOf) {
  if (!d) return { kind: "", parts: [] };
  const raw = Array.isArray(d.label) ? d.label : (typeof d.label === "string" && d.label ? [d.label] : []);
  const names = [];
  for (const v of raw) {
    const name = typeof nameOf === "function" ? nameOf(String(v)) : "";
    if (name && !names.includes(name)) names.push(name);
  }
  if (names.length > 0) return { kind: "label", parts: names };

  const where = String(d.site_path || d.site || "") || String(d.url || "").replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
  const segments = where.split("?")[0].split("#")[0].split("/").filter(Boolean).map(seg => {
    try { return decodeURIComponent(seg); } catch { return seg; }
  });
  if (segments.length === 0) return { kind: "", parts: [] };
  // The last segment is the file (or the page); the place is what leads to it.
  const parts = segments.length > 1 ? segments.slice(0, -1) : segments;
  return { kind: "path", parts };
}

/**
 * The file type of a result, lower case ("html", "pdf", "msword"...), or "" when unknown.
 *
 * @param {object|null} d
 * @returns {string}
 */
export function fileType(d) {
  if (!d || typeof d.filetype !== "string") return "";
  return d.filetype.trim().toLowerCase();
}
