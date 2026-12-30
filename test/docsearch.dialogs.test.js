// SPDX-License-Identifier: Apache-2.0
// docsearch: the dialogs, forms and texts around the search.
//
// - The help lists the keys that open the search palette.
// - A result card has the same space on both sides on a narrow screen.
// - A server's error text is shown only when it is in the language of the screen.

import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { modulePath } from "./helpers/themes.js";
import { resetDom } from "./helpers/dom.js";
import { loadSearchFlow } from "./helpers/loadSearch.js";
import { SEARCH_FIXTURE, FULL_CFG, installDispatch, settle } from "./helpers/searchFlow.js";

const THEME = "docsearch";

describe("docsearch: the help on keyboard shortcuts", () => {
  const dir = join(modulePath(THEME, "app.js"), "..", "..", "help");

  it.each(["de", "en", "es", "fr", "hi", "id", "it", "ja", "ko", "nl", "pl", "pt-BR", "ru", "tr", "zh-CN", "zh-TW"])(
    "lists the keys of the palette (%s)", (locale) => {
      const help = JSON.parse(readFileSync(join(dir, `${locale}.json`), "utf8"));
      const items = new DOMParser()
        .parseFromString(help.sections.find((s) => s.id === "shortcuts").html, "text/html")
        .querySelectorAll("li");
      const keys = [...items].map((li) => [...li.querySelectorAll("code")].map((c) => c.textContent));
      expect(keys).toEqual([["Ctrl+K", "\u2318K"], ["/"], ["Esc"], ["Enter"]]);
    });
});

describe("docsearch: the result list", () => {
  it("has the same space on both sides of a card below the sidebar breakpoint", () => {
    const style = document.createElement("style");
    style.textContent = readFileSync(modulePath(THEME, "styles.css"), "utf8");
    document.head.appendChild(style);
    const rules = [...style.sheet.cssRules];
    const at = (selector) => rules.findIndex((r) => r.selectorText === selector);
    const own = at("#result > #results");
    // after .list-unstyled, which removes the column's left padding only
    expect(own).toBeGreaterThan(at(".list-unstyled"));
    expect(rules[own].style.getPropertyValue("padding-left")).toBe("0.75rem");
    // and before the sidebar layout, which removes both
    const wide = rules.findIndex((r) => r.media && r.media.mediaText.includes("min-width: 768px")
      && [...r.cssRules].some((c) => c.selectorText === "#result > #results"));
    expect(wide).toBeGreaterThan(own);
    style.remove();
  });
});

describe("docsearch: the server's text for a refused search", () => {
  const refusal = { name: "ApiError", code: "invalid_request", httpStatus: 400, message: "server text" };

  async function refused() {
    const { mod, get } = await loadSearchFlow(THEME, FULL_CFG);
    installDispatch(get);
    get.mockImplementation(async (path) => {
      if (path === "/search") throw refusal;
      return {};
    });
    resetDom();
    document.body.innerHTML = SEARCH_FIXTURE + '<div id="search-error" class="d-none"></div>';
    window.scrollTo = () => {};
    mod._state.q = "foo";
    await mod.runSearch();
    await settle();
    return document.getElementById("search-error").textContent;
  }

  it("is shown when the browser and the screen have the same language", async () => {
    expect(await refused()).toBe("server text");
  });

  it("is replaced by the theme's own when the screen is in another language", async () => {
    // the server writes it in the browser's language; the screen stays in English here
    const language = vi.spyOn(navigator, "language", "get").mockReturnValue("ja-JP");
    expect(await refused()).toBe("error.invalid_request");
    language.mockRestore();
  });
});
