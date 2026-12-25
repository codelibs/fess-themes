// SPDX-License-Identifier: Apache-2.0
// codesearch: the Ask panel beside the results has its field as soon as the results are shown (app.js).
//
// The panel counts as open by default, but it was only built when the header's Ask button was pressed:
// it showed its placeholder and no field, the first press closed it, and only the second showed the field.
//
// jsdom has no layout engine, so the field is looked for in the DOM; the closed drawer of a narrow window
// is a stylesheet rule, read back here.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { modulePath } from "./helpers/themes.js";
import { resetDom, setLocation } from "./helpers/dom.js";
import { bootApp, settle } from "./helpers/loadShell.js";

const $ = (id) => document.getElementById(id);
const field = () => document.querySelector("#ask-panel #ask-panel-form textarea");
const fire = async (type, detail) => {
  document.dispatchEvent(new CustomEvent(type, { detail }));
  await settle();
};

let app;

beforeEach(() => {
  resetDom();
  sessionStorage.clear();
  localStorage.clear();
  window.scrollTo = () => {};
  Element.prototype.scrollIntoView = () => {};
  // A desktop window: the panel is a column, open unless it was closed with its button.
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, addListener() {} }));
});
afterEach(() => {
  if (app) app.detach();
  app = undefined;
  vi.unstubAllGlobals();
  vi.resetModules();
  setLocation("/");
});

async function boot(features, path = "/search?q=parse") {
  setLocation(path);
  app = await bootApp("codesearch", { features, notifications: {} });
}

describe("codesearch: the Ask panel has its field", () => {
  it("as soon as the results are shown, with no press of the Ask button", async () => {
    await boot({ rag_chat_enabled: true });

    expect($("app-shell").classList.contains("ask-collapsed")).toBe(false);
    expect($("ask-panel").hidden).toBe(false);
    expect(field()).not.toBeNull();
    expect(document.querySelector("#ask-panel-form button[type=submit]")).not.toBeNull();
  });

  it("closes on one press and comes back on the next with what was typed", async () => {
    await boot({ rag_chat_enabled: true });
    field().value = "what does parse do";

    $("ask-toggle").click();
    expect($("app-shell").classList.contains("ask-collapsed")).toBe(true);
    expect($("ask-toggle").getAttribute("aria-pressed")).toBe("false");

    $("ask-toggle").click();
    expect($("app-shell").classList.contains("ask-collapsed")).toBe(false);
    expect(field().value).toBe("what does parse do");
    expect(document.querySelectorAll("#ask-panel-form")).toHaveLength(1);
  });

  it("gives the focus back to the Ask button when its close button closes it", async () => {
    await boot({ rag_chat_enabled: true });
    field().focus();

    $("ask-close").click();

    expect(document.activeElement).toBe($("ask-toggle"));
  });

  it("is not built for a user without the chat, and is once a user with it signs in", async () => {
    const features = { rag_chat_enabled: false };
    await boot(features);
    expect(field()).toBeNull();

    features.rag_chat_enabled = true;
    await fire("fess:auth:login", { name: "alice" });
    expect(field()).not.toBeNull();
  });

  // chat.reset() empties the panel when the user changes; nothing of the previous user may stay, and the
  // panel must not be left without a field.
  for (const [type, detail] of [["fess:auth:login", { name: "bob" }], ["fess:auth:logout", undefined], ["fess:auth:ended", undefined], ["fess:auth:required", undefined]]) {
    it(`again, empty, after ${type}`, async () => {
      await boot({ rag_chat_enabled: true });
      const before = field();
      before.value = "alice's draft";

      await fire(type, detail);

      expect(field()).not.toBeNull();
      expect(field()).not.toBe(before);
      expect(field().value).toBe("");
      expect(document.querySelectorAll("#ask-panel-form")).toHaveLength(1);
    });
  }

  it("when the results are opened after a logout from the user menu", async () => {
    await boot({ rag_chat_enabled: true });
    await fire("fess:auth:logout", { fromUserMenu: true, redirecting: false });
    expect(field()).toBeNull();

    window.history.pushState(null, "", "/search?q=again");
    window.dispatchEvent(new PopStateEvent("popstate"));
    await settle();

    expect(field()).not.toBeNull();
  });
});

describe("codesearch: the Ask panel once the answer is over", () => {
  for (const [end, event] of [["is in", { type: "done", data: { session_id: "s1" } }], ["has failed", { type: "error", data: { error_code: "server_error" } }]]) {
    it(`takes the phase narration away when the answer ${end}`, async () => {
      let emit;
      setLocation("/search?q=parse");
      app = await bootApp("codesearch", { features: { rag_chat_enabled: true }, notifications: {} }, {
        api: { sseStream: (path, body, onEvent) => { emit = onEvent; return { abort() {} }; } },
      });
      const narration = () => document.querySelector("#ask-panel .ask-progress-message");
      field().value = "what does parse do";
      document.querySelector("#ask-panel-form button[type=submit]").click();
      emit({ type: "phase", data: { phase: "answer", status: "start" } });
      expect(narration().classList.contains("d-none")).toBe(false);
      expect(narration().textContent).toBe("labels.chat_phase_answer");

      emit(event);

      expect(narration().classList.contains("d-none")).toBe(true);
      expect(narration().textContent).toBe("");
    });
  }
});

describe("codesearch: the closed Ask drawer of a narrow window", () => {
  const css = readFileSync(modulePath("codesearch", "styles.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

  it("is hidden, so Tab does not reach the field it holds off screen, and shown when it opens", () => {
    expect(css).toMatch(/\.ask-collapsed \.ask-panel:not\(\.is-open\)\s*\{[^}]*visibility:\s*hidden/);
    expect(css).toMatch(/\.ask-panel\.is-open\s*\{[^}]*translateX\(0\)/);
    expect(css).toMatch(/transition:\s*transform \.2s ease, visibility \.2s/);
  });
});
