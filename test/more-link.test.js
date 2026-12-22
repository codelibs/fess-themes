// SPDX-License-Identifier: Apache-2.0
// Below 576px the info line of a result (date, size, cached copy, link to the rest of its collapse
// group, favorite) is hidden and a "More.." link stands in for it: clicking the link has to open it,
// as in the bundled theme of Fess. docsearch has its own toggle button (docsearch.results.test.js).
import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { loadSearch } from "./helpers/loadSearch.js";
import { resetDom } from "./helpers/dom.js";
import { modulePath } from "./helpers/themes.js";

// scholarly is not listed: a record shows its actions, size and views at every width, so there is no "More.." link to open.
const THEMES = ["docuforge", "mosaic", "nomadkit", "rawblock", "semanticlens", "voicebox", "wikisearch"];

beforeEach(() => resetDom());

describe.each(THEMES)("More.. on phones [%s]", (theme) => {
  it("opens the info line of the result and moves the focus to it", async () => {
    const { buildResultCard } = await loadSearch(theme, { features: {} });
    const li = buildResultCard({ doc_id: "d1", title: "T", url: "https://ex.com/p", last_modified: "2026-01-02T03:04:05.000Z" }, "q1", 1);
    document.body.appendChild(li);
    expect(li.classList.contains("show-info")).toBe(false);
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    li.querySelector(".more a").dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(li.classList.contains("show-info")).toBe(true);
    expect(document.activeElement).toBe(li.querySelector(".info"));
  });

  it("has the style that shows the opened info line at phone width", () => {
    const css = readFileSync(modulePath(theme, "styles.css"), "utf8");
    expect(css).toMatch(/#result li\.show-info \.info \{ display: block; \}/);
    expect(css).toMatch(/#result li\.show-info \.more \{ display: none; \}/);
  });
});

describe("More.. on phones [docsearch]", () => {
  it("shows the info line of the expanded result at phone width", () => {
    const css = readFileSync(modulePath("docsearch", "styles.css"), "utf8");
    expect(css).toMatch(/#result li\.is-expanded \.info \{ display: block; \}/);
  });
});
