// SPDX-License-Identifier: Apache-2.0
// wikisearch: the package itself - the manifest, the paths of index.html, the leftovers of the theme it was copied
// from, the thumbnail, and that every message the code asks for exists in every bundle (a missing key shows as the
// raw key on the page, never as English).

import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { themes } from "./helpers/themes.js";

const DIR = join(import.meta.dirname, "..", "themes", "wikisearch");
const read = (...p) => readFileSync(join(DIR, ...p), "utf8");
const LOCALES = ["de", "en", "es", "fr", "hi", "id", "it", "ja", "ko", "nl", "pl", "pt-BR", "ru", "tr", "zh-CN", "zh-TW"];

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}

describe("theme.yml", () => {
  const yml = read("theme.yml");

  it("names the theme, targets the 15.11 line and keeps the version as a quoted scalar at column 0", () => {
    expect(yml).toMatch(/^apiVersion: fess\.codelibs\.org\/v1$/m);
    expect(yml).toMatch(/^kind: StaticTheme$/m);
    expect(yml).toMatch(/^name: wikisearch$/m);
    expect(yml).toMatch(/^displayName: "WikiSearch"$/m);
    expect(yml).toMatch(/^version: "15\.11\.\d+"$/m);
    expect(yml).toMatch(/^minFessVersion: "15\.11"$/m);
    expect(yml).toMatch(/^thumbnail: thumbnail\.png$/m);
    for (const k of ["author", "description", "license", "homepage"]) expect(yml, k).toMatch(new RegExp(`^${k}: "`, "m"));
  });

  it("declares every locale it ships a bundle for", () => {
    const declared = [...yml.split("supportedLocales:")[1].split("entry:")[0].matchAll(/^\s+-\s+(\S+)/gm)].map((m) => m[1]);
    expect([...declared].sort()).toEqual([...LOCALES].sort());
    for (const l of declared) expect(existsSync(join(DIR, "i18n", `messages.${l}.json`)), l).toBe(true);
  });
});

describe("thumbnail.png", () => {
  it("is a PNG of 512KB / 512x512 or less", () => {
    const buf = readFileSync(join(DIR, "thumbnail.png"));
    expect(buf.subarray(1, 4).toString("latin1")).toBe("PNG");
    expect(buf.length).toBeLessThanOrEqual(512 * 1024);
    expect(buf.readUInt32BE(16)).toBeLessThanOrEqual(512);
    expect(buf.readUInt32BE(20)).toBeLessThanOrEqual(512);
  });
});

describe("index.html", () => {
  const html = read("index.html");

  it("loads only files that exist in the theme, by paths relative to <base href>", () => {
    const refs = [...html.matchAll(/(?:src|href)="(themes\/wikisearch\/[^"]+)"/g)].map((m) => m[1]);
    expect(refs.length).toBeGreaterThan(5);
    for (const r of refs) expect(existsSync(join(DIR, "..", "..", r)), r).toBe(true);
    expect(html).not.toMatch(/(?:src|href)="\/(?!\/)/);
  });

  it("holds the places search.js fills: the shelves of the home view and the navigation", () => {
    for (const id of ["home-spaces-section", "home-spaces", "home-recent-section", "home-recent", "home-recent-more", "facet-body", "facet-body-mobile", "options-bar", "results-status"]) {
      expect(html, id).toContain(`id="${id}"`);
    }
    expect(html).toMatch(/<aside[^>]*id="facet-body"[^>]*aria-label=/);
  });

  it("has no leftover of the theme it was copied from", () => {
    for (const f of walk(DIR)) {
      // README.md and DESIGN.md say where the theme comes from; they ship nothing
      if (!/\.(js|css|html|yml|json)$/.test(f)) continue;
      expect(readFileSync(f, "utf8"), f.slice(DIR.length)).not.toMatch(/docuforge/i);
    }
  });

  it("has no inline script and loads the classic theme-init.js before the stylesheets", () => {
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
    const script = html.indexOf('<script src="themes/wikisearch/assets/theme-init.js"></script>');
    expect(script).toBeGreaterThan(-1);
    expect(script).toBeLessThan(html.indexOf('<link rel="stylesheet" href="themes/wikisearch/assets/styles.css">'));
  });
});

describe("messages", () => {
  const en = JSON.parse(read("i18n", "messages.en.json"));
  const used = new Set();
  for (const file of ["search.js", "app.js", "wikisearch.js"]) {
    for (const m of read("assets", file).matchAll(/\bt\(\s*"(wiki\.[a-z_]+)"\s*[,)]/g)) used.add(m[1]);
  }
  // keys named in data, in the code that builds them from a value
  for (const k of ["wiki.kind_pdf", "wiki.kind_word", "wiki.kind_excel", "wiki.kind_powerpoint", "wiki.kind_text", "wiki.kind_file",
    "wiki.updated_week", "wiki.updated_month", "wiki.updated_year"]) used.add(k);
  for (const m of read("index.html").matchAll(/data-i18n(?:-[a-z-]+)?="(wiki\.[a-z_]+)"/g)) used.add(m[1]);

  it("has every wiki.* key the code and the page ask for", () => {
    expect(used.size).toBeGreaterThan(20);
    for (const k of used) expect(en[k], k).toBeTypeOf("string");
  });

  it("has the English text of every wiki.* message in index.html as the words shown before the bundle is loaded", () => {
    const html = read("index.html");
    let n = 0;
    for (const m of html.matchAll(/data-i18n="(wiki\.[a-z_]+)"[^>]*>([^<]*)</g)) { expect(m[2], m[1]).toBe(en[m[1]]); n++; }
    for (const m of html.matchAll(/aria-label="([^"]*)"[^>]*data-i18n-aria-label="(wiki\.[a-z_]+)"/g)) { expect(m[1], m[2]).toBe(en[m[2]]); n++; }
    expect(n).toBeGreaterThan(6);
  });

  it("says the same range in every language: the filters are 7, 30 and 365 days, so no language may read them as a calendar week, month or year", () => {
    for (const l of ["de", "es", "fr", "pt-BR", "it", "nl", "pl", "tr", "hi", "ru", "id"]) {
      const b = JSON.parse(read("i18n", `messages.${l}.json`));
      expect([b["wiki.updated_week"], b["wiki.updated_month"], b["wiki.updated_year"]].map((x) => (x.match(/\d+/) || [])[0]), l).toEqual(["7", "30", "365"]);
    }
  });

  it("keeps the placeholders of every message in every language", () => {
    const holes = (s) => [...s.matchAll(/\{[0-9a-z]+\}/g)].map((m) => m[0]).sort();
    for (const l of LOCALES) {
      const b = JSON.parse(read("i18n", `messages.${l}.json`));
      for (const k of Object.keys(en).filter((x) => x.startsWith("wiki."))) {
        expect(b[k], `${l} ${k}`).toBeTypeOf("string");
        expect(holes(b[k]), `${l} ${k}`).toEqual(holes(en[k]));
      }
    }
  });

  it("has the help section about spaces and freshness in every language, second after the basics", () => {
    for (const l of LOCALES) {
      const ids = JSON.parse(read("help", `${l}.json`)).sections.map((s) => s.id);
      expect(ids.slice(0, 2), l).toEqual(["basic", "wiki"]);
    }
  });
});

describe("the shared core stays the shared core", () => {
  it("is one of the themes parity.test.js compares", () => {
    expect(themes).toContain("wikisearch");
  });
});
