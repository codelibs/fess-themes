// SPDX-License-Identifier: Apache-2.0
// helpdesk: the AI summary request refused because the CSRF token went stale under the open page
// (the session expired, or a login in another tab), like the chat in chat-stale-token.test.js.
//
// The real api.js, auth.js and summary.js run; only fetch is a stand-in for the server, which
// refuses a write whose token is not the session's current one.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { resetDom, mountBody } from "./helpers/dom.js";
import { jsonResponse, streamResponse, installFetch } from "./helpers/net.js";

const ASSETS = "../themes/helpdesk/assets/";
const ALICE = { user_id: "alice", name: "alice" };
const BOB = { user_id: "bob", name: "bob" };
const SEARCH = { q: "foo", hits: 1, firstPage: true, plain: true, fields: {}, extraQueries: [] };
const ANSWER = 'event: sources\ndata: {"sources":[{"rank":1,"doc_id":"d1","title":"Doc","url_link":"https://ex.com/1"}]}\n\n'
  + 'event: chunk\ndata: {"content":"A summary [1]."}\n\nevent: done\ndata: {"cached":false}\n\n';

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
  if (path.startsWith("/ui/config")) return ok({ csrf_token: server.token, features: { ai_summary_enabled: true } });
  if (path === "/auth/me") {
    if (answerMe) return answerMe();
    return ok(server.user ? { authenticated: true, user: server.user } : { authenticated: false });
  }
  if (options.headers["X-Fess-CSRF-Token"] !== server.token) return csrfRefusal();
  return streamResponse([ANSWER]);
}

let fetchMock;
let summary;

const sent = (path) => fetchMock.mock.calls.filter(([url]) => String(url) === "api/v2" + path);
const tokens = () => sent("/search/summary").map(([, options]) => options.headers["X-Fess-CSRF-Token"]);
const card = () => document.querySelector("#ai-summary .hd-ai-card");
const text = () => document.querySelector("#ai-summary .hd-ai-text")?.textContent ?? "";

/** The results page as `user` (null: a guest) opened it; then the session's token is replaced. */
async function openPage(user) {
  server = { user, token: "t1" };
  const api = await import(ASSETS + "api.js");
  const auth = await import(ASSETS + "auth.js");
  summary = await import(ASSETS + "summary.js");
  await api.init();
  await auth.probeMe();
  mountBody('<div id="ai-summary-status" role="status"></div><div id="ai-summary"></div>');
  server.token = "t2";
  fetchMock.mockClear();
}

const searched = async () => {
  summary.start(SEARCH);
  await flush();
};

beforeEach(() => {
  vi.resetModules();
  resetDom();
  answerMe = null;
  fetchMock = installFetch(handle);
});
afterEach(() => {
  summary.cancel();
  vi.unstubAllGlobals();
});

describe("helpdesk summary with a stale CSRF token", () => {
  it.each([
    ["the same user is still signed in", ALICE],
    ["a guest is still a guest", null],
  ])("asks again with a new token when %s", async (_name, user) => {
    await openPage(user);

    await searched();

    expect(tokens()).toEqual(["t1", "t2"]);
    expect(sent("/search/summary")[1][1].body).toBe(sent("/search/summary")[0][1].body);
    expect(text()).toBe("A summary 1.");
  });

  it.each([
    ["another user is signed in now", () => { server.user = BOB; }],
    ["the server cannot say who is signed in", () => { answerMe = () => refused(500, { code: "internal_error" }); }],
  ])("does not ask again when %s", async (_name, change) => {
    await openPage(ALICE);
    change();

    await searched();

    expect(sent("/search/summary")).toHaveLength(1);
    expect(card()).toBeNull();
  });

  it("asks again only once", async () => {
    await openPage(ALICE);
    fetchMock.mockImplementation(async (url, options) =>
      (String(url) === "api/v2/search/summary" ? csrfRefusal() : handle(url, options)));

    await searched();

    expect(sent("/search/summary")).toHaveLength(2);
    expect(card()).toBeNull();
  });

  it("leaves another refusal alone", async () => {
    await openPage(ALICE);
    fetchMock.mockImplementation(async (url, options) =>
      (String(url) === "api/v2/search/summary" ? refused(500, { code: "internal_error" }) : handle(url, options)));

    await searched();

    expect(sent("/search/summary")).toHaveLength(1);
    expect(sent("/auth/me")).toHaveLength(0);
  });

  it.each([
    ["the search is cancelled", () => summary.cancel()],
    ["the page is left", () => document.dispatchEvent(new CustomEvent("fess:route:change"))],
  ])("does not ask again when %s while the page asks who is signed in", async (_name, cancel) => {
    await openPage(ALICE);
    let release;
    const me = new Promise((resolve) => { release = resolve; });
    answerMe = () => me;
    await searched();

    cancel();
    release(ok({ authenticated: true, user: ALICE }));
    await flush();

    expect(sent("/search/summary")).toHaveLength(1);
    expect(card()).toBeNull();
  });
});
