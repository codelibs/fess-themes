// SPDX-License-Identifier: Apache-2.0
// scholarly: the DOM-free helpers of assets/scholarly.js - the bibliographic record of a hit, the plain-text and BibTeX
// citations, the publication-year timeline, the facet and year clauses and the sort options. Every case also runs on a
// hit that has none of the catalogue fields (a stock Fess document), because the theme must degrade, not break.

import { describe, it, expect } from "vitest";
import { loadModule } from "./helpers/themes.js";

const S = await loadModule("scholarly", "scholarly.js");

const WORDS = { nodate: "n.d.", retrieved: (date, url) => `Retrieved ${date}, from ${url}` };
const DAY = new Date(2026, 11, 22);

/** A hit as /api/v2/search returns it for a document with the catalogue fields. */
const FULL = {
  title: "Notes on the Analytical Engine",
  url: "https://repo.example.org/notes.pdf",
  host: "repo.example.org",
  filetype: "pdf",
  author: ["Lovelace, Ada", "Babbage, Charles"],
  publisher: "Taylor's Scientific Memoirs",
  pub_year: "1843",
  doc_type: "article",
  doi: "10.5555/memoirs.1843.3",
};

/** A hit of a stock Fess: no catalogue field at all. */
const STOCK = { title: "Opening hours", url: "https://repo.example.org/hours.html", host: "repo.example.org", filetype: "html", last_modified: "2024-05-02T00:00:00.000Z" };

describe("authorsOf", () => {
  it("takes a multi-valued field as it is", () => {
    expect(S.authorsOf({ author: ["Lovelace, Ada", "Babbage, Charles"] })).toEqual(["Lovelace, Ada", "Babbage, Charles"]);
  });
  it("splits a string on semicolons, bars and line breaks, never on a comma", () => {
    expect(S.authorsOf({ author: "Lovelace, Ada; Babbage, Charles | Menabrea, Luigi\nSomerville, Mary" }))
      .toEqual(["Lovelace, Ada", "Babbage, Charles", "Menabrea, Luigi", "Somerville, Mary"]);
  });
  it("drops blanks and repeats, and non-text values", () => {
    expect(S.authorsOf({ author: [" Ada ", "", "Ada", 5, null, "Ada;;Bob"] })).toEqual(["Ada", "Bob"]);
  });
  it("is empty without the field", () => {
    expect(S.authorsOf(STOCK)).toEqual([]);
    expect(S.authorsOf(null)).toEqual([]);
  });
  it("keeps a CJK name as it is", () => {
    expect(S.authorsOf({ author: "山田 太郎; 田中 花子" })).toEqual(["山田 太郎", "田中 花子"]);
  });
});

describe("year and DOI", () => {
  it("reads a four-digit year out of a year or a date, as text or a number, first of several", () => {
    expect(S.yearOf({ pub_year: "2019" })).toBe(2019);
    expect(S.yearOf({ pub_year: "2019/05/12" })).toBe(2019);
    expect(S.yearOf({ pub_year: "May 2019" })).toBe(2019);
    expect(S.yearOf({ pub_year: 2019 })).toBe(2019);
    expect(S.yearOf({ pub_year: ["2018", "2019"] })).toBe(2018);
  });
  it("is null for no year, a number that is not one, or nothing", () => {
    expect(S.yearOf(STOCK)).toBeNull();
    expect(S.yearOf({ pub_year: "unknown" })).toBeNull();
    expect(S.yearOf({ pub_year: "20190" })).toBeNull();
    expect(S.yearOf({ pub_year: "0999" })).toBeNull();
    expect(S.yearOf(null)).toBeNull();
  });
  it("normalizes a DOI written bare, with doi:, or as a doi.org link", () => {
    for (const v of ["10.5555/abc.1", "doi:10.5555/abc.1", "DOI: 10.5555/abc.1", "https://doi.org/10.5555/abc.1", "https://dx.doi.org/10.5555/abc.1."]) {
      expect(S.doiOf({ doi: v })).toBe("10.5555/abc.1");
    }
  });
  it("has no DOI when the field holds none", () => {
    expect(S.doiOf(STOCK)).toBe("");
    expect(S.doiOf({ doi: "not a doi" })).toBe("");
  });
  it("builds the doi.org link with each path segment encoded", () => {
    expect(S.doiUrl("10.5555/abc.1")).toBe("https://doi.org/10.5555/abc.1");
    expect(S.doiUrl("10.1002/(SICI)1097<x>#1")).toBe("https://doi.org/10.1002/(SICI)1097%3Cx%3E%231");
    expect(S.doiUrl("")).toBe("");
  });
});

describe("typeOf", () => {
  it("maps the names a deployment may use to the kinds the theme knows", () => {
    for (const [raw, kind] of [["article", "article"], ["Journal-Article", "article"], ["working paper", "preprint"], ["Book Chapter", "chapter"],
      ["dissertation", "thesis"], ["inproceedings", "conference"], ["webpage", "web"], ["Dataset", "dataset"], ["report", "report"], ["monograph", "book"]]) {
      expect(S.typeOf({ doc_type: raw }).kind).toBe(kind);
    }
  });
  it("calls a kind it does not know other, and keeps what was written", () => {
    expect(S.typeOf({ doc_type: "Poster session" })).toEqual({ kind: "other", raw: "Poster session", format: "" });
  });
  it("has no kind without doc_type; the badge then names the file format", () => {
    expect(S.typeOf(STOCK)).toEqual({ kind: "", raw: "", format: "html" });
  });
  it("is not fooled by the names of Object.prototype", () => {
    expect(S.typeOf({ doc_type: "constructor" }).kind).toBe("other");
    expect(S.typeOf({ doc_type: "__proto__" }).kind).toBe("other");
  });
  it("lists the kinds that have a message and a badge", () => {
    expect(S.TYPE_KINDS).toEqual(["article", "book", "chapter", "thesis", "report", "conference", "preprint", "dataset", "web"]);
  });
});

describe("recordOf and bylineOf", () => {
  it("collects the catalogue fields of a full hit", () => {
    expect(S.recordOf(FULL)).toEqual({
      authors: ["Lovelace, Ada", "Babbage, Charles"], publisher: "Taylor's Scientific Memoirs", year: 1843,
      doi: "10.5555/memoirs.1843.3", type: { kind: "article", raw: "article", format: "pdf" }, host: "repo.example.org",
    });
  });
  it("is an empty record for a stock hit, and for no hit", () => {
    expect(S.recordOf(STOCK)).toEqual({ authors: [], publisher: "", year: null, doi: "", type: { kind: "", raw: "", format: "html" }, host: "repo.example.org" });
    expect(S.recordOf(undefined).authors).toEqual([]);
  });
  it("shows the first three authors and says there are more", () => {
    expect(S.bylineOf(["a", "b", "c", "d"])).toEqual({ shown: ["a", "b", "c"], more: true });
    expect(S.bylineOf(["a", "b", "c"])).toEqual({ shown: ["a", "b", "c"], more: false });
    expect(S.bylineOf([])).toEqual({ shown: [], more: false });
  });
});

describe("citationText", () => {
  it("writes authors (year). Title. Publisher. DOI-link", () => {
    expect(S.citationText({ title: FULL.title, url: FULL.url, record: S.recordOf(FULL), retrieved: DAY }, WORDS))
      .toBe("Lovelace, Ada; Babbage, Charles (1843). Notes on the Analytical Engine. Taylor's Scientific Memoirs. https://doi.org/10.5555/memoirs.1843.3");
  });
  it("does not double a full stop that the title or the publisher already has", () => {
    const rec = { ...S.recordOf(FULL), publisher: "Press Inc." };
    expect(S.citationText({ title: "Why?", url: "", record: rec }, WORDS)).toContain("Why? Press Inc. ");
  });
  it("puts the title first when there is no author, and says n.d. without a year", () => {
    const rec = { ...S.recordOf(FULL), authors: [], year: null };
    expect(S.citationText({ title: "Notes", url: FULL.url, record: rec, retrieved: DAY }, WORDS))
      .toBe("Notes. (n.d.). Taylor's Scientific Memoirs. https://doi.org/10.5555/memoirs.1843.3");
  });
  it("cites a page with no catalogue field by its title and link, with the day it was retrieved", () => {
    expect(S.citationText({ title: STOCK.title, url: STOCK.url, record: S.recordOf(STOCK), retrieved: DAY }, WORDS))
      .toBe("Opening hours. (n.d.). Retrieved 2026-12-22, from https://repo.example.org/hours.html");
  });
  it("links the document itself when there is a year but no DOI", () => {
    const rec = { ...S.recordOf(FULL), doi: "" };
    expect(S.citationText({ title: "Notes", url: FULL.url, record: rec }, WORDS)).toMatch(/ https:\/\/repo\.example\.org\/notes\.pdf$/);
  });
  it("copes with a title that is missing", () => {
    expect(S.citationText({ title: "", url: STOCK.url, record: S.recordOf(STOCK), retrieved: DAY }, WORDS)).toContain("https://repo.example.org/hours.html.");
  });
});

describe("citationBibtex", () => {
  it("writes an @article with the publisher as the journal and the authors joined by and", () => {
    const out = S.citationBibtex({ title: FULL.title, url: FULL.url, record: S.recordOf(FULL), retrieved: DAY });
    expect(out).toBe([
      "@article{lovelace1843notes,",
      "  title = {Notes on the Analytical Engine},",
      "  author = {Lovelace, Ada and Babbage, Charles},",
      "  year = {1843},",
      "  journal = {Taylor's Scientific Memoirs},",
      "  doi = {10.5555/memoirs.1843.3},",
      "  url = {https://repo.example.org/notes.pdf}",
      "}",
    ].join("\n"));
  });
  it("maps the other kinds: book, chapter and conference have their own entry; the rest is @misc", () => {
    const entry = kind => S.citationBibtex({ title: "T", url: "", record: { ...S.recordOf(FULL), type: { kind, raw: kind, format: "" } } }).split("{")[0];
    expect(entry("book")).toBe("@book");
    expect(entry("chapter")).toBe("@incollection");
    expect(entry("conference")).toBe("@inproceedings");
    for (const k of ["thesis", "report", "preprint", "dataset", "web", "other", ""]) expect(entry(k)).toBe("@misc");
  });
  it("puts the publisher of a chapter or a conference paper in booktitle", () => {
    const out = S.citationBibtex({ title: "T", url: "", record: { ...S.recordOf(FULL), type: { kind: "conference", raw: "", format: "" } } });
    expect(out).toContain("booktitle = {Taylor's Scientific Memoirs}");
  });
  it("never leaves a brace without its partner, whatever the title, the authors and the publisher hold", () => {
    // BibTeX counts the braces of a field and ignores a backslash in front of one.
    const depthOk = (entry) => {
      let depth = 0;
      let opened = false;
      for (let i = 0; i < entry.length; i++) {
        if (entry[i] === "{") { depth++; opened = true; } else if (entry[i] === "}") depth--;
        if (depth < 0) return false;
        if (opened && depth === 0 && i < entry.length - 1) return false;   // the entry closes at its last character and not before
      }
      return opened && depth === 0;
    };
    const nasty = [
      "lone { brace", "lone } brace", "} before {", "{{ two open", "}} two close", "{balanced} and { lone", "a {b {c} d",
      "\\{ \\} \\ % & # _ $ ~ ^", "line\nbreak { and\r\n} more", "{", "}", "{}", "}{",
    ];
    for (const text of nasty) {
      const rec = { ...S.recordOf(FULL), authors: [text, "B, " + text], publisher: text };
      for (const kind of ["article", "book", "chapter", "conference", "thesis", ""]) {
        const entry = S.citationBibtex({ title: text, url: "https://x.example/{a}", record: { ...rec, type: { kind, raw: kind, format: "" }, doi: "10.5555/{x" } });
        expect(depthOk(entry), JSON.stringify(text) + " as " + kind + "\n" + entry).toBe(true);
      }
    }
  });
  it("writes a lone brace as text and keeps the braces that pair up", () => {
    expect(S.bibtexEscape("lone { brace")).toBe("lone \\textbraceleft{} brace");
    expect(S.bibtexEscape("lone } brace")).toBe("lone \\textbraceright{} brace");
    expect(S.bibtexEscape("a {b} c } {")).toBe("a \\{b\\} c \\textbraceright{} \\textbraceleft{}");
    expect(S.bibtexEscape("{pure} title")).toBe("\\{pure\\} title");
  });
  it("escapes the characters BibTeX reads as markup, but keeps URL and DOI as they are", () => {
    const rec = { ...S.recordOf(FULL), authors: ["A & B"], doi: "10.5555/a_b#1" };
    const out = S.citationBibtex({ title: "100% {pure} C_sharp ~ $", url: "https://x.example/?a=1&b=2", record: rec });
    expect(out).toContain("title = {100\\% \\{pure\\} C\\_sharp \\~{} \\$}");
    expect(out).toContain("author = {A \\& B}");
    expect(out).toContain("doi = {10.5555/a_b#1}");
    expect(out).toContain("url = {https://x.example/?a=1&b=2}");
  });
  it("writes only the fields it has, and the retrieval date of a page with neither year nor DOI", () => {
    const out = S.citationBibtex({ title: STOCK.title, url: STOCK.url, record: S.recordOf(STOCK), retrieved: DAY });
    expect(out).toBe(["@misc{refnd" + "opening,", "  title = {Opening hours},", "  url = {https://repo.example.org/hours.html},", "  urldate = {2026-12-22}", "}"].join("\n"));
  });
  it("makes an ASCII key: family name, year, first long word of the title", () => {
    const key = (authors, title, year) => S.bibtexKey({ title, record: { authors, year } });
    expect(key(["Lovelace, Ada"], "Notes on the engine", 1843)).toBe("lovelace1843notes");
    expect(key(["Ada Lovelace"], "On it", 1843)).toBe("lovelace1843");
    expect(key(["Müller, Jörg"], "Über Alles", null)).toBe("mullerndalles");
    expect(key(["山田 太郎"], "日本語", 2020)).toBe("ref2020");
    expect(key([], "A study", 2001)).toBe("ref2001study");
  });
});

describe("timelineOf", () => {
  const buckets = years => years.map(([value, count]) => ({ value, count }));
  it("is empty when no value is a year", () => {
    expect(S.timelineOf(buckets([["unknown", 3]])).bars).toEqual([]);
    expect(S.timelineOf([]).bars).toEqual([]);
    expect(S.timelineOf(undefined).bars).toEqual([]);
  });
  it("draws year by year up to ten years, with the gaps as bars of 0", () => {
    const t = S.timelineOf(buckets([["2019", 3], ["2021", 5]]));
    expect(t.width).toBe(1);
    expect(t.bars).toEqual([
      { label: "2019", from: 2019, to: 2019, count: 3 },
      { label: "2020", from: 2020, to: 2020, count: 0 },
      { label: "2021", from: 2021, to: 2021, count: 5 },
    ]);
    expect(t.max).toBe(5);
  });
  it("never has more than ten bars, however long the span", () => {
    // 1066-2024 and 1000-2999 are the spans that used to leave 11 to 20 bars
    for (const [from, to] of [[2008, 2025], [1800, 2025], [1200, 2025], [2010, 2019], [2000, 2019], [1500, 2025], [1066, 2024], [1000, 2999]]) {
      const t = S.timelineOf(buckets(Array.from({ length: to - from + 1 }, (_, i) => [String(from + i), 1])));
      expect(t.bars.length).toBeLessThanOrEqual(S.TIMELINE_BARS);
      expect(t.bars.reduce((n, b) => n + b.count, 0)).toBe(to - from + 1);
      // the buckets are contiguous and equally wide
      t.bars.forEach((b, i) => { expect(b.to - b.from + 1).toBe(t.width); if (i) expect(b.from).toBe(t.bars[i - 1].to + 1); });
    }
  });
  it("widens the bars to 200 years and more for a span of a thousand years, so there are still ten at most", () => {
    const t = S.timelineOf(buckets([["1066", 1], ["2024", 2]]));
    expect(t.width).toBe(200);
    expect(t.bars.length).toBeLessThanOrEqual(10);
    expect(t.bars[0]).toEqual({ label: "1000\u20131199", from: 1000, to: 1199, count: 1 });
    expect(t.bars.at(-1)).toEqual({ label: "2000\u20132199", from: 2000, to: 2199, count: 2 });
    expect(S.timelineOf(buckets([["1000", 1], ["2999", 1]])).width).toBe(200);
  });
  it("aligns wider buckets to a multiple of their width and labels them from-to", () => {
    const t = S.timelineOf(buckets([["2008", 1], ["2025", 2]]));
    expect(t.width).toBe(2);
    expect(t.bars[0]).toEqual({ label: "2008\u20132009", from: 2008, to: 2009, count: 1 });
    expect(t.bars.at(-1)).toEqual({ label: "2024\u20132025", from: 2024, to: 2025, count: 2 });
    expect(S.timelineOf(buckets([["1975", 1], ["2025", 1]])).width).toBe(10);
  });
  it("adds the counts of a bucket, and ignores a zero or a broken count", () => {
    const t = S.timelineOf(buckets([["2019", 2], ["2019/05", 3], ["2020", 0], ["2021", "x"]]));
    expect(t.bars.map(b => b.count)).toEqual([5]);
  });
  it("sizes bars against the tallest and never draws a bar with records as invisible", () => {
    expect(S.barHeight(50, 100)).toBe(50);
    expect(S.barHeight(100, 100)).toBe(100);
    expect(S.barHeight(1, 1000)).toBe(4);
    expect(S.barHeight(0, 100)).toBe(0);
    expect(S.barHeight(5, 0)).toBe(0);
  });
  it("selects the bars inside the chosen years", () => {
    const bar = { from: 2010, to: 2019 };
    expect(S.barSelected(bar, { from: 2010, to: 2019 })).toBe(true);
    expect(S.barSelected(bar, { from: 2000, to: 2029 })).toBe(true);
    expect(S.barSelected(bar, { from: 2015, to: 2015 })).toBe(false);
    expect(S.barSelected(bar, null)).toBe(false);
  });
});

describe("clauses", () => {
  it("quotes a facet value the query syntax would not read as one term, and reads it back", () => {
    for (const v of ["alpha", "Lovelace, Ada", 'say "hi"', "a\\b", "x:y", "AND", "-flag", "山田 太郎", "(a)", "a b"]) {
      const clause = S.facetClause("author", v);
      expect(S.parseFacetClause(clause, ["author"])).toEqual({ field: "author", value: v });
    }
    expect(S.facetClause("label", "alpha")).toBe("label:alpha");
    expect(S.facetClause("author", "Lovelace, Ada")).toBe('author:"Lovelace, Ada"');
  });
  it("leaves a clause of another field, a range or an expression alone", () => {
    expect(S.parseFacetClause("filetype:pdf", ["author", "label"])).toBeNull();
    expect(S.parseFacetClause("author:[a TO b]", ["author"])).toBeNull();
    expect(S.parseFacetClause("noclause", ["author"])).toBeNull();
    expect(S.parseFacetClause("author:", ["author"])).toBeNull();
  });
  it("writes a year selection as pub_year:2019 or pub_year:[2010 TO 2019] and reads it back", () => {
    expect(S.yearClause({ from: 2019, to: 2019 })).toBe("pub_year:2019");
    expect(S.yearClause({ from: 2010, to: 2019 })).toBe("pub_year:[2010 TO 2019]");
    expect(S.parseYearClause("pub_year:2019")).toEqual({ from: 2019, to: 2019 });
    expect(S.parseYearClause("pub_year:[2010 TO 2019]")).toEqual({ from: 2010, to: 2019 });
  });
  it("does not take another clause for a year selection", () => {
    for (const c of ["pub_year:abc", "pub_year:[2019 TO 2010]", "year:2019", "pub_year:2019 OR x", "pub_year:20190"]) expect(S.parseYearClause(c)).toBeNull();
  });
  it("reads a year only as parseYear does: 1000 to 2999, at both ends of a range", () => {
    expect(S.parseYearClause("pub_year:1000")).toEqual({ from: 1000, to: 1000 });
    expect(S.parseYearClause("pub_year:[1000 TO 2999]")).toEqual({ from: 1000, to: 2999 });
    for (const c of ["pub_year:0999", "pub_year:0000", "pub_year:3000", "pub_year:[0999 TO 2019]", "pub_year:[2010 TO 3000]", "pub_year:[0001 TO 0002]"]) expect(S.parseYearClause(c)).toBeNull();
  });
});

describe("facets and sort of the deployment", () => {
  const FULL_CFG = { facet_fields: ["label", "doc_type", "author", "pub_year"], sort_options: [
    { value: "", label_key: "labels.search_result_sort_score_desc" },
    { value: "score.desc", label_key: "labels.search_result_sort_score_desc" },
    { value: "filename.asc", label_key: "labels.search_result_sort_filename_asc" },
    { value: "last_modified.desc", label_key: "labels.search_result_sort_last_modified_desc" },
    { value: "last_modified.asc", label_key: "labels.search_result_sort_last_modified_asc" },
    { value: "click_count.desc", label_key: "labels.search_result_sort_click_count_desc" },
  ] };
  it("asks for label first, then the fields the server lists, once each", () => {
    expect(S.facetFieldsFor(FULL_CFG)).toEqual(["label", "doc_type", "author", "pub_year"]);
    expect(S.facetFieldsFor({ facet_fields: ["author", "label", "", 7] })).toEqual(["label", "author"]);
  });
  it("asks for label alone from a server that sends no list, and from no config", () => {
    expect(S.facetFieldsFor({})).toEqual(["label"]);
    expect(S.facetFieldsFor(null)).toEqual(["label"]);
  });
  it("knows the year field is declared only when the server lists it", () => {
    expect(S.hasYearField(FULL_CFG)).toBe(true);
    expect(S.hasYearField({ facet_fields: ["label"] })).toBe(false);
    expect(S.hasYearField(null)).toBe(false);
  });
  it("sorts newest and oldest by pub_year when the year field is declared", () => {
    expect(S.sortOptionsFor(FULL_CFG).map(o => o.value)).toEqual(["", "pub_year.desc", "pub_year.asc", "filename.asc", "last_modified.desc", "last_modified.asc", "click_count.desc"]);
    expect(S.sortOptionsFor(FULL_CFG).slice(0, 3).map(o => o.label_key)).toEqual(["scholarly.sort_relevance", "scholarly.sort_newest", "scholarly.sort_oldest"]);
  });
  it("sorts newest and oldest by the last change of the document when it is not, without the same option twice", () => {
    const opts = S.sortOptionsFor({ ...FULL_CFG, facet_fields: ["label"] });
    expect(opts.map(o => o.value)).toEqual(["", "last_modified.desc", "last_modified.asc", "filename.asc", "click_count.desc"]);
    expect(new Set(opts.map(o => o.value)).size).toBe(opts.length);
  });
  it("has its own three options when the server sends none", () => {
    expect(S.sortOptionsFor(undefined).map(o => o.value)).toEqual(["", "last_modified.desc", "last_modified.asc"]);
  });
});
