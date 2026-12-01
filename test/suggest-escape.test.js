// SPDX-License-Identifier: Apache-2.0
// Escape on an open suggest list (search.js, every theme): typing schedules a /suggest-words
// fetch 150 ms later, and Escape closed the list but left that fetch scheduled, so the list
// it had just closed opened again. Escape now drops the scheduled fetch, in the header box
// (attach()) and in attachSuggest (the home box and the advanced-search "all words" box).
//
// It drops it also when no list is shown yet (WebKit keeps the text on Escape, so nothing
// else would), and it is prevented while a list is shown: a type=search box clears its text
// on an Escape that is not prevented (Chromium, Firefox), as the bundled theme of Fess notes.
// With no list shown there is nothing for Escape to close and the browser's own Escape goes on.

import { describe, it, expect, afterEach, vi } from "vitest";
import { themes, mountIndexBody } from "./helpers/themes.js";
import { loadSearchFlow } from "./helpers/loadSearch.js";
import { mountBody, resetDom } from "./helpers/dom.js";
import { FULL_CFG, installDispatch } from "./helpers/searchFlow.js";

// codesearch's header box is #query-input with its own list; every other theme uses #query.
const BOX = { codesearch: { input: "query-input", dropdown: "header-suggest-dropdown" } };
const boxOf = (theme) => BOX[theme] || { input: "query", dropdown: "suggest-dropdown" };
// codesearch hides its lists with .visually-hidden, the other themes with .d-none.
const hiddenClass = (theme) => (theme === "codesearch" ? "visually-hidden" : "d-none");

const key = (target, name) =>
  target.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
const suggestCalls = (get) => get.mock.calls.filter((c) => c[0] === "/suggest-words").length;
const type = (input, value) => {
  input.value = value;
  input.dispatchEvent(new Event("input"));
};

afterEach(() => {
  vi.useRealTimers();
  resetDom();
});

describe.each(themes)("%s: Escape drops the scheduled suggest fetch", (theme) => {
  async function flow() {
    vi.useFakeTimers();
    const f = await loadSearchFlow(theme, FULL_CFG);
    installDispatch(f.get, { suggestWords: [{ text: "sug1" }, { text: "sug2" }] });
    return f;
  }

  async function expectStaysClosed(get, input, dd) {
    type(input, "su");
    await vi.advanceTimersByTimeAsync(300);
    expect(input.getAttribute("aria-expanded")).toBe("true");
    expect(suggestCalls(get)).toBe(1);

    // Type on and press Escape before the 150 ms debounce has run.
    type(input, "sug");
    key(input, "Escape");
    expect(input.getAttribute("aria-expanded")).toBe("false");

    await vi.advanceTimersByTimeAsync(300);
    expect(suggestCalls(get)).toBe(1);
    expect(input.getAttribute("aria-expanded")).toBe("false");
    expect(dd.classList.contains(hiddenClass(theme))).toBe(true);
  }

  it("in the header box", async () => {
    const { get, mod } = await flow();
    mountIndexBody(theme);
    mod.attach();
    const { input, dropdown } = boxOf(theme);
    const el = document.getElementById(input);
    await expectStaysClosed(get, el, document.getElementById(dropdown));
  });

  it("in a box wired with attachSuggest", async () => {
    const { get, mod } = await flow();
    mountBody(`<form><input id="sg" type="search"><ul id="sgd" class="${hiddenClass(theme)}"></ul></form>`);
    mod.attachSuggest(document.getElementById("sg"), document.getElementById("sgd"));
    await expectStaysClosed(get, document.getElementById("sg"), document.getElementById("sgd"));
  });
});

describe.each(themes)("%s: Escape keeps the typed text while it closes a list", (theme) => {
  async function flow() {
    vi.useFakeTimers();
    const f = await loadSearchFlow(theme, FULL_CFG);
    installDispatch(f.get, { suggestWords: [{ text: "sug1" }, { text: "sug2" }] });
    return f;
  }

  async function expectPreventedOnlyWithList(get, input, dd) {
    type(input, "su");
    await vi.advanceTimersByTimeAsync(300);
    expect(input.getAttribute("aria-expanded")).toBe("true");
    // dispatchEvent answers false when a listener called preventDefault().
    expect(key(input, "Escape")).toBe(false);
    expect(input.getAttribute("aria-expanded")).toBe("false");
    expect(dd.classList.contains(hiddenClass(theme))).toBe(true);
    // The list is gone now: a second Escape is the browser's.
    expect(key(input, "Escape")).toBe(true);
  }

  async function expectDroppedBeforeList(get, input) {
    type(input, "su");
    // No list yet: Escape is not prevented, but the scheduled fetch is dropped all the same.
    expect(key(input, "Escape")).toBe(true);
    await vi.advanceTimersByTimeAsync(300);
    expect(suggestCalls(get)).toBe(0);
    expect(input.getAttribute("aria-expanded")).not.toBe("true");
  }

  it("in the header box", async () => {
    const { get, mod } = await flow();
    mountIndexBody(theme);
    mod.attach();
    const { input, dropdown } = boxOf(theme);
    await expectPreventedOnlyWithList(get, document.getElementById(input), document.getElementById(dropdown));
  });

  it("in a box wired with attachSuggest", async () => {
    const { get, mod } = await flow();
    mountBody(`<form><input id="sg" type="search"><ul id="sgd" class="${hiddenClass(theme)}"></ul></form>`);
    mod.attachSuggest(document.getElementById("sg"), document.getElementById("sgd"));
    await expectPreventedOnlyWithList(get, document.getElementById("sg"), document.getElementById("sgd"));
  });

  it("drops the scheduled fetch before any list is shown, in the header box", async () => {
    const { get, mod } = await flow();
    mountIndexBody(theme);
    mod.attach();
    await expectDroppedBeforeList(get, document.getElementById(boxOf(theme).input));
  });

  it("drops the scheduled fetch before any list is shown, in a box wired with attachSuggest", async () => {
    const { get, mod } = await flow();
    mountBody(`<form><input id="sg" type="search"><ul id="sgd" class="${hiddenClass(theme)}"></ul></form>`);
    mod.attachSuggest(document.getElementById("sg"), document.getElementById("sgd"));
    await expectDroppedBeforeList(get, document.getElementById("sg"));
  });
});
