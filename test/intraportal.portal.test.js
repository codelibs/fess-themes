// SPDX-License-Identifier: Apache-2.0
// IntraPortal's pure helpers (assets/intraportal.js): the file the site's editor owns (assets/portal.json) is data,
// so everything it holds is checked before it reaches the page - a text becomes text, an address must be one to
// follow, an icon is one class name, a bad entry is dropped on its own and never takes the rest with it.

import { describe, it, expect } from "vitest";
import {
  LIMITS, localized, safeLink, isAppLink, isExternalLink, iconClass, noticeDate, normalizePortal,
  hitTags, hitPlace, favoriteUrl, parseFavorites, withFavorite, withoutFavorite, FAVORITES_MAX
} from "../themes/intraportal/assets/intraportal.js";

describe("localized(): a text of the file in the language of the page", () => {
  it("takes a plain string as it is, white space folded", () => {
    expect(localized("  Quick \n links ")).toBe("Quick links");
  });
  it("takes the exact locale, then its language, then en, then the first value", () => {
    const v = { en: "Hello", ja: "こんにちは", "pt-BR": "Olá", "zh-CN": "你好" };
    expect(localized(v, "ja")).toBe("こんにちは");
    expect(localized(v, "ja-JP")).toBe("こんにちは");
    expect(localized(v, "pt-BR")).toBe("Olá");
    expect(localized(v, "pt")).toBe("Hello");
    expect(localized(v, "de")).toBe("Hello");
    expect(localized({ fr: "Salut", ko: "안녕" }, "de")).toBe("Salut");
  });
  it("gives \"\" for anything that is not a text", () => {
    for (const v of [null, undefined, 1, true, [], ["a"], {}, { en: 1 }, { en: "  " }]) expect(localized(v, "en")).toBe("");
  });
  it("cuts a long text at the limit", () => {
    expect(localized("x".repeat(500), "en", 20)).toHaveLength(20);
    expect(localized("y".repeat(500))).toHaveLength(LIMITS.title);
  });
});

describe("safeLink(): an address a tile or a notice may carry", () => {
  it.each([
    ["search?q=policy", "search?q=policy"],
    ["./", "./"],
    ["help", "help"],
    ["/wiki/", "/wiki/"],
    ["https://intra.example/hr", "https://intra.example/hr"],
    ["http://intra.example/", "http://intra.example/"],
    ["mailto:it@example.com", "mailto:it@example.com"],
    ["tel:+81312345678", "tel:+81312345678"],
    ["  https://intra.example/x  ", "https://intra.example/x"],
  ])("lets %s through", (input, expected) => {
    expect(safeLink(input)).toBe(expected);
  });
  it.each([
    "javascript:alert(1)", "JaVaScRiPt:alert(1)", " javascript:alert(1)", "java\tscript:alert(1)", "data:text/html,<script>1</script>",
    "vbscript:msgbox(1)", "file:///etc/passwd", "ftp://example.com/x", "smb://server/share", "blob:https://x/1", "",
    "http://[bad", "https://x/\u0000", "https://x/\nfoo", "//evil.example/x",
    "\\\\evil.example/x", "/\\evil.example/x", "\\evil.example", "search?q=a\\b",
    "https:evil.example", "HTTPS:evil.example", "http:evil.example", "http:/evil.example", "https:/evil.example/x", "https:\\\\evil.example", "http:?q=x"
  ])("refuses %j", (input) => {
    expect(safeLink(input)).toBe("");
  });
  it("refuses what is not a string, and an address longer than the limit", () => {
    for (const v of [null, undefined, 5, {}, [], ["https://x/"]]) expect(safeLink(v)).toBe("");
    expect(safeLink("https://x/" + "a".repeat(LIMITS.url))).toBe("");
  });
});

describe("what safeLink() lets through leaves the site only as an external link", () => {
  // The page's own origin is the base the browser resolves a relative address against.
  const BASE = "http://portal.invalid/";
  const candidates = [
    "https://evil.example/x", "http://evil.example", "HTTPS://EVIL.example/", "https:///evil.example", "https://evil.example\\@x/",
    "https:evil.example", "http:/evil.example", "https:/evil.example", "//evil.example", "\\\\evil.example", "/\\evil.example", "http:evil.example",
    "search?q=x", "help", "/wiki/", "./", "mailto:a@b.example", "tel:+81312345678", "javascript:alert(1)", "data:text/html,x"
  ];
  it.each(candidates)("%s", (u) => {
    const link = safeLink(u);
    if (!link) return;
    const origin = new URL(link, BASE).origin;
    if (origin !== "http://portal.invalid" && origin !== "null") expect(isExternalLink(link), `${link} -> ${origin}`).toBe(true);
    if (origin === "http://portal.invalid") expect(isExternalLink(link)).toBe(false);
  });
});

describe("isAppLink() / isExternalLink()", () => {
  it("names the paths the router follows", () => {
    for (const u of ["search?q=x", "search", "search/advance", "help", "chat", "./", "./search?q=a#b"]) expect(isAppLink(u), u).toBe(true);
    for (const u of ["/wiki/", "https://x/", "mailto:a@b", "docs/", "searchx", "//x/search"]) expect(isAppLink(u), u).toBe(false);
  });
  it("sends an absolute web address to a tab of its own", () => {
    expect(isExternalLink("https://x/")).toBe(true);
    expect(isExternalLink("HTTP://x/")).toBe(true);
    expect(isExternalLink("search?q=x")).toBe(false);
    expect(isExternalLink("mailto:a@b")).toBe(false);
  });
});

describe("iconClass(): one Font Awesome class", () => {
  it("prefixes a name", () => {
    expect(iconClass("calendar-check")).toBe("fa-calendar-check");
    expect(iconClass("fa-book")).toBe("fa-book");
    expect(iconClass(" Book ")).toBe("fa-book");
  });
  it("falls back to the link icon for anything that could add a second class or break the attribute", () => {
    for (const v of ["", "a b", 'x" onclick="1', "a_b", "-x", "x".repeat(41), null, 3, {}, "a/b"]) expect(iconClass(v), String(v)).toBe("fa-link");
  });
});

describe("noticeDate()", () => {
  it("keeps a real calendar date", () => {
    expect(noticeDate("2026-12-22")).toBe("2026-12-22");
    expect(noticeDate("2028-02-29")).toBe("2028-02-29");
  });
  it("drops the rest", () => {
    for (const v of ["2026-02-30", "2026-13-01", "26-1-1", "2026/12/22", "tomorrow", "", null, 20261222]) expect(noticeDate(v), String(v)).toBe("");
  });
});

describe("normalizePortal()", () => {
  const FILE = {
    links: [
      { title: { en: "Work", ja: "業務" }, items: [
        { title: { en: "Policies", ja: "規程" }, url: "search?q=policy", icon: "book", description: "Rules" },
        { title: "Wiki", url: "https://wiki.example/", icon: "x y" },
        { title: "No address" },
        { title: "Bad address", url: "javascript:alert(1)" },
        { url: "help" },
        null, 7, "text"
      ] },
      { title: "Empty group", items: [{ title: "x", url: "data:text/html,1" }] },
      { title: "No items" },
      { items: [{ title: "Untitled group tile", url: "help" }] }
    ],
    notices: [
      { date: "2026-11-01", title: "Older" },
      { title: "No date" },
      { date: "2026-12-01", title: { en: "Newer", ja: "新しい" }, level: "important", url: "https://x/", body: "Body" },
      { date: "2026-12-01", title: "Same day, later in the file", level: "weird" },
      { date: "not a date", title: "Bad date" },
      { date: "2026-12-02" },
      "text"
    ]
  };

  it("keeps what is usable and drops each bad entry on its own", () => {
    const p = normalizePortal(FILE, "ja");
    expect(p.links.map(g => g.title)).toEqual(["業務", ""]);
    expect(p.links[0].items.map(i => i.title)).toEqual(["規程", "Wiki"]);
    expect(p.links[0].items[0]).toEqual({ title: "規程", url: "search?q=policy", icon: "fa-book", description: "Rules", app: true, external: false });
    expect(p.links[0].items[1]).toMatchObject({ icon: "fa-link", app: false, external: true });
  });
  it("lists the notices newest first, undated ones after the dated, ties in the file's order", () => {
    const p = normalizePortal(FILE, "en");
    expect(p.notices.map(n => n.title)).toEqual(["Newer", "Same day, later in the file", "Older", "No date", "Bad date"]);
    expect(p.notices[0]).toEqual({ date: "2026-12-01", title: "Newer", url: "https://x/", level: "important", body: "Body" });
    expect(p.notices[1].level).toBe("info");
    expect(p.notices[4].date).toBe("");
  });
  it("shows no more than the limits allow", () => {
    const many = Array.from({ length: 100 }, (_, i) => ({ title: "t" + i, url: "help" }));
    const p = normalizePortal({
      links: Array.from({ length: 30 }, () => ({ title: "g", items: many })),
      notices: Array.from({ length: 30 }, (_, i) => ({ title: "n" + i, date: "2026-01-" + String((i % 28) + 1).padStart(2, "0") }))
    });
    expect(p.links).toHaveLength(LIMITS.groups);
    expect(p.links[0].items).toHaveLength(LIMITS.items);
    expect(p.notices).toHaveLength(LIMITS.notices);
  });
  it("never throws and gives an empty portal for a file that is not an object of the expected shape", () => {
    for (const v of [null, undefined, 1, "x", [], [1, 2], true, { links: "x", notices: 5 }, { links: [null], notices: [null] }, { links: {}, notices: {} }]) {
      expect(() => normalizePortal(v), JSON.stringify(v)).not.toThrow();
      const p = normalizePortal(v);
      expect(p.links).toEqual([]);
      expect(p.notices).toEqual([]);
    }
  });
  it("does not let a hostile key reach the object it returns", () => {
    const p = normalizePortal(JSON.parse('{"__proto__": {"polluted": 1}, "links": [], "notices": []}'));
    expect(p.polluted).toBeUndefined();
    expect({}.polluted).toBeUndefined();
  });
});

describe("hitTags()", () => {
  const OPTIONS = [{ value: "hr", name: "人事・総務" }, { value: "it", name: "情報システム" }, { value: "legacy", label: "Legacy name" }];
  it("names the labels of a hit by label_options, in the order the server lists them", () => {
    expect(hitTags({ label: ["it", "hr"] }, OPTIONS)).toEqual(["情報システム", "人事・総務"]);
  });
  it("shows the value of a label that has no name, and takes a single string", () => {
    expect(hitTags({ label: ["unknown"] }, OPTIONS)).toEqual(["unknown"]);
    expect(hitTags({ label: "hr" }, OPTIONS)).toEqual(["人事・総務"]);
    expect(hitTags({ label: ["legacy"] }, OPTIONS)).toEqual(["Legacy name"]);
  });
  it("gives none for a hit the server sent no label for (the setting is off), and tolerates odd input", () => {
    expect(hitTags({}, OPTIONS)).toEqual([]);
    expect(hitTags({ label: [] }, OPTIONS)).toEqual([]);
    expect(hitTags({ label: [null, "", 3, "hr"] }, OPTIONS)).toEqual(["人事・総務"]);
    expect(hitTags(null)).toEqual([]);
    expect(hitTags({ label: ["a"] }, null)).toEqual(["a"]);
  });
  it("drops a repeated name and cuts the list", () => {
    expect(hitTags({ label: ["hr", "hr", "a", "b", "c", "d"] }, OPTIONS, 3)).toEqual(["人事・総務", "a", "b"]);
  });
});

describe("hitPlace()", () => {
  it("is the host and the folders, without the scheme and the file", () => {
    expect(hitPlace("http://corp.example/hr/leave/rules.html")).toBe("corp.example / hr / leave");
    expect(hitPlace("https://corp.example/")).toBe("corp.example");
    expect(hitPlace("https://corp.example/a%20b/c/")).toBe("corp.example / a b / c");
  });
  it("is empty for an address that does not parse", () => {
    for (const v of ["", "not a url", null, undefined, 3]) expect(hitPlace(v)).toBe("");
  });
});

describe("favoriteUrl(): the address a favorite keeps", () => {
  it.each([
    "https://intra.example/hr/leave.html", "http://intra.example/", "smb://fileserver/share/a.pdf", "file://fileserver/share/a.pdf", "file:///C:/docs/a.pdf",
    "ftp://ftp.example/pub/a.txt", "s3://bucket/key.pdf", "gcs://bucket/key.pdf", "storage:bucket/key", "smb1://old/share/x"
  ])("keeps %s (a result links to it)", (u) => { expect(favoriteUrl(u)).toBe(u); });
  it.each([
    "javascript:alert(1)", "data:text/html,x", "vbscript:x", "blob:https://x/1", "about:blank", "go/?rt=1&queryId=q&docId=d", "#", "/relative/path", "//evil.example/x", "",
    "https://x/\\y", "https://x/\u0000", null, undefined, 5, {}
  ])("refuses %j", (u) => { expect(favoriteUrl(u)).toBe(""); });
  it("is what the list keeps: a file server's document stays, the link of one search does not", () => {
    const list = withFavorite([], { id: "d1", title: "Rules", url: "smb://fileserver/share/rules.pdf" });
    expect(list).toEqual([{ id: "d1", title: "Rules", url: "smb://fileserver/share/rules.pdf" }]);
    expect(withFavorite(list, { id: "d2", title: "Dead", url: "go/?rt=1&docId=d2" })).toBe(list);
    expect(withFavorite(list, { id: "d3", title: "Dead", url: "#" })).toBe(list);
    expect(parseFavorites([{ id: "d1", title: "Rules", url: "go/?rt=1" }])).toEqual([]);
  });
});

describe("the favorites list", () => {
  const e = (n) => ({ id: "d" + n, title: "Doc " + n, url: "https://x/" + n });
  it("keeps only entries with an id, a title and a safe address", () => {
    const list = parseFavorites([e(1), { id: "x", title: "no url" }, { id: "y", title: "bad", url: "javascript:1" }, null, "s", { title: "no id", url: "https://x/" }, e(1)]);
    expect(list).toEqual([e(1)]);
    expect(parseFavorites({ not: "an array" })).toEqual([]);
    expect(parseFavorites(null)).toEqual([]);
  });
  it("puts a new entry first, replaces one with the same id and stops at the maximum", () => {
    let list = [];
    for (let i = 1; i <= FAVORITES_MAX + 3; i++) list = withFavorite(list, e(i));
    expect(list).toHaveLength(FAVORITES_MAX);
    expect(list[0].id).toBe("d" + (FAVORITES_MAX + 3));
    const again = withFavorite(list, { ...e(FAVORITES_MAX + 1), title: "Renamed" });
    expect(again[0]).toMatchObject({ id: "d" + (FAVORITES_MAX + 1), title: "Renamed" });
    expect(again).toHaveLength(FAVORITES_MAX);
  });
  it("ignores an entry that is not valid", () => {
    const list = [e(1)];
    expect(withFavorite(list, { id: "z", title: "t", url: "javascript:1" })).toBe(list);
  });
  it("removes by id", () => {
    expect(withoutFavorite([e(1), e(2)], "d1")).toEqual([e(2)]);
    expect(withoutFavorite([e(1)], "nope")).toEqual([e(1)]);
  });
});
