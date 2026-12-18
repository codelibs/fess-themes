// SPDX-License-Identifier: Apache-2.0
// What typing leaves pending in a suggest box (search.js, every theme): the fetch scheduled
// 150 ms after the last keystroke, and a /suggest-words request already on the wire. Neither
// may open a list once the box is done with it:
//  - Escape while a request is on the wire: its answer reopened the list that was just closed.
//  - leaving the box right after typing: the scheduled fetch still ran, and its answer opened
//    the list over a box nobody was typing in (the list closed 120-150 ms after blur, the
//    fetch ran at 150 ms).
//  - a slower answer for older text replaced the list of the newer text.
//  - the entry selected in the list of the older text was still taken by Enter after more typing.
// The modified keys (Shift+Tab, Shift/Ctrl/Meta+arrows) are checked on the same lists.
// Checked in the header box (attach()) and in attachSuggest (the home box and the
// advanced-search "all words" box). codesearch aborts its request instead and is the control.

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

const key = (target, name, modifiers = {}) => {
  const ev = new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...modifiers });
  target.dispatchEvent(ev);
  return ev;
};
const type = (input, value) => {
  input.value = value;
  input.dispatchEvent(new Event("input"));
};
const options = (dd) => Array.from(dd.querySelectorAll('[role="option"]')).map((li) => li.textContent);

afterEach(() => {
  vi.useRealTimers();
  resetDom();
});

/**
 * Hold every /suggest-words answer until the case releases it; every other path keeps the
 * canned answers attach() needs. Returns the requests in the order they went out.
 */
function holdSuggest(get) {
  const base = get.getMockImplementation();
  const held = [];
  get.mockImplementation((path, params, ...rest) => {
    if (path !== "/suggest-words") return base(path, params, ...rest);
    return new Promise((resolve) => {
      held.push({ q: params.q, answer: () => resolve({ suggest_words: [{ text: params.q + "-a" }, { text: params.q + "-b" }] }) });
    });
  });
  return held;
}

describe.each(themes)("%s: a pending suggest fetch does not open a stale list", (theme) => {
  async function flow() {
    vi.useFakeTimers();
    const f = await loadSearchFlow(theme, FULL_CFG);
    installDispatch(f.get);
    return { ...f, held: holdSuggest(f.get) };
  }

  const boxes = {
    "the header box": async (mod) => {
      mountIndexBody(theme);
      mod.attach();
      const { input, dropdown } = boxOf(theme);
      return { input: document.getElementById(input), dd: document.getElementById(dropdown) };
    },
    "a box wired with attachSuggest": async (mod) => {
      mountBody(`<form><input id="sg" type="search"><ul id="sgd" class="${hiddenClass(theme)}"></ul></form>`);
      mod.attachSuggest(document.getElementById("sg"), document.getElementById("sgd"));
      return { input: document.getElementById("sg"), dd: document.getElementById("sgd") };
    },
  };

  it("submitting the header form right after typing: no fetch runs and no list opens", async () => {
    const { mod, held } = await flow();
    const { input, dd } = await boxes["the header box"](mod);
    type(input, "su");
    input.form.dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.advanceTimersByTimeAsync(400);
    held.forEach((h) => h.answer());
    await vi.advanceTimersByTimeAsync(300);
    expect(held).toHaveLength(0);
    expect(input.getAttribute("aria-expanded")).not.toBe("true");
    expect(dd.classList.contains(hiddenClass(theme))).toBe(true);
  });

  describe.each(Object.keys(boxes))("in %s", (box) => {
    it("Escape while a request is on the wire: its answer does not reopen the list", async () => {
      const { mod, held } = await flow();
      const { input, dd } = await boxes[box](mod);
      type(input, "su");
      await vi.advanceTimersByTimeAsync(200);
      held[0].answer();
      await vi.advanceTimersByTimeAsync(0);
      expect(input.getAttribute("aria-expanded")).toBe("true");

      type(input, "sug");
      await vi.advanceTimersByTimeAsync(200);
      expect(held.map((h) => h.q)).toEqual(["su", "sug"]);
      key(input, "Escape");
      expect(input.getAttribute("aria-expanded")).toBe("false");

      held[1].answer();
      await vi.advanceTimersByTimeAsync(300);
      expect(input.getAttribute("aria-expanded")).toBe("false");
      expect(dd.classList.contains(hiddenClass(theme))).toBe(true);
    });

    it("leaving the box right after typing: no fetch runs and no list opens", async () => {
      const { mod, held } = await flow();
      const { input, dd } = await boxes[box](mod);
      input.focus();
      type(input, "su");
      input.dispatchEvent(new Event("blur"));
      await vi.advanceTimersByTimeAsync(400);
      held.forEach((h) => h.answer());
      await vi.advanceTimersByTimeAsync(300);
      expect(held).toHaveLength(0);
      expect(input.getAttribute("aria-expanded")).not.toBe("true");
      expect(dd.classList.contains(hiddenClass(theme))).toBe(true);
    });

    it("leaving the box with a request on the wire: its answer does not open the list", async () => {
      const { mod, held } = await flow();
      const { input, dd } = await boxes[box](mod);
      type(input, "su");
      await vi.advanceTimersByTimeAsync(200);
      expect(held).toHaveLength(1);
      input.dispatchEvent(new Event("blur"));
      await vi.advanceTimersByTimeAsync(200);
      held[0].answer();
      await vi.advanceTimersByTimeAsync(300);
      expect(input.getAttribute("aria-expanded")).not.toBe("true");
      expect(dd.classList.contains(hiddenClass(theme))).toBe(true);
    });

    it("a slower answer for older text does not replace the list of the newer text", async () => {
      const { mod, held } = await flow();
      const { input, dd } = await boxes[box](mod);
      type(input, "su");
      await vi.advanceTimersByTimeAsync(200);
      type(input, "sug");
      await vi.advanceTimersByTimeAsync(200);
      expect(held.map((h) => h.q)).toEqual(["su", "sug"]);

      held[1].answer();
      await vi.advanceTimersByTimeAsync(0);
      expect(options(dd)).toEqual(["sug-a", "sug-b"]);
      held[0].answer();
      await vi.advanceTimersByTimeAsync(300);
      expect(input.getAttribute("aria-expanded")).toBe("true");
      expect(options(dd)).toEqual(["sug-a", "sug-b"]);
    });

    // A list for "su" on screen with its first entry selected by the arrow key.
    async function selected() {
      const { mod, held } = await flow();
      const { input, dd } = await boxes[box](mod);
      let submits = 0;
      input.form.addEventListener("submit", (e) => { e.preventDefault(); submits++; });
      type(input, "su");
      await vi.advanceTimersByTimeAsync(200);
      held[0].answer();
      await vi.advanceTimersByTimeAsync(0);
      key(input, "ArrowDown");
      expect(dd.querySelectorAll('[aria-selected="true"]')).toHaveLength(1);
      return { input, dd, submits: () => submits };
    }

    it("typing on drops the selection, so Enter before the new list searches the text in the box", async () => {
      const { input, dd, submits } = await selected();
      type(input, "sugar");
      expect(dd.querySelectorAll('[aria-selected="true"], .active')).toHaveLength(0);
      expect(input.hasAttribute("aria-activedescendant")).toBe(false);
      const ev = key(input, "Enter");
      expect(ev.defaultPrevented).toBe(false);
      expect(input.value).toBe("sugar");
      expect(submits()).toBe(0);
    });

    it("Shift+Tab with a selected entry is left to the browser", async () => {
      const { input, submits } = await selected();
      const ev = key(input, "Tab", { shiftKey: true });
      expect(ev.defaultPrevented).toBe(false);
      expect(input.value).toBe("su");
      expect(submits()).toBe(0);
    });

    it.each(["shiftKey", "ctrlKey", "metaKey"])("arrows with %s are left to the browser", async (modifier) => {
      const { input, dd } = await selected();
      const ev = key(input, "ArrowDown", { [modifier]: true });
      expect(ev.defaultPrevented).toBe(false);
      expect(dd.querySelectorAll('[role="option"]')[0].getAttribute("aria-selected")).toBe("true");
    });
  });
});
