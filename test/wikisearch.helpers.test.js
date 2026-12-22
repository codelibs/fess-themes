// SPDX-License-Identifier: Apache-2.0
// wikisearch.js: the pure helpers behind the page card and the space navigation of the WikiSearch
// theme. No DOM here: what a URL says about where a page sits, how fresh a page is and how that is
// worded, which spaces a hit belongs to, and which entries the navigation lists.

import { describe, it, expect } from "vitest";
import {
  pageDate, freshness, relativeAge, deriveCrumbs, hasSeveralHosts, spacesOf, toneOf, TONES, fileKind,
  spaceEntries, activeUpdated, UPDATED_RANGES, isRelevanceSort, SORT_RECENT, MAX_TRAIL,
  FRESH_DAYS, RECENT_DAYS, AGING_DAYS
} from "../themes/wikisearch/assets/wikisearch.js";

const DAY = 24 * 3600 * 1000;
const NOW = Date.parse("2026-12-22T00:00:00Z");

describe("pageDate: when a page was edited", () => {
  it("is last_modified, then created, and never the crawl time", () => {
    expect(pageDate({ last_modified: "2026-12-01T00:00:00Z", created: "2020-01-01T00:00:00Z", timestamp: "2026-12-21T00:00:00Z" }))
      .toBe(Date.parse("2026-12-01T00:00:00Z"));
    expect(pageDate({ created: "2020-01-01T00:00:00Z", timestamp: "2026-12-21T00:00:00Z" })).toBe(Date.parse("2020-01-01T00:00:00Z"));
    expect(pageDate({ timestamp: "2026-12-21T00:00:00Z" })).toBeNull();
  });

  it("skips a value that is not a date and takes epoch milliseconds as they are", () => {
    expect(pageDate({ last_modified: "not a date", created: "2020-01-01T00:00:00Z" })).toBe(Date.parse("2020-01-01T00:00:00Z"));
    expect(pageDate({ last_modified: 1700000000000 })).toBe(1700000000000);
    expect(pageDate({ last_modified: "" })).toBeNull();
    expect(pageDate(null)).toBeNull();
    expect(pageDate(undefined)).toBeNull();
  });
});

describe("freshness: the four bands", () => {
  const at = (days) => freshness(NOW - days * DAY, NOW);

  it("puts the edge of each band on the right side", () => {
    expect(at(0)).toEqual({ band: "fresh", level: 4, days: 0 });
    expect(at(FRESH_DAYS).band).toBe("fresh");
    expect(at(FRESH_DAYS + 1)).toMatchObject({ band: "recent", level: 3 });
    expect(at(RECENT_DAYS).band).toBe("recent");
    expect(at(RECENT_DAYS + 1)).toMatchObject({ band: "aging", level: 2 });
    expect(at(AGING_DAYS).band).toBe("aging");
    expect(at(AGING_DAYS + 1)).toMatchObject({ band: "stale", level: 1 });
    expect(at(3000).band).toBe("stale");
  });

  it("counts a date in the future (a clock that runs ahead) as today", () => {
    expect(freshness(NOW + 5 * DAY, NOW)).toEqual({ band: "fresh", level: 4, days: 0 });
  });

  it("says unknown, with an empty meter, when there is no date", () => {
    for (const none of [null, undefined, NaN]) expect(freshness(none, NOW)).toEqual({ band: "unknown", level: 0, days: null });
  });
});

describe("relativeAge: '3 days ago' in the language of the page", () => {
  it("picks the unit by the age", () => {
    expect(relativeAge(NOW - 20 * 60 * 1000, "en", NOW)).toBe("this hour");
    expect(relativeAge(NOW - 5 * 3600 * 1000, "en", NOW)).toBe("5 hours ago");
    expect(relativeAge(NOW - 1 * DAY, "en", NOW)).toBe("yesterday");
    expect(relativeAge(NOW - 9 * DAY, "en", NOW)).toBe("9 days ago");
    expect(relativeAge(NOW - 21 * DAY, "en", NOW)).toBe("3 weeks ago");
    expect(relativeAge(NOW - 100 * DAY, "en", NOW)).toBe("3 months ago");
    expect(relativeAge(NOW - 400 * DAY, "en", NOW)).toBe("last year");
    expect(relativeAge(NOW - 800 * DAY, "en", NOW)).toBe("2 years ago");
  });

  it("follows the locale", () => {
    expect(relativeAge(NOW - 9 * DAY, "ja", NOW)).toBe("9 日前");
    expect(relativeAge(NOW - 9 * DAY, "de", NOW)).toBe("vor 9 Tagen");
  });

  it("falls back to English for a locale the browser does not know, and to English with no locale", () => {
    expect(relativeAge(NOW - 9 * DAY, "not a locale!", NOW)).toBe("9 days ago");
    expect(relativeAge(NOW - 9 * DAY, "", NOW)).toBe("9 days ago");
  });
});

describe("deriveCrumbs: where a page sits, read from its URL", () => {
  const crumbs = (url, extra = {}) => deriveCrumbs({ url, ...extra });

  it("leaves out the page itself and keeps the folders above it", () => {
    expect(crumbs("https://wiki.example.com/eng/platform/deploy/rollback-runbook.html"))
      .toEqual({ host: "wiki.example.com", trail: ["eng", "platform", "deploy"], full: ["eng", "platform", "deploy"] });
  });

  it("keeps the last segment when the URL ends with a slash: the page is the folder's own", () => {
    expect(crumbs("https://wiki.example.com/eng/platform/").trail).toEqual(["eng", "platform"]);
  });

  it("has no trail for a page at the root, and keeps the host", () => {
    expect(crumbs("https://wiki.example.com/index.html")).toEqual({ host: "wiki.example.com", trail: [], full: [] });
    expect(crumbs("https://wiki.example.com/").trail).toEqual([]);
  });

  it("reads - _ and + as spaces and decodes percent escapes (a Japanese path too)", () => {
    expect(crumbs("https://w.example/release-calendar/q4_plan/team+notes/page.html").trail).toEqual(["release calendar", "q4 plan", "team notes"]);
    expect(crumbs("https://w.example/people/%E6%89%8B%E7%B6%9A%E3%81%8D/%E7%B5%8C%E8%B2%BB.html").trail).toEqual(["people", "手続き"]);
  });

  it("keeps a segment that cannot be decoded as it is", () => {
    expect(crumbs("https://w.example/100%/page.html").trail).toEqual(["100%"]);
  });

  it("drops ids and the words every wiki puts in its URLs", () => {
    expect(crumbs("https://w.example/wiki/spaces/ENG/pages/123456/Deploy+Runbook").trail).toEqual(["ENG"]);
    expect(crumbs("https://w.example/display/OPS/3f2a9c0d1b2e4f5a/Page").trail).toEqual(["OPS"]);
    expect(crumbs("https://w.example/a/123e4567-e89b-12d3-a456-426614174000/b.html").trail).toEqual(["a"]);
  });

  it("folds the middle of a long trail into one ellipsis and keeps every level in full", () => {
    const c = crumbs("https://w.example/a/b/c/d/e/f/page.html");
    expect(c.full).toEqual(["a", "b", "c", "d", "e", "f"]);
    expect(c.trail).toEqual(["a", "…", "e", "f"]);
    expect(c.trail.length).toBe(MAX_TRAIL);
    expect(crumbs("https://w.example/a/b/c/d/page.html").trail).toEqual(["a", "b", "c", "d"]);
  });

  it("prefers url_link, the address the reader opens", () => {
    expect(deriveCrumbs({ url: "https://crawl.example/x/y.html", url_link: "https://open.example/p/q/z.html" }))
      .toMatchObject({ host: "open.example", trail: ["p", "q"] });
  });

  it("reads file and smb URLs, which have no host or a server for one", () => {
    expect(crumbs("file:///srv/data/eng/notes.txt")).toMatchObject({ host: "", trail: ["srv", "data", "eng"] });
    expect(crumbs("smb://fileserver/share/dept/plan.docx")).toMatchObject({ host: "fileserver", trail: ["share", "dept"] });
  });

  it("returns nothing for a hit with no usable URL", () => {
    const none = { host: "", trail: [], full: [] };
    expect(deriveCrumbs({})).toEqual(none);
    expect(deriveCrumbs(null)).toEqual(none);
    expect(crumbs("not a url")).toEqual(none);
  });
});

describe("hasSeveralHosts: only then the trail names the host", () => {
  it("is false for one host (or none) and true for two", () => {
    expect(hasSeveralHosts([])).toBe(false);
    expect(hasSeveralHosts(null)).toBe(false);
    expect(hasSeveralHosts([{ url: "https://a.example/x/y" }, { url: "https://a.example/z/w" }])).toBe(false);
    expect(hasSeveralHosts([{ url: "https://a.example/x/y" }, { url: "https://b.example/z/w" }])).toBe(true);
    expect(hasSeveralHosts([{ url: "https://a.example:8443/x" }, { url: "https://a.example/x" }])).toBe(true);
  });
});

describe("spacesOf: the spaces a hit belongs to", () => {
  const options = [{ value: "eng", name: "Engineering" }, { value: "hr", name: "" }];

  it("names a label by its option, and shows an unknown or unnamed one as its value", () => {
    expect(spacesOf({ label: ["eng", "hr", "other"] }, options)).toEqual([
      { value: "eng", name: "Engineering" }, { value: "hr", name: "hr" }, { value: "other", name: "other" }]);
  });

  it("takes one label sent as a string, drops repeats and junk, and finds none when the server sends none", () => {
    expect(spacesOf({ label: "eng" }, options)).toEqual([{ value: "eng", name: "Engineering" }]);
    expect(spacesOf({ label: ["eng", "eng", "", 7, null] }, options)).toEqual([{ value: "eng", name: "Engineering" }]);
    expect(spacesOf({}, options)).toEqual([]);
    expect(spacesOf({ label: [] }, undefined)).toEqual([]);
    expect(spacesOf(null, options)).toEqual([]);
  });
});

describe("toneOf: a space keeps its colour", () => {
  it("is stable, below TONES, and spreads the values", () => {
    expect(toneOf("eng")).toBe(toneOf("eng"));
    const seen = new Set(["eng", "people", "it", "product", "sales", "legal", "design", "ops"].map(toneOf));
    for (const n of seen) { expect(n).toBeGreaterThanOrEqual(0); expect(n).toBeLessThan(TONES); }
    expect(seen.size).toBeGreaterThan(2);
  });
});

describe("fileKind: the badge of a file that is not a web page", () => {
  it("names office, text and unknown types, and leaves a web page without one", () => {
    expect(fileKind({ filetype: "pdf" })).toEqual({ key: "pdf", icon: "fa-file-pdf" });
    expect(fileKind({ filetype: "WORD" }).key).toBe("word");
    expect(fileKind({ filetype: "odt" }).key).toBe("word");
    expect(fileKind({ filetype: "ods" }).key).toBe("excel");
    expect(fileKind({ filetype: "odp" }).key).toBe("powerpoint");
    expect(fileKind({ filetype: "txt" }).key).toBe("text");
    expect(fileKind({ filetype: "others" }).key).toBe("file");
    expect(fileKind({ filetype: "html" })).toBeNull();
    expect(fileKind({})).toBeNull();
    expect(fileKind(null)).toBeNull();
  });
});

describe("spaceEntries: the spaces of the navigation", () => {
  const options = [{ value: "eng", name: "Engineering" }, { value: "hr", name: "People" }, { value: "it", name: "IT" }];
  const facet = [{ value: "eng", count: 12 }, { value: "hr", count: 0 }, { value: "it", count: 3 }];

  it("lists the spaces in the administrator's order with their counts and leaves out a space with no hit", () => {
    expect(spaceEntries(options, facet, "", 15)).toEqual([
      { value: "eng", name: "Engineering", count: 12, active: false },
      { value: "it", name: "IT", count: 3, active: false }]);
  });

  it("lists every space once one is chosen: the other counts are unknown, the chosen one has the hits of the search", () => {
    expect(spaceEntries(options, [{ value: "eng", count: 12 }], "eng", 12)).toEqual([
      { value: "eng", name: "Engineering", count: 12, active: true },
      { value: "hr", name: "People", count: null, active: false },
      { value: "it", name: "IT", count: null, active: false }]);
  });

  it("lists the spaces without counts when the response carried no label facet", () => {
    expect(spaceEntries(options, null, "", 15).map(e => [e.value, e.count])).toEqual([["eng", null], ["hr", null], ["it", null]]);
  });

  it("keeps a chosen space that is not among the options, so it can be left", () => {
    expect(spaceEntries(options, null, "gone", 0)[0]).toEqual({ value: "gone", name: "gone", count: 0, active: true });
  });

  it("is empty with no label_options and no choice", () => {
    expect(spaceEntries(undefined, facet, "", 15)).toEqual([]);
    expect(spaceEntries([], null, "", NaN)).toEqual([]);
  });
});

describe("the Updated filters", () => {
  it("are clauses of last_modified (the date of the page), widest last", () => {
    expect(UPDATED_RANGES.map(r => r.id)).toEqual(["week", "month", "year"]);
    for (const r of UPDATED_RANGES) expect(r.clause).toMatch(/^last_modified:\[now\/d-\d+d TO \*\]$/);
    expect(UPDATED_RANGES.map(r => r.days)).toEqual([7, 30, 365]);
  });

  it("are found in a list of ex_q clauses", () => {
    expect(activeUpdated(["label:eng", UPDATED_RANGES[1].clause])).toBe("month");
    expect(activeUpdated(["label:eng"])).toBe("");
    expect(activeUpdated(undefined)).toBe("");
  });

  it("have a sort of their own and a notion of the default sort", () => {
    expect(SORT_RECENT).toBe("last_modified.desc");
    expect(isRelevanceSort("")).toBe(true);
    expect(isRelevanceSort(undefined)).toBe(true);
    expect(isRelevanceSort("score.desc")).toBe(true);
    expect(isRelevanceSort("last_modified.desc")).toBe(false);
  });
});
