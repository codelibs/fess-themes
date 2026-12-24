// SPDX-License-Identifier: Apache-2.0
// What every theme's chat looks like after an answer did not arrive as planned: the view was left
// while the answer streamed, the request was refused before the stream, or the server reported an
// error event. Also the accessible name of the copy button.
//
// Each theme's real chat.js and auth.js run; api.js is a double that hands each stream to the test.
// i18n.js is never init()'d, so t(key) is the key itself.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { themes } from "./helpers/themes.js";
import { resetDom, mountBody } from "./helpers/dom.js";

/** The chat views of a theme: codesearch has the results page's Ask panel instead of a sidebar. */
function viewsOf(theme) {
  const standalone = {
    name: "standalone chat",
    attach: (chat) => chat.attachStandalone(),
    root: "chat-view",
    send: "#standalone-send-btn",
    progress: ".chat-progress-wrap",
  };
  if (theme === "codesearch") {
    return [standalone, {
      name: "Ask panel",
      attach: (chat) => chat.attachAskPanel(() => ({ fields: [], extra_queries: [] })),
      root: "ask-body",
      send: ".ask-send",
      progress: ".ask-progress-message",
    }];
  }
  return [standalone, {
    name: "sidebar chat",
    attach: (chat) => chat.attachInline(),
    root: "chat-column",
    send: 'button[type="submit"]',
    progress: "#chat-inline-progress-message",
  }];
}

let abort;
let streams;
let showLogin;

beforeEach(() => {
  resetDom();
  abort = vi.fn();
  streams = [];
  showLogin = vi.fn();
  vi.stubGlobal("bootstrap", { Modal: { getOrCreateInstance: vi.fn(() => ({ show: showLogin })) } });
  Element.prototype.scrollIntoView = () => {};
});
afterEach(() => {
  vi.unstubAllGlobals();
});

/** Mount one chat view of `theme` and return what a test looks at. */
async function mount(theme, view) {
  vi.resetModules();
  const apiPath = `../themes/${theme}/assets/api.js`;
  vi.doMock(apiPath, async (importOriginal) => {
    const actual = await importOriginal();
    const sseStream = (path, body, onEvent, onError) => {
      streams.push({ body, onEvent, onError });
      return { abort };
    };
    return { ...actual, getConfig: () => ({ features: { rag_chat_enabled: true } }), sseStream };
  });
  const chat = await import(`../themes/${theme}/assets/chat.js`);
  vi.doUnmock(apiPath);
  mountBody('<section id="chat-view" hidden></section><aside id="chat-column" class="d-none"></aside>' +
    '<div id="ask-body"></div><div id="login-modal"></div>');
  view.attach(chat);
  const root = () => document.getElementById(view.root);
  const all = (selector) => [...root().querySelectorAll(selector)];
  const input = () => root().querySelector("textarea");
  return {
    input,
    send: () => root().querySelector(view.send),
    status: () => root().querySelector(".chat-status-lozenge").textContent,
    progress: () => root().querySelector(view.progress),
    errorText: () => root().querySelector(".chat-error-banner span.flex-grow-1").textContent,
    questions: () => all(".chat-msg.user").map((e) => e.textContent),
    answers: () => all(".chat-msg.assistant").map((e) => e.textContent.trim()),
    note: () => root().querySelector(".chat-status-line:not(.d-none)")?.textContent ?? "",
    copyButton: () => root().querySelector(".chat-copy-btn"),
    ask(q) {
      input().value = q;
      input().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    },
    emit: (type, data) => streams.at(-1).onEvent({ type, data }),
    fail: (error) => streams.at(-1).onError(error),
  };
}

const leave = () => document.dispatchEvent(new CustomEvent("fess:route:change", { detail: { path: "/help" } }));

describe.each(themes)("%s: the chat after an answer that did not arrive as planned", (theme) => {
  describe.each(viewsOf(theme))("$name left while the answer streams", (view) => {
    it("is usable again: input, send button, status and progress", async () => {
      const page = await mount(theme, view);
      page.ask("a question");
      page.emit("phase", { phase: "search", status: "start", keywords: "k" });
      expect(page.input().disabled).toBe(true);
      expect(page.status()).toBe("labels.chat_status_thinking");

      leave();

      expect(abort).toHaveBeenCalledTimes(1);
      expect(page.input().disabled).toBe(false);
      expect(page.send().disabled).toBe(false);
      expect(page.status()).toBe("labels.chat_status_ready");
      expect(page.progress().classList.contains("d-none")).toBe(true);
      // Nothing of the answer had arrived: its "thinking" bubble goes, the question stays.
      expect(page.answers()).toEqual([]);
      expect(page.questions()).toEqual(["a question"]);

      page.ask("another question");
      expect(streams).toHaveLength(2);
    });

    it("keeps the part of the answer that had arrived and says it is incomplete", async () => {
      const page = await mount(theme, view);
      page.ask("a question");
      page.emit("chunk", { content: "The first half" });

      leave();

      expect(page.answers()).toEqual(["The first half"]);
      expect(page.note()).toBe("labels.chat_warning_generic");
      expect(page.input().disabled).toBe(false);
    });

    it("leaves a finished answer alone", async () => {
      const page = await mount(theme, view);
      page.ask("a question");
      page.emit("chunk", { content: "All of it" });
      page.emit("done", { session_id: "s1" });

      leave();

      expect(abort).not.toHaveBeenCalled();
      expect(page.answers()).toEqual(["All of it"]);
      expect(page.note()).toBe("");
    });
  });

  describe.each(viewsOf(theme))("$name: a question refused before the stream", (view) => {
    it.each([
      ["the per-user rate limit", { httpStatus: 429, code: "rate_limited" }, "error.rate_limit", 0],
      ["the concurrent request limit",
        { httpStatus: 429, code: "rate_limited", details: { reason: "concurrent_limit" } }, "error.rate_limit", 0],
      ["a login that is missing",
        { httpStatus: 401, code: "auth_required", details: { reason: "chat_not_permitted" } }, "labels.chat_auth_required", 1],
      ["a lost permission",
        { httpStatus: 403, code: "forbidden", details: { reason: "chat_not_permitted" } }, "error.feature_disabled", 0],
      ["any other failure", { httpStatus: 500, code: "internal_error" }, "error.server", 0],
      ["a network failure", { name: "NetworkError" }, "error.network", 0],
    ])("says what happened for %s", async (_name, error, message, logins) => {
      const page = await mount(theme, view);
      page.ask("a question");

      page.fail(error);

      expect(page.errorText()).toBe(message);
      expect(showLogin).toHaveBeenCalledTimes(logins);
      expect(page.input().disabled).toBe(false);
    });
  });

  // auth_error is about the server's credentials for the AI model, never the visitor's.
  it.each(viewsOf(theme))("$name: an auth_error event asks for no login", async (view) => {
    const page = await mount(theme, view);
    page.ask("a question");

    page.emit("error", { error_code: "auth_error" });

    expect(showLogin).not.toHaveBeenCalled();
    expect(page.errorText()).toBe("error.auth_error");
    expect(page.input().disabled).toBe(false);
  });

  it.each(viewsOf(theme))("$name: the copy button is named after what it does", async (view) => {
    const page = await mount(theme, view);
    page.ask("a question");

    expect(page.copyButton().getAttribute("aria-label")).toBe("labels.chat_copy");
  });
});
