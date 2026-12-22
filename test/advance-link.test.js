// SPDX-License-Identifier: Apache-2.0
// The "Advanced" link carries the current search state to search/advance, also when the search has
// no keyword (a label, sort or language only). codesearch has no such link in its index.html.

import { describe, it, expect, afterEach } from "vitest";
import { bootApp } from "./helpers/loadShell.js";
import { resetDom, setLocation } from "./helpers/dom.js";

const THEMES = [
  "docsearch", "docuforge", "filesearch", "helpdesk", "mosaic",
  "nomadkit", "rawblock", "scholarly", "semanticlens", "storefront", "voicebox", "wikisearch",
];

describe.each(THEMES)("advanced search link [%s]", (theme) => {
  let app;

  afterEach(() => {
    app.detach();
    resetDom();
    setLocation("/");
  });

  async function boot(url) {
    window.scrollTo = () => {};
    setLocation(url);
    app = await bootApp(theme, { features: {} });
  }

  const hrefs = () => [...document.querySelectorAll('a[href^="search/advance"]')].map((a) => a.getAttribute("href"));

  /** Type into both search boxes, as a visitor would into whichever is shown. */
  function type(value) {
    for (const id of ["query", "contentQuery"]) {
      const input = document.getElementById(id);
      if (!input) continue;
      input.value = value;
      input.dispatchEvent(new Event("input"));
    }
  }

  it("carries the labels, sort, page size and languages of a search without a keyword", async () => {
    await boot("/search?fields.label=lblA&fields.label=lblB&sort=created.desc&num=20&lang=ja");
    type("");

    expect(hrefs().length).toBeGreaterThan(0);
    for (const href of hrefs()) {
      const [path, query] = href.split("?");
      expect(path).toBe("search/advance");
      const params = new URLSearchParams(query);
      expect(params.has("q")).toBe(false);
      expect(params.getAll("fields.label")).toEqual(["lblA", "lblB"]);
      expect(params.get("sort")).toBe("created.desc");
      expect(params.get("num")).toBe("20");
      expect(params.getAll("lang")).toEqual(["ja"]);
    }
  });

  it("adds the keyword once there is one", async () => {
    await boot("/search?fields.label=lblA");
    type("fess");

    for (const href of hrefs()) {
      expect(href).toBe("search/advance?q=fess&fields.label=lblA");
    }
  });

  it("is the bare search/advance when there is nothing to carry", async () => {
    await boot("/");
    type("");

    expect(hrefs().length).toBeGreaterThan(0);
    for (const href of hrefs()) {
      expect(href).toBe("search/advance");
    }
  });
});
