// SPDX-License-Identifier: Apache-2.0
// codesearch: the words of the theme itself are translated, and its help describes this theme.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { modulePath } from "./helpers/themes.js";
import { QUALIFIER_MAP } from "../themes/codesearch/assets/query.js";

const THEME_DIR = dirname(dirname(modulePath("codesearch", "app.js")));
const LOCALES = ["en", "ja", "de", "es", "fr", "ko", "pt-BR", "zh-CN", "zh-TW", "hi", "id", "it", "nl", "pl", "ru", "tr"];
const json = (path) => JSON.parse(readFileSync(join(THEME_DIR, path), "utf8"));
const en = json("i18n/messages.en.json");

/** The messages only this theme has: they were copied into the other bundles in English. */
const OWN_KEYS = [
  "search.scope_all", "search.home_tagline", "ask.title", "ask.empty", "ask.toggle", "ask.close", "theme.toggle",
  "result.files", "result.open_in_repo", "search.sort.relevance", "search.density",
  "search.density_comfortable", "search.density_compact",
];

/** Where the translation is the English word. */
const SAME_WORD = new Set(["nl search.density_compact"]);

describe.each(LOCALES.filter((l) => l !== "en"))("codesearch: the %s bundle", (locale) => {
  it("translates the theme's own messages", () => {
    const messages = json(`i18n/messages.${locale}.json`);
    expect(OWN_KEYS.filter((key) => !messages[key] || (messages[key] === en[key] && !SAME_WORD.has(`${locale} ${key}`)))).toEqual([]);
  });
});

describe.each(LOCALES)("codesearch: the %s help", (locale) => {
  const section = (id) => json(`help/${locale}.json`).sections.find((s) => s.id === id);
  const messages = json(`i18n/messages.${locale}.json`);

  it("lists every qualifier query.js knows, with an example of it", () => {
    const html = section("qualifiers").html;
    for (const prefix of Object.keys(QUALIFIER_MAP)) {
      expect(html).toContain(`<code>${prefix}:</code>`);
      expect(html).toMatch(new RegExp(`<code>${prefix}:[^<]+</code>`));
    }
  });

  it("names the filters the sidebar has", () => {
    const html = section("facets").html;
    for (const key of ["facet.repository", "facet.language", "facet.organization", "facet.path"]) {
      expect(html).toContain(messages[key]);
    }
  });
});

describe("codesearch: the product name", () => {
  it("is the same in index.html and in the English bundle", () => {
    const html = readFileSync(join(THEME_DIR, "index.html"), "utf8");
    const title = html.match(/<title>([^<]+)<\/title>/)[1];
    expect(en["page.title"]).toBe(title);
    expect(en["page.heading"]).toBe(title);
  });
});
