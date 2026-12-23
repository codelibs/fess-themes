// SPDX-License-Identifier: Apache-2.0
// UI language: api.init() forwards ?browser_lang= to /api/v2/ui/config, and i18n.js
// prefers the server's ui_locale over navigator.language. api.js and i18n.js are
// byte-identical in every theme (parity.test.js), so docuforge's copies are tested.

import { describe, it, expect, afterEach, vi } from "vitest";
import { setLocation } from "./helpers/dom.js";

const API = "../themes/docuforge/assets/api.js";
const I18N = "../themes/docuforge/assets/i18n.js";

/** A fetch double answering every request with `body` as JSON. */
function stubFetch(body) {
  const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => body }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function setLanguage(value) {
  Object.defineProperty(navigator, "language", { value, configurable: true });
}

afterEach(() => {
  vi.unstubAllGlobals();
  setLocation("/");
});

describe("api.init", () => {
  it("forwards ?browser_lang= from the page URL to /ui/config", async () => {
    vi.resetModules();
    const fetchMock = stubFetch({ response: { status: 0, csrf_token: "t" } });
    setLocation("/?browser_lang=ja");
    const api = await import(API);
    await api.init();
    expect(fetchMock.mock.calls[0][0]).toBe("api/v2/ui/config?browser_lang=ja");
  });

  it("requests /ui/config without parameters when the page URL has no browser_lang", async () => {
    vi.resetModules();
    const fetchMock = stubFetch({ response: { status: 0, csrf_token: "t" } });
    const api = await import(API);
    await api.init();
    expect(fetchMock.mock.calls[0][0]).toBe("api/v2/ui/config");
  });
});

describe("i18n.pickLocale", () => {
  it.each([
    ["ja", "de-DE", "ja"],
    ["pt-BR", "en-US", "pt-BR"],
    ["fr-CA", "en-US", "fr"],
    ["", "de-DE", "de"],
    [undefined, "de-DE", "de"],
    ["xx", "ko-KR", "ko"],
    ["zh-Hant", "en-US", "zh-TW"],
    ["zh-HK", "en-US", "zh-TW"],
    ["zh-Hant-HK", "en-US", "zh-TW"],
    ["zh-MO", "en-US", "zh-TW"],
    ["zh-Hans", "en-US", "zh-CN"],
    ["zh-SG", "en-US", "zh-CN"],
    ["zh", "en-US", "zh-CN"],
    ["zh_TW", "en-US", "zh-TW"],
    // The script picks the Chinese bundle before the region, as the server reads it.
    ["zh-Hans-HK", "en-US", "zh-CN"],
    ["zh-Hant-CN", "en-US", "zh-TW"],
    // The one Portuguese bundle (pt-BR) answers the bare language and the other regions.
    ["pt", "en-US", "pt-BR"],
    ["pt-PT", "en-US", "pt-BR"],
  ])("preferred %s with navigator.language %s → %s", async (preferred, lang, expected) => {
    setLanguage(lang);
    const i18n = await import(I18N);
    expect(i18n.pickLocale(preferred)).toBe(expected);
  });

  it("loads the bundle of the preferred locale from beside the module", async () => {
    vi.resetModules();
    const fetchMock = stubFetch({ "page.title": "Fess KO" });
    setLanguage("ja-JP");
    const i18n = await import(I18N);
    await i18n.init("ko");
    expect(i18n.getLocale()).toBe("ko");
    expect(fetchMock.mock.calls[0][0]).toMatch(/\/themes\/docuforge\/i18n\/messages\.ko\.json$/);
  });
});

describe("i18n.t plural choice", () => {
  async function load(locale, bundle) {
    vi.resetModules();
    stubFetch(bundle);
    setLanguage(locale);
    const m = await import(I18N);
    await m.init(locale);
    return m;
  }

  it("picks the form of the UI locale's plural category and shows the number for #", async () => {
    const m = await load("en", { views: "{n, plural, one {# view} other {# views}}" });
    expect(m.t("views", { n: 1 })).toBe("1 view");
    expect(m.t("views", { n: 2 })).toBe("2 views");
    expect(m.t("views", { n: 0 })).toBe("0 views");
  });

  it("uses the categories of the locale (Russian has few and many)", async () => {
    const m = await load("ru", { views: "{n, plural, one {# вид} few {# вида} many {# видов} other {# вида}}" });
    expect([1, 2, 5, 21].map((n) => m.t("views", { n }))).toEqual(["1 вид", "2 вида", "5 видов", "21 вид"]);
  });

  it("takes the other form for a value that is not a number and shows it as given", async () => {
    const m = await load("en", { views: "{n, plural, one {# view} other {# views}}" });
    expect(m.t("views", { n: "1,234" })).toBe("1,234 views");
  });

  it("leaves a plain message with a placeholder as it was", async () => {
    const m = await load("en", { views: "{n} views", status: "Results {0} - {1}" });
    expect(m.t("views", { n: 1 })).toBe("1 views");
    expect(m.t("status", [1, 10])).toBe("Results 1 - 10");
  });
});

describe("i18n.languageLabel", () => {
  it("names languages in a browser language that has no theme bundle", async () => {
    vi.resetModules();
    stubFetch({ "labels.lang_ja": "Japanese" });
    setLanguage("sr-Latn");
    const m = await import(I18N);
    await m.init();
    expect(m.getLocale()).toBe("en");
    expect(m.languageLabel("ja")).toBe("japanski");
  });

  it("uses the bundle names when the browser language has a bundle", async () => {
    vi.resetModules();
    stubFetch({ "labels.lang_ja": "Japonés" });
    setLanguage("es-MX");
    const m = await import(I18N);
    await m.init();
    expect(m.languageLabel("ja")).toBe("Japonés");
  });
});
