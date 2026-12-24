// SPDX-License-Identifier: Apache-2.0
// features.rag_chat_enabled depends on the user (rag.chat.permissions) and the page is never
// reloaded: every theme's real app.js shows and hides its chat entry points again on a login or a
// logout.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { themes } from "./helpers/themes.js";
import { resetDom, setLocation } from "./helpers/dom.js";
import { bootApp, settle } from "./helpers/loadShell.js";

const $ = (id) => document.getElementById(id);
const hidden = (element) => element.hidden || element.classList.contains("d-none");
const fire = (type) => document.dispatchEvent(new CustomEvent(type));

let app;

beforeEach(() => {
  resetDom();
  sessionStorage.clear();
  localStorage.clear();
  window.scrollTo = () => {};
  Element.prototype.scrollIntoView = () => {};
  // A desktop window: codesearch's Ask button collapses the column instead of opening a drawer.
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, addListener() {} }));
});
afterEach(() => {
  if (app) app.detach();
  app = undefined;
  vi.unstubAllGlobals();
  vi.resetModules();
  setLocation("/");
});

/** Boot `theme` with a config whose chat flag the test can change as another user would. */
async function boot(theme, enabled) {
  const features = { rag_chat_enabled: enabled };
  app = await bootApp(theme, { features, notifications: {} });
  return async (event, nowEnabled) => {
    features.rag_chat_enabled = nowEnabled;
    fire(event);
    await settle();
  };
}

describe.each(themes)("%s: the chat link in the header", (theme) => {
  it("follows the user who logs in and out", async () => {
    const become = await boot(theme, false);
    expect(hidden($("chat-nav-item"))).toBe(true);

    await become("fess:auth:login", true);
    expect(hidden($("chat-nav-item"))).toBe(false);

    await become("fess:auth:logout", false);
    expect(hidden($("chat-nav-item"))).toBe(true);
  });
});

// codesearch also has an Ask panel beside its results, which needs the chat.
describe("codesearch: the Ask panel", () => {
  const state = () => [hidden($("ask-toggle")), hidden($("ask-panel")), $("app-shell").classList.contains("ask-collapsed")];

  it("follows the user who logs in and out", async () => {
    const become = await boot("codesearch", false);
    expect(state()).toEqual([true, true, true]);

    await become("fess:auth:login", true);
    expect(state()).toEqual([false, false, false]);

    await become("fess:auth:logout", false);
    expect(state()).toEqual([true, true, true]);
  });

  it("stays closed for the next user when it was closed with its button", async () => {
    const become = await boot("codesearch", true);
    $("ask-toggle").click();
    expect(state()).toEqual([false, false, true]);

    await become("fess:auth:login", true);

    expect(state()).toEqual([false, false, true]);
  });
});
