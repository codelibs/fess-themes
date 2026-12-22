// SPDX-License-Identifier: Apache-2.0
// Chat requests refused because the CSRF token went stale under the open page, in every theme: the
// server drops the session's token on every login, so a login in another tab leaves this page with
// a token that no longer works. Ported from the bootstrap theme in the fess repository.
//
// Each theme's real api.js, auth.js and chat.js run; only fetch is a stand-in for the server, which
// refuses a write whose token is not the session's current one.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { themes } from "./helpers/themes.js";
import { resetDom, mountBody } from "./helpers/dom.js";
import { jsonResponse, streamResponse, installFetch } from "./helpers/net.js";

const ALICE = { user_id: "alice", name: "alice" };
const BOB = { user_id: "bob", name: "bob" };

/** Let queued microtasks and timers settle so requests and their answers complete. */
const flush = () => new Promise((r) => setTimeout(r));

const ok = (body) => jsonResponse({ response: { status: 0, ...body } });
const refused = (status, error) => jsonResponse({ response: { status: 9, error } }, { status });
const csrfRefusal = () => refused(403, { code: "forbidden", message: "invalid csrf token" });

/** The server's session: who it belongs to (null for a guest) and its CSRF token. */
let server;
/** An answer to /auth/me that replaces the server's own, or null. */
let answerMe;

async function handle(url, options) {
  const path = String(url).replace(/^api\/v2/, "");
  if (path.startsWith("/ui/config")) return ok({ csrf_token: server.token, features: { rag_chat_enabled: true } });
  if (path === "/auth/me") {
    if (answerMe) return answerMe();
    return ok(server.user ? { authenticated: true, user: server.user } : { authenticated: false });
  }
  if (options.headers["X-Fess-CSRF-Token"] !== server.token) return csrfRefusal();
  if (path === "/chat/stream") {
    return streamResponse(['event: chunk\ndata: {"content":"an answer"}\n\nevent: done\ndata: {"session_id":"sess-1"}\n\n']);
  }
  return ok({ cleared: true });
}

let fetchMock;
let chat;
let auth;

const sent = (path) => fetchMock.mock.calls.filter(([url]) => String(url) === "api/v2" + path);
const tokens = (path) => sent(path).map(([, options]) => options.headers["X-Fess-CSRF-Token"]);

/** Type `q` into the chat input and press Enter. */
const askIn = async (input, q) => {
  input.value = q;
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  await flush();
};
const input = () => document.getElementById("standalone-chat-input");
const ask = (q) => askIn(input(), q);
const newChat = () => [...document.querySelectorAll("button")]
  .find((b) => b.textContent.includes("labels.chat_new_chat")).click();
const errorText = () => document.querySelector(".chat-error-banner span.flex-grow-1").textContent;
const userBubbles = () => document.querySelectorAll(".chat-msg-wrap.user").length;
const answers = () => [...document.querySelectorAll(".chat-msg.assistant")].map((e) => e.textContent.trim());

/** Sign `user` in (null: a guest) on a page of `theme`, with the chat mounted by `mount`. */
async function openPage(theme, user, body, mount) {
  server = { user, token: "t1" };
  const api = await import(`../themes/${theme}/assets/api.js`);
  auth = await import(`../themes/${theme}/assets/auth.js`);
  chat = await import(`../themes/${theme}/assets/chat.js`);
  await api.init();
  await auth.probeMe();
  mountBody(body);
  mount();
}

/** Hold back the answer to /auth/me; returns the function that gives it. */
function holdMe() {
  let release;
  const answer = new Promise((resolve) => { release = resolve; });
  answerMe = () => answer;
  return () => release(ok({ authenticated: true, user: ALICE }));
}

beforeEach(() => {
  vi.resetModules();
  resetDom();
  answerMe = null;
  fetchMock = installFetch(handle);
  Element.prototype.scrollIntoView = () => {};
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe.each(themes)("%s: chat with a stale CSRF token", (theme) => {
  /** The chat page as `user` opened it; then the session's token is replaced. */
  async function openChat(user) {
    await openPage(theme, user, '<div id="chat-view" hidden></div>', () => chat.attachStandalone());
    server.token = "t2";
    fetchMock.mockClear();
  }

  it.each([
    ["the same user is still signed in", ALICE],
    ["a guest is still a guest", null],
  ])("sends the question again with a new token when %s", async (_name, user) => {
    await openChat(user);

    await ask("a question");

    expect(tokens("/chat/stream")).toEqual(["t1", "t2"]);
    expect(sent("/chat/stream")[1][1].body).toBe(sent("/chat/stream")[0][1].body);
    expect(userBubbles()).toBe(1);
    expect(answers()).toEqual(["an answer"]);
    expect(errorText()).toBe("");
    expect(input().disabled).toBe(false);
  });

  it.each([
    ["another user is signed in now", ALICE, () => { server.user = BOB; }],
    ["the user is signed out", ALICE, () => { server.user = null; }],
    ["the server cannot say who is signed in", ALICE, () => { answerMe = () => refused(500, { code: "internal_error" }); }],
    ["the server cannot say who a guest is", null, () => { answerMe = () => refused(500, { code: "internal_error" }); }],
  ])("does not send it again when %s", async (_name, user, change) => {
    await openChat(user);
    change();

    await ask("a question");

    expect(sent("/chat/stream")).toHaveLength(1);
    expect(errorText()).toBe("error.server");
    expect(input().disabled).toBe(false);
  });

  it.each([
    ["another user is signed in now", () => { server.user = BOB; }, ["fess:auth:logout", "fess:auth:login"]],
    ["the user is signed out", () => { server.user = null; }, ["fess:auth:logout"]],
  ])("brings the page to the session it finds when %s", async (_name, change, expected) => {
    await openChat(ALICE);
    const events = [];
    const note = (ev) => events.push(ev.type);
    const types = ["fess:auth:logout", "fess:auth:login"];
    for (const type of types) document.addEventListener(type, note);
    change();

    await ask("a question");

    for (const type of types) document.removeEventListener(type, note);
    expect(events).toEqual(expected);
  });

  it("does not send it again while the session has to change its password", async () => {
    await openChat(ALICE);
    // The same user logged in again elsewhere and now has to change the password. The server
    // would refuse the request, and this page would end that session.
    answerMe = () => ok({ authenticated: true, user: ALICE, password_change_required: true });

    await ask("a question");

    expect(sent("/chat/stream")).toHaveLength(1);
    expect(errorText()).toBe("error.server");
  });

  it("shows no error on the previous user's page while it finds out who is signed in", async () => {
    await openChat(ALICE);
    let asked = 0;
    answerMe = () => (++asked === 1 ? ok({ authenticated: true, user: BOB }) : new Promise(() => {}));

    await ask("a question");

    expect(asked).toBe(2);
    expect(errorText()).toBe("");
  });

  it("sends it again only once", async () => {
    await openChat(ALICE);
    fetchMock.mockImplementation(async (url, options) =>
      (String(url) === "api/v2/chat/stream" ? csrfRefusal() : handle(url, options)));

    await ask("a question");

    expect(sent("/chat/stream")).toHaveLength(2);
    expect(errorText()).toBe("error.server");
    expect(input().disabled).toBe(false);
  });

  it.each([
    ["the chat permission gate", 403, { code: "forbidden", details: { reason: "chat_not_permitted" } }],
    ["a required password change", 403, { code: "password_change_required" }],
    ["a failure of the server", 500, { code: "internal_error" }],
  ])("leaves %s alone", async (_name, status, error) => {
    await openChat(ALICE);
    fetchMock.mockImplementation(async (url, options) =>
      (String(url) === "api/v2/chat/stream" ? refused(status, error) : handle(url, options)));

    await ask("a question");

    expect(sent("/chat/stream")).toHaveLength(1);
    expect(sent("/auth/me")).toHaveLength(0);
  });

  it.each([
    ["New chat is pressed", () => newChat()],
    ["the chat page is left", () => document.dispatchEvent(new CustomEvent("fess:route:change"))],
    ["the chat is dropped for another user", () => chat.reset()],
  ])("does not send it when %s while the page asks who is signed in", async (_name, cancel) => {
    await openChat(ALICE);
    const release = holdMe();
    await ask("a question");

    cancel();
    release();
    await flush();

    expect(sent("/chat/stream")).toHaveLength(1);
  });

  describe("the deletion of the chat session", () => {
    const SESSION = "/chat/sessions/sess-1";

    /** A conversation the server holds, and then New chat with the token replaced meanwhile. */
    async function clearConversation(change = () => {}) {
      await openChat(ALICE);
      server.token = "t1";
      await ask("a question");
      server.token = "t2";
      change();

      newChat();
      await flush();
    }

    it("is sent again with a new token", async () => {
      await clearConversation();

      expect(tokens(SESSION)).toEqual(["t1", "t2"]);
      expect(sent(SESSION)[1][1].method).toBe("DELETE");
    });

    it("is not sent again when another user is signed in now", async () => {
      await clearConversation(() => { server.user = BOB; });

      expect(sent(SESSION)).toHaveLength(1);
    });

    it("is not sent again when the server no longer holds the session", async () => {
      await clearConversation(() => fetchMock.mockImplementation(async (url, options) =>
        (String(url) === "api/v2" + SESSION ? refused(404, { code: "not_found" }) : handle(url, options))));

      expect(sent(SESSION)).toHaveLength(1);
      expect(sent("/auth/me")).toHaveLength(0);
    });

    it("gives up quietly when refused again", async () => {
      await clearConversation(() => fetchMock.mockImplementation(async (url, options) =>
        (String(url) === "api/v2" + SESSION ? csrfRefusal() : handle(url, options))));

      expect(sent(SESSION)).toHaveLength(2);
      expect(errorText()).toBe("");
    });

    it("does not hold up the new chat, whose first question starts a session of its own", async () => {
      await openChat(ALICE);
      server.token = "t1";
      await ask("a question");
      fetchMock.mockImplementation((url, options) =>
        (String(url) === "api/v2" + SESSION ? new Promise(() => {}) : handle(url, options)));

      newChat();
      expect(userBubbles()).toBe(0);
      await ask("another question");

      expect(JSON.parse(sent("/chat/stream").at(-1)[1].body)).toEqual({ message: "another question" });
    });
  });

  // codesearch asks from a panel of its results page as well, with a stream of its own.
  if (theme === "codesearch") {
    describe("the ask panel", () => {
      const field = () => document.querySelector("#ask-panel-form textarea");

      async function openPanel() {
        await openPage(theme, ALICE, '<div id="ask-body"></div>',
          () => chat.attachAskPanel(() => ({ fields: [], extra_queries: [] })));
        server.token = "t2";
        fetchMock.mockClear();
      }

      it("sends the question again with a new token", async () => {
        await openPanel();

        await askIn(field(), "a question");

        expect(tokens("/chat/stream")).toEqual(["t1", "t2"]);
        expect(answers()).toEqual(["an answer"]);
      });

      it("does not send it again when another user is signed in now", async () => {
        await openPanel();
        server.user = BOB;

        await askIn(field(), "a question");

        expect(sent("/chat/stream")).toHaveLength(1);
        expect(errorText()).toBe("error.server");
      });

      it("sends it again only once", async () => {
        await openPanel();
        fetchMock.mockImplementation(async (url, options) =>
          (String(url) === "api/v2/chat/stream" ? csrfRefusal() : handle(url, options)));

        await askIn(field(), "a question");

        expect(sent("/chat/stream")).toHaveLength(2);
        expect(errorText()).toBe("error.server");
      });

      it("does not send it when the chat is dropped while the page asks who is signed in", async () => {
        await openPanel();
        const release = holdMe();
        await askIn(field(), "a question");

        chat.reset();
        release();
        await flush();

        expect(sent("/chat/stream")).toHaveLength(1);
      });
    });
  }
});
