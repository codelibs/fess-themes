// SPDX-License-Identifier: Apache-2.0
// Pure, DOM-free helpers for the bibliographic side of the scholarly theme: reading a record (authors,
// publisher, year, DOI, type) out of a search hit, the plain-text and BibTeX citations built from it, the
// publication-year timeline, the theme's own sort options and the ex_q clauses of its facets.
// Kept out of search.js so they can be unit tested under plain Node.
//
// Nothing here assumes a field exists. Fess returns title, url, host, content_description, last_modified,
// filetype and the labels for every document; author, publisher, pub_year, doc_type and doi are fields the
// deployment fills (see the README), and a record without them is shown and cited with what it has.

/** The index fields the theme reads besides the ones every Fess document has. */
export const FIELDS = Object.freeze({
  author: "author",
  publisher: "publisher",
  year: "pub_year",
  type: "doc_type",
  doi: "doi",
});

const MAX_AUTHORS = 100;

/** The first element of an array, or the value itself. */
function first(value) {
  return Array.isArray(value) ? value[0] : value;
}

/** A trimmed string of a field value, "" for anything that is not text or a number. */
function text(value) {
  const v = first(value);
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return typeof v === "string" ? v.trim() : "";
}

/**
 * The authors of a hit. The field may be multi-valued (an array) or one string in which the authors are
 * separated by a semicolon, a vertical bar or a line break; a comma is part of a name ("Lovelace, Ada") and
 * never splits. Blank and repeated names are dropped.
 *
 * @param {object} hit
 * @returns {string[]}
 */
export function authorsOf(hit) {
  const raw = hit ? hit[FIELDS.author] : null;
  const parts = [];
  for (const item of Array.isArray(raw) ? raw : [raw]) {
    if (typeof item !== "string") continue;
    item.split(/[;|\r\n]+/).forEach(p => parts.push(p.trim()));
  }
  return [...new Set(parts.filter(Boolean))].slice(0, MAX_AUTHORS);
}

/** True for a year the theme reads: four digits from 1000 to 2999. */
function isYear(y) {
  return y >= 1000 && y <= 2999;
}

/** A four-digit year in a text ("2019", "2019-05-12", "May 2019"), or null. */
export function parseYear(value) {
  const s = text(value);
  const m = s.match(/(?:^|\D)(\d{4})(?!\d)/);
  if (!m) return null;
  const y = Number(m[1]);
  return isYear(y) ? y : null;
}

/** The publication year of a hit (pub_year), or null. */
export function yearOf(hit) {
  return hit ? parseYear(hit[FIELDS.year]) : null;
}

const DOI_PATTERN = /10\.\d{4,9}\/\S+/;

/** The bare DOI ("10.1000/xyz") of a hit, whether the field holds it bare, as "doi:..." or as a doi.org link; "" when it holds none. */
export function doiOf(hit) {
  const m = text(hit ? hit[FIELDS.doi] : null).match(DOI_PATTERN);
  return m ? m[0].replace(/[.,;)\]]+$/, "") : "";
}

/** The doi.org link of a bare DOI. */
export function doiUrl(doi) {
  return doi ? "https://doi.org/" + doi.split("/").map(encodeURIComponent).join("/") : "";
}

// What a deployment may call each kind of item -> the kind the theme has a badge and a label for.
const TYPE_ALIASES = Object.freeze({
  article: "article", "journal-article": "article", journal: "article", paper: "article", "research-article": "article",
  book: "book", monograph: "book", ebook: "book",
  chapter: "chapter", "book-chapter": "chapter", incollection: "chapter",
  thesis: "thesis", dissertation: "thesis", phdthesis: "thesis", mastersthesis: "thesis",
  report: "report", "technical-report": "report", techreport: "report", whitepaper: "report",
  conference: "conference", "conference-paper": "conference", proceedings: "conference", inproceedings: "conference",
  preprint: "preprint", "working-paper": "preprint",
  dataset: "dataset", data: "dataset",
  web: "web", webpage: "web", website: "web", page: "web",
});

/** The kinds the theme has a message (scholarly.type_<kind>) and a badge colour for. */
export const TYPE_KINDS = Object.freeze([...new Set(Object.values(TYPE_ALIASES))]);

/**
 * The kind of item a hit is.
 *   kind  - one of TYPE_KINDS for a doc_type the theme knows, "other" for one it does not (raw is then shown as it is),
 *           "" when the hit has no doc_type (the badge then names the file format).
 *   raw   - the doc_type as written
 *   format - the filetype of the hit, lower-cased
 *
 * @param {object} hit
 * @returns {{kind: string, raw: string, format: string}}
 */
export function typeOf(hit) {
  const raw = text(hit ? hit[FIELDS.type] : null);
  const key = raw.toLowerCase().replace(/[\s_]+/g, "-");
  const format = text(hit ? hit.filetype : null).toLowerCase();
  if (!raw) return { kind: "", raw: "", format };
  return { kind: Object.prototype.hasOwnProperty.call(TYPE_ALIASES, key) ? TYPE_ALIASES[key] : "other", raw, format };
}

/**
 * The bibliographic record of a hit.
 *
 * @param {object} hit one element of the data array of /api/v2/search
 * @returns {{authors: string[], publisher: string, year: (number|null), doi: string, type: {kind: string, raw: string, format: string}, host: string}}
 */
export function recordOf(hit) {
  const h = hit || {};
  return {
    authors: authorsOf(h),
    publisher: text(h[FIELDS.publisher]),
    year: yearOf(h),
    doi: doiOf(h),
    type: typeOf(h),
    host: text(h.host) || text(h.site),
  };
}

/**
 * The authors a card shows: the first `max`, and whether more follow ("et al.").
 *
 * @param {string[]} authors
 * @param {number} [max=3]
 * @returns {{shown: string[], more: boolean}}
 */
export function bylineOf(authors, max = 3) {
  const list = Array.isArray(authors) ? authors : [];
  return { shown: list.slice(0, max), more: list.length > max };
}

// --------------------------------------------------------------------------------------------- citation

function endSentence(s) {
  return /[.!?]$/.test(s) ? s : s + ".";
}

/** yyyy-mm-dd of a Date, in the local time zone. */
export function isoDate(date) {
  const d = date instanceof Date ? date : new Date();
  const p = n => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
}

/**
 * A plain-text reference: authors (year). Title. Publisher. DOI or link.
 * Names are written as the catalogue holds them; the theme does not guess a family name. A record without a year is
 * cited as "(n.d.)", and a record that has neither a year nor a DOI (a web page) ends with the date it was retrieved.
 *
 * @param {{title: string, url: string, record: object, retrieved?: Date}} source
 * @param {{nodate: string, retrieved: function(string, string): string}} words the localized words ("n.d." and the "Retrieved {date}, from {url}" phrase)
 * @returns {string}
 */
export function citationText(source, words) {
  const rec = source.record;
  const title = endSentence((source.title || source.url || "").trim());
  const year = "(" + (rec.year != null ? rec.year : words.nodate) + ")";
  const link = rec.doi ? doiUrl(rec.doi) : (source.url || "");
  const parts = [];
  if (rec.authors.length > 0) {
    parts.push(rec.authors.join("; ") + " " + year + ".", title);
  } else {
    parts.push(title, year + ".");
  }
  if (rec.publisher) parts.push(endSentence(rec.publisher));
  if (link) {
    parts.push(rec.year == null && !rec.doi && source.url ? words.retrieved(isoDate(source.retrieved), link) : link);
  }
  return parts.join(" ");
}

const BIBTEX_ESCAPES = { "\\": "\\textbackslash{}", "&": "\\&", "%": "\\%", "$": "\\$", "#": "\\#", "_": "\\_", "~": "\\~{}", "^": "\\^{}" };

/**
 * A value for a BibTeX field written between braces. BibTeX counts the braces of a field and takes no notice of a backslash
 * before one, so a brace that has no partner would keep the field open and swallow the entries after it. Braces that pair
 * up are written as \{ and \} (they balance), a lone one as \textbraceleft{} or \textbraceright{}.
 */
export function bibtexEscape(value) {
  const text = String(value).replace(/\s+/g, " ").trim();
  const open = [];
  const paired = new Set();
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "{") open.push(i);
    else if (text[i] === "}" && open.length > 0) { paired.add(open.pop()); paired.add(i); }
  }
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "{" || c === "}") out += paired.has(i) ? "\\" + c : (c === "{" ? "\\textbraceleft{}" : "\\textbraceright{}");
    else out += Object.prototype.hasOwnProperty.call(BIBTEX_ESCAPES, c) ? BIBTEX_ESCAPES[c] : c;
  }
  return out;
}

const BIBTEX_ENTRY = Object.freeze({
  article: ["article", "journal"],
  book: ["book", "publisher"],
  chapter: ["incollection", "booktitle"],
  conference: ["inproceedings", "booktitle"],
});

function asciiWord(s) {
  return s.normalize("NFKD").replace(/[^A-Za-z0-9]/g, "").toLowerCase();
}

/** The citation key: first author's family name + year + first long word of the title, ASCII only ("lovelace1843notes"). */
export function bibtexKey(source) {
  const rec = source.record;
  let family = "";
  if (rec.authors.length > 0) {
    const name = rec.authors[0];
    family = asciiWord(name.includes(",") ? name.split(",")[0] : name.split(/\s+/).pop());
  }
  const word = (String(source.title || "").normalize("NFKD").match(/[A-Za-z]{4,}/) || [""])[0].toLowerCase();
  return (family || "ref") + (rec.year != null ? rec.year : "nd") + word;
}

/**
 * A BibTeX entry. The entry type follows doc_type (article, book, chapter, conference paper; every other kind is @misc); the
 * publisher is the journal of an article and the book title of a chapter or a conference paper. Authors are joined with "and".
 *
 * @param {{title: string, url: string, record: object, retrieved?: Date}} source
 * @returns {string}
 */
export function citationBibtex(source) {
  const rec = source.record;
  const [entry, publisherField] = BIBTEX_ENTRY[rec.type.kind] || ["misc", "publisher"];
  const fields = [];
  // mode "verbatim": a DOI or a link, which BibTeX reads as it is (braces would unbalance the entry, so they go); "ready": already escaped.
  const add = (name, value, mode) => {
    if (!value) return;
    const text = mode === "ready" ? value : mode === "verbatim" ? String(value).replace(/[{}]/g, "") : bibtexEscape(value);
    fields.push("  " + name + " = {" + text + "}");
  };
  add("title", source.title || source.url);
  add("author", rec.authors.map(bibtexEscape).join(" and "), "ready");
  add("year", rec.year);
  add(publisherField, rec.publisher);
  add("doi", rec.doi, "verbatim");
  add("url", source.url, "verbatim");
  if (rec.year == null && !rec.doi && source.url) add("urldate", isoDate(source.retrieved), "verbatim");
  return "@" + entry + "{" + bibtexKey(source) + ",\n" + fields.join(",\n") + "\n}";
}

// --------------------------------------------------------------------------------------------- year timeline

/** The most bars the timeline has: each is a control and has to stay wide enough to hit. */
export const TIMELINE_BARS = 10;
const TIMELINE_WIDTHS = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000];

/**
 * The bars of the publication-year timeline from the buckets of the pub_year facet ({value, count}).
 * There are at most 10 bars, so that each is wide enough to be a control of its own: the span of the
 * years is cut into buckets of 1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500 or 1000 years (the smallest width that fits),
 * aligned to a multiple of the width. A bucket without a record in the results is a bar of count 0, so the
 * axis has no gaps. A value that is not a year is left out.
 *
 * @param {Array<{value: string, count: number}>} buckets
 * @returns {{width: number, bars: Array<{label: string, from: number, to: number, count: number}>, max: number}}
 */
export function timelineOf(buckets) {
  const counts = new Map();
  for (const b of Array.isArray(buckets) ? buckets : []) {
    const y = parseYear(String(b && b.value));
    const n = Number(b && b.count);
    if (y != null && Number.isFinite(n) && n > 0) counts.set(y, (counts.get(y) || 0) + n);
  }
  if (counts.size === 0) return { width: 1, bars: [], max: 0 };
  const years = [...counts.keys()];
  const min = Math.min(...years);
  const max = Math.max(...years);
  const bucketsFor = w => Math.floor(max / w) - Math.floor(min / w) + 1;
  // 1000 always fits: a year has four digits, so the years run from 1000 to 2999 and cover at most three buckets of 1000
  const width = TIMELINE_WIDTHS.find(w => bucketsFor(w) <= TIMELINE_BARS) || 1000;
  const bars = [];
  for (let from = Math.floor(min / width) * width; from <= max; from += width) {
    const to = from + width - 1;
    let count = 0;
    for (const [y, n] of counts) if (y >= from && y <= to) count += n;
    bars.push({ label: width === 1 ? String(from) : from + "\u2013" + to, from, to, count });
  }
  return { width, bars, max: Math.max(...bars.map(b => b.count)) };
}

/** The height of a timeline bar in percent of the tallest one; a bar with records is never below 4% so it stays visible. */
export function barHeight(count, max) {
  const n = Number(count) || 0;
  return n > 0 && max > 0 ? Math.max(4, Math.round((n / max) * 100)) : 0;
}

/** True when the bar lies inside the selected years. */
export function barSelected(bar, selection) {
  return !!selection && bar.from >= selection.from && bar.to <= selection.to;
}

// --------------------------------------------------------------------------------------------- facets and sort

// What the query syntax would not read as one plain term: white space, its special characters,
// a leading operator, and the words AND, OR and NOT.
const NEEDS_QUOTES = /[\s"\\()[\]{}:^~*?/!]|^[+\-&|<>=]|&&|\|\||^(AND|OR|NOT)$/;

/** The ex_q clause that selects one value of a field facet. */
export function facetClause(field, value) {
  const term = String(value);
  return field + ":" + (NEEDS_QUOTES.test(term) ? '"' + term.replace(/["\\]/g, "\\$&") + '"' : term);
}

/**
 * The reverse of facetClause(): {field, value} when `clause` selects one value of one of `fields`,
 * else null (a range, a boolean expression, another field), and the clause is then left as it is.
 */
export function parseFacetClause(clause, fields) {
  const colon = clause.indexOf(":");
  const field = clause.slice(0, colon);
  if (colon < 0 || !fields.includes(field)) return null;
  const term = clause.slice(colon + 1);
  const quoted = term.match(/^"((?:\\.|[^"\\])+)"$/);
  if (quoted) return { field, value: quoted[1].replace(/\\(.)/g, "$1") };
  return term && !NEEDS_QUOTES.test(term) ? { field, value: term } : null;
}

/** The ex_q clause of a year selection: pub_year:2019, or pub_year:[2010 TO 2019]. */
export function yearClause(selection) {
  return selection.from === selection.to
    ? FIELDS.year + ":" + selection.from
    : FIELDS.year + ":[" + selection.from + " TO " + selection.to + "]";
}

/** The reverse of yearClause(): {from, to} or null when the clause is not a year selection (years as parseYear reads them). */
export function parseYearClause(clause) {
  const single = String(clause).match(/^pub_year:(\d{4})$/);
  if (single) return isYear(Number(single[1])) ? { from: Number(single[1]), to: Number(single[1]) } : null;
  const range = String(clause).match(/^pub_year:\[(\d{4}) TO (\d{4})\]$/);
  const [from, to] = range ? [Number(range[1]), Number(range[2])] : [0, -1];
  return range && isYear(from) && isYear(to) && from <= to ? { from, to } : null;
}

/** True when the deployment declared the year field: it lists pub_year in query.facet.fields (ui/config facet_fields). */
export function hasYearField(cfg) {
  return !!(cfg && Array.isArray(cfg.facet_fields) && cfg.facet_fields.includes(FIELDS.year));
}

/**
 * The fields to request as field facets: label (the subjects), then what /api/v2/ui/config lists in facet_fields
 * (the server's query.facet.fields). A server that does not send the list gets label alone.
 */
export function facetFieldsFor(cfg) {
  const configured = cfg && Array.isArray(cfg.facet_fields) ? cfg.facet_fields : [];
  return [...new Set(["label", ...configured.filter(f => typeof f === "string" && f !== "")])];
}

/**
 * The sort options of the theme: relevance, newest first and oldest first, then the server's other options.
 * "Newest" sorts by pub_year when the deployment declared that field (it also has to list it in
 * query.additional.sort.fields, see the README) and by the last-modified date of the document otherwise.
 * The options are in the shape of ui/config sort_options ({value, label_key}), the labels of the theme's own are
 * message keys of the theme and the server's are its labels.* keys.
 *
 * @param {object} [cfg] ui/config
 * @returns {Array<{value: string, label_key: string}>}
 */
export function sortOptionsFor(cfg) {
  const field = hasYearField(cfg) ? FIELDS.year : "last_modified";
  const own = [
    { value: "", label_key: "scholarly.sort_relevance" },
    { value: field + ".desc", label_key: "scholarly.sort_newest" },
    { value: field + ".asc", label_key: "scholarly.sort_oldest" },
  ];
  const taken = new Set(own.map(o => o.value));
  taken.add("score.desc");
  const server = cfg && Array.isArray(cfg.sort_options) ? cfg.sort_options : [];
  return [...own, ...server.filter(o => o && o.value != null && o.value !== "" && !taken.has(o.value))];
}
