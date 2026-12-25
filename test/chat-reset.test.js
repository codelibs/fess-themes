// SPDX-License-Identifier: Apache-2.0
// The chat forgets the previous user when the user changes, in every theme.
//
// The SPA never reloads the page, so chat.js's module state outlives a logout: the next user of the
// tab found the previous user's conversation on /chat, and the next message went out with the
// previous user's session_id. chat.reset() throws that state away (the running stream, the session id,
// the mounted views), and app.js calls it first thing on fess:auth:login, fess:auth:logout and
// fess:auth:required — before the early returns those handlers have (a logout that leaves for the
// identity provider, a lost session when login is optional).
//
// Two layers, both with each theme's own chat.js:
//   - chat.reset() itself, against the chat modules with api.js as a double that hands the stream to
//     the test (the same technique as chat-hitcount.test.js);
//   - the wiring, by booting the theme's real app.js on /chat and sending the auth events.
// The theme list comes from helpers/themes.js, so a theme added later is held to the same contract.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { themes } from "./helpers/themes.js";
import { resetDom, setLocation } from "./helpers/dom.js";
import { bootApp, settle } from "./helpers/loadShell.js";

/** An sseStream double: records each request and hands its callbacks to the test. */
function streamDouble() {
  const streams = [];
  const sseStream = (path, body, onEvent, onError) => {
    const stream = { path, body, onEvent, onError, abort: vi.fn() };
    streams.push(stream);
    return stream;
  };
  return { streams, sseStream };
}

/** Type `text` into the chat input under `root` and press Enter. */
function say(root, text) {
  const field = root.querySelector("textarea");
  field.value = text;
  field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
}

/** The server finishes an answer: the done frame carries the session the conversation lives in. */
const finish = (stream, sessionId) => stream.onEvent({ type: "done", data: { session_id: sessionId } });

const emptied = (node) => node.childElementCount === 0 && node.textContent === "";

beforeEach(() => {
  resetDom();
  sessionStorage.clear();
  localStorage.clear();
  window.scrollTo = () => {};
  Element.prototype.scrollIntoView = () => {};
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  setLocation("/");
});

describe.each(themes)("%s: chat.reset()", (theme) => {
  // codesearch has no inline sidebar: its results page has the "ask" panel in #ask-body.
  const ask = theme === "codesearch";
  const askContext = () => ({ fields: [], extra_queries: [] });

  /** Load the theme's chat.js with api.js doubled; `features` is read on every getConfig(). */
  async function load(features = { rag_chat_enabled: true }) {
    vi.resetModules();
    const apiPath = `../themes/${theme}/assets/api.js`;
    const { streams, sseStream } = streamDouble();
    vi.doMock(apiPath, async (importOriginal) => {
      const actual = await importOriginal();
      return { ...actual, getConfig: () => ({ features }), sseStream };
    });
    const chat = await import(`../themes/${theme}/assets/chat.js`);
    vi.doUnmock(apiPath);
    document.body.innerHTML = '<section id="chat-view" hidden></section><aside id="chat-column" class="d-none"></aside>' +
      '<div id="ask-body"><p class="ask-empty">placeholder</p></div>';
    return { chat, streams, view: document.getElementById("chat-view") };
  }

  it("is exported", async () => {
    const { chat } = await load();
    expect(typeof chat.reset).toBe("function");
  });

  it("is harmless before anything is mounted", async () => {
    const { chat, streams, view } = await load();
    expect(() => chat.reset()).not.toThrow();
    expect(streams).toEqual([]);
    expect(emptied(view)).toBe(true);
    document.body.innerHTML = "";
    expect(() => chat.reset()).not.toThrow();
  });

  describe("the standalone chat", () => {
    it("keeps the conversation and the session when it is shown again without a reset", async () => {
      // The contract reset() has to override: attachStandalone() re-shows what it built.
      const { chat, streams, view } = await load();
      chat.attachStandalone();
      say(view, "alice's question");
      finish(streams[0], "sess-alice");
      chat.attachStandalone();
      expect(view.textContent).toContain("alice's question");
      say(view, "next question");
      expect(streams[1].body.session_id).toBe("sess-alice");
    });

    it("drops the conversation and the session, and builds a fresh view the next time", async () => {
      const { chat, streams, view } = await load();
      chat.attachStandalone();
      say(view, "alice's question");
      finish(streams[0], "sess-alice");
      expect(view.textContent).toContain("alice's question");

      chat.reset();
      expect(emptied(view)).toBe(true);

      chat.attachStandalone();
      expect(view.hasAttribute("hidden")).toBe(false);
      expect(view.querySelector("textarea")).not.toBeNull();
      expect(view.textContent).not.toContain("alice's question");
      say(view, "bob's question");
      expect(streams[1].body.message).toBe("bob's question");
      expect("session_id" in streams[1].body).toBe(false);
    });

    it("aborts the stream that is still running", async () => {
      const { chat, streams, view } = await load();
      chat.attachStandalone();
      say(view, "alice's question");
      expect(streams[0].abort).not.toHaveBeenCalled();
      chat.reset();
      expect(streams[0].abort).toHaveBeenCalledTimes(1);
    });

    it("builds the chat for a user who has it after one who did not", async () => {
      // The "chat is off" notice is part of what attachStandalone() builds once.
      const features = { rag_chat_enabled: false };
      const { chat, view } = await load(features);
      chat.attachStandalone();
      expect(view.querySelector("textarea")).toBeNull();
      expect(view.textContent).not.toBe("");

      features.rag_chat_enabled = true;
      chat.attachStandalone();
      expect(view.querySelector("textarea")).toBeNull();

      chat.reset();
      chat.attachStandalone();
      expect(view.querySelector("textarea")).not.toBeNull();
    });
  });

  if (ask) {
    describe("the ask panel", () => {
      const panel = () => document.getElementById("ask-body");

      it("goes back to the placeholder, with a session of its own the next time", async () => {
        const { chat, streams } = await load();
        chat.attachAskPanel(askContext);
        say(panel(), "alice's question");
        const aliceSession = streams[0].body.session_id;
        expect(aliceSession).toBeTruthy();
        expect(panel().textContent).toContain("alice's question");
        // Without a reset the panel is built once: a second attach changes nothing.
        chat.attachAskPanel(askContext);
        expect(panel().textContent).toContain("alice's question");

        chat.reset();
        expect(streams[0].abort).toHaveBeenCalledTimes(1);
        expect(panel().querySelector("form")).toBeNull();
        expect(panel().querySelectorAll(".ask-empty")).toHaveLength(1);
        expect(panel().textContent).not.toContain("alice's question");

        chat.attachAskPanel(askContext);
        expect(panel().querySelector("form")).not.toBeNull();
        say(panel(), "bob's question");
        expect(streams[1].body.session_id).toBeTruthy();
        expect(streams[1].body.session_id).not.toBe(aliceSession);
      });
    });
  } else {
    describe("the inline panel", () => {
      const column = () => document.getElementById("chat-column");

      it("drops the conversation and the session, and builds a fresh panel the next time", async () => {
        const { chat, streams } = await load();
        chat.attachInline();
        say(column(), "alice's question");
        finish(streams[0], "sess-alice");
        chat.attachInline();
        expect(column().textContent).toContain("alice's question");

        chat.reset();
        expect(emptied(column())).toBe(true);

        chat.attachInline();
        expect(column().querySelector("textarea")).not.toBeNull();
        expect(column().textContent).not.toContain("alice's question");
        say(column(), "bob's question");
        expect("session_id" in streams[1].body).toBe(false);
      });
    });
  }
});

/** api.get: /auth/me reports `user`; every other endpoint answers {}. */
const answerMe = (user) => async (path) => (path === "/auth/me" ? { authenticated: true, user } : {});

describe.each(themes)("%s: the chat when the user changes", (theme) => {
  let app;
  let streams;
  const view = () => document.getElementById("chat-view");

  /** Boot the theme on /chat as alice, who asks a question, gets the answer, and asks another. */
  async function bootAsAlice(config = {}) {
    const double = streamDouble();
    streams = double.streams;
    setLocation("/chat");
    app = await bootApp(theme, { features: { rag_chat_enabled: true }, notifications: {}, ...config },
      { get: answerMe({ name: "alice" }), api: { sseStream: double.sseStream } });
    expect(view().querySelector("textarea")).not.toBeNull();
    say(view(), "alice's question");
    finish(streams[0], "sess-alice");
    say(view(), "alice's next question");
    // The precondition of every case: the conversation is on screen and the session is carried.
    expect(streams[1].body.session_id).toBe("sess-alice");
    expect(view().textContent).toContain("alice's question");
    return app;
  }

  /** What the next user finds: a fresh chat that sends no session of the previous user. */
  async function expectFreshChat() {
    expect(view().querySelector("textarea")).not.toBeNull();
    expect(view().textContent).not.toContain("alice");
    say(view(), "bob's question");
    expect(streams.at(-1).body.message).toBe("bob's question");
    expect("session_id" in streams.at(-1).body).toBe(false);
  }

  afterEach(() => {
    if (app) app.detach();
    app = undefined;
  });

  const fire = (type, detail) => document.dispatchEvent(new CustomEvent(type, { detail }));

  // A changed password ends the session with endSession(): no logout or login event follows. /chat
  // can be the page on screen then, opened before the change was answered, so it is built again.
  const endSession = async () => {
    const auth = await import(`../themes/${theme}/assets/auth.js`);
    await auth.endSession();
  };

  it("drops the conversation when endSession() ends the session, and /chat shows a fresh chat", async () => {
    await bootAsAlice();
    await endSession();
    expect(streams[1].abort).toHaveBeenCalledTimes(1);
    await expectFreshChat();
  });

  it("leaves /chat empty when endSession() ends the session of a site that requires login", async () => {
    await bootAsAlice({ login_required: true });
    await endSession();
    expect(emptied(view())).toBe(true);
    expect(streams[1].abort).toHaveBeenCalledTimes(1);
  });

  it("does not build the chat on endSession() while another page is on screen", async () => {
    await bootAsAlice();
    const router = await import(`../themes/${theme}/assets/router.js`);
    router.navigate("help");
    await endSession();
    expect(view().hidden).toBe(true);
    expect(emptied(view())).toBe(true);
  });

  it.each([
    ["a login", () => fire("fess:auth:login")],
    ["a logout", () => fire("fess:auth:logout", { redirecting: false })],
    ["a logout of the page itself", () => fire("fess:auth:logout")],
  ])("drops the previous user's conversation on %s, and the page shows a fresh chat", async (_name, change) => {
    await bootAsAlice();
    change();
    // At once, not after the config has been fetched again.
    expect(emptied(view())).toBe(true);
    expect(streams[1].abort).toHaveBeenCalledTimes(1);

    await settle();
    await expectFreshChat();
  });

  it("drops the conversation on a logout that leaves for the identity provider, which the handler returns early from", async () => {
    await bootAsAlice();
    fire("fess:auth:logout", { redirecting: true });
    await settle();
    expect(emptied(view())).toBe(true);
    expect(streams[1].abort).toHaveBeenCalledTimes(1);
    // Nothing runs the route again: the page is on its way out.
    expect(app.apiInit).toHaveBeenCalledTimes(1);
  });

  it("drops the conversation on a lost session when login is optional, which the handler returns early from", async () => {
    await bootAsAlice();
    fire("fess:auth:required");
    await settle();
    expect(emptied(view())).toBe(true);
    expect(streams[1].abort).toHaveBeenCalledTimes(1);
  });

  it("drops the conversation on a lost session when login is required", async () => {
    await bootAsAlice({ login_required: true });
    fire("fess:auth:required");
    await settle();
    expect(emptied(view())).toBe(true);
    expect(streams[1].abort).toHaveBeenCalledTimes(1);
  });

  it("drops the conversation when the user logs out from the user menu", async () => {
    await bootAsAlice();
    document.getElementById("logout-btn").click();
    await settle();
    // The page stays on /chat, so the route has already built the chat again for the guest.
    expect(streams[1].abort).toHaveBeenCalledTimes(1);
    await expectFreshChat();
  });
});

// docsearch is the only theme whose /chat route reads ?q= and asks it on its own (the header's
// "ask AI" button and the command palette open chat?q=...). A chat that is built again for the
// next user must not send that question under the new identity — whoever opened the page asked it.
describe.each(themes)("%s: the question in the address bar of /chat when the user changes", (theme) => {
  const question = "alice's question from the address bar";
  const opens = theme === "docsearch" ? 1 : 0;
  let app;
  let streams;

  async function boot(url) {
    const double = streamDouble();
    streams = double.streams;
    setLocation(url);
    app = await bootApp(theme, { features: { rag_chat_enabled: true }, notifications: {} },
      { get: answerMe({ name: "alice" }), api: { sseStream: double.sseStream } });
  }
  const fire = (type, detail) => document.dispatchEvent(new CustomEvent(type, { detail }));

  afterEach(() => {
    if (app) app.detach();
    app = undefined;
  });

  it("asks it once, when the page is opened", async () => {
    await boot("/chat?q=" + encodeURIComponent(question));
    expect(streams).toHaveLength(opens);
    if (opens) expect(streams[0].body.message).toBe(question);
  });

  it.each([
    ["a login", () => fire("fess:auth:login")],
    ["a logout", () => fire("fess:auth:logout", { redirecting: false })],
    ["a logout of the page itself", () => fire("fess:auth:logout")],
  ])("does not ask it again for the user of the page after %s", async (_name, change) => {
    await boot("/chat?q=" + encodeURIComponent(question));
    change();
    await settle();
    // The chat is built again for the new user, and nothing is sent for them.
    expect(document.getElementById("chat-view").querySelector("textarea")).not.toBeNull();
    expect(streams).toHaveLength(opens);
    if (opens) expect(streams[0].abort).toHaveBeenCalledTimes(1);
  });

  if (theme === "docsearch") {
    it("leaves the question in the input for the user to send", async () => {
      await boot("/chat?q=" + encodeURIComponent(question));
      fire("fess:auth:logout", { redirecting: false });
      await settle();
      expect(document.getElementById("chat-view").querySelector("textarea").value).toBe(question);
    });

    it("asks a question in the address bar again when /chat is opened after the user changed", async () => {
      await boot("/");
      fire("fess:auth:logout", { redirecting: false });
      await settle();
      expect(streams).toHaveLength(0);

      history.pushState({}, "", "/chat?q=" + encodeURIComponent("bob's question"));
      window.dispatchEvent(new PopStateEvent("popstate"));
      await settle();
      expect(streams).toHaveLength(1);
      expect(streams[0].body.message).toBe("bob's question");
    });
  }
});
