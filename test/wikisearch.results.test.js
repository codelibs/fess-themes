// SPDX-License-Identifier: Apache-2.0
// wikisearch: the result-page contract the shared suites check for the themes that keep the standard-theme
// runSearch() shape (cases in helpers/resultsContract.js), and the small contracts of the page card
// that the lists of the other suites would otherwise check:
//
//   - The status line's "(0.06 seconds)" reads `exec_time` (a decimal string on the v2 API)
//   - The document title carries the query literally (`$&`, `$$`)
//   - The pager is made of real links with aria-current and page names
//   - A favorited star is "Added to favorites" and not clickable, since the API cannot remove one
//   - Below 576px the info line is behind "More..", which opens it and moves the focus to it
//   - The title and the snippet read right to left by their own first letter (dir="auto"), the URL line does not
//   - The view count reads "1 view", not "1 views"

import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { loadSearch } from "./helpers/loadSearch.js";
import { resetDom, mountBody } from "./helpers/dom.js";
import { modulePath } from "./helpers/themes.js";
import {
  defineExecTimeTests, defineTitleTests, definePagerTests, defineFavoriteTests, loadEnglishFlow,
} from "./helpers/resultsContract.js";
import { SEARCH_FIXTURE, FULL_CFG, SAMPLE_DOCS, installDispatch, settle } from "./helpers/searchFlow.js";

const THEME = "wikisearch";

defineExecTimeTests(THEME);
defineTitleTests(THEME);
definePagerTests(THEME);
defineFavoriteTests(THEME);

beforeEach(() => resetDom());

describe("More.. on phones [wikisearch]", () => {
  it("opens the info line of the result and moves the focus to it", async () => {
    const { buildResultCard } = await loadSearch(THEME, { features: {} });
    const li = buildResultCard({ doc_id: "d1", title: "T", url: "https://ex.com/p", last_modified: "2026-01-02T03:04:05.000Z" }, "q1", 1);
    document.body.appendChild(li);
    expect(li.classList.contains("show-info")).toBe(false);
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    li.querySelector(".more a").dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(li.classList.contains("show-info")).toBe(true);
    expect(document.activeElement).toBe(li.querySelector(".info"));
  });

  it("has the style that shows the opened info line at phone width, and keeps the freshness line on screen", () => {
    const css = readFileSync(modulePath(THEME, "styles.css"), "utf8");
    expect(css).toMatch(/#result li\.show-info \.info \{ display: block; \}/);
    expect(css).toMatch(/#result li\.show-info \.more \{ display: none; \}/);
    const phone = css.slice(css.indexOf("@media (max-width: 575.98px) {\n  #result .info"));
    expect(phone.slice(0, phone.indexOf("\n}\n"))).not.toMatch(/\.wk-meta/);
  });
});

describe("result card direction [wikisearch]", () => {
  it("puts dir=auto on the title block and on the snippet block, not on the URL, the trail or the chips", async () => {
    const flow = await loadEnglishFlow(THEME, FULL_CFG);
    installDispatch(flow.get, { search: { ...(await import("./helpers/searchFlow.js")).makeSearchEnv([
      { ...SAMPLE_DOCS[0], label: ["lblA"], content_title: "<strong>المكتبة</strong> العامة", content_description: "هذه <strong>المكتبة</strong> فيها الكتب",
        url: "https://ex.com/a/b/1", url_link: "https://ex.com/a/b/1" }]) } });
    mountBody(SEARCH_FIXTURE);
    flow.mod._state.q = "foo";
    await flow.mod.runSearch();
    await settle();
    const card = document.getElementById("results").firstElementChild;
    expect(card.querySelector("h3.title").getAttribute("dir")).toBe("auto");
    expect(card.querySelector(".description").getAttribute("dir")).toBe("auto");
    expect(card.querySelector("cite").closest("[dir]")).toBeNull();
    expect(card.querySelector(".wk-trail").closest("[dir]")).toBeNull();
    expect(card.querySelector(".wk-chip").closest("[dir]")).toBeNull();
  });
});

describe("the view count of a result [wikisearch]", () => {
  async function viewCount(n) {
    const flow = await loadEnglishFlow(THEME, { features: { search_log_enabled: true } });
    const li = flow.mod.buildResultCard({ doc_id: "d1", title: "T", url: "https://ex.com/a", click_count: n }, "q1", 1);
    return li.querySelector(".info").textContent.replace(/\s+/g, " ");
  }

  it("reads '1 view' in English, not '1 views', and keeps the plural", async () => {
    expect(await viewCount(1)).toContain("1 view");
    expect(await viewCount(1)).not.toContain("1 views");
    expect(await viewCount(42)).toContain("42 views");
    expect(await viewCount(0)).not.toMatch(/view/);
  });
});
