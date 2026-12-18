// SPDX-License-Identifier: Apache-2.0
// helpdesk: the AI summary card (assets/summary.js), driven through the theme's real search.js
// against the theme's real index.html.
//
//   1. The pure helpers: citation segments, paragraphs, source and request-body building, the
//      state machine.
//   2. The card in the page: nothing is requested while features.ai_summary_enabled is off; the
//      results are on the page before the request is made; the card shows on `done`, and is
//      removed (with the result-card badges) on no_answer, error, a transport failure, an end
//      of stream without `done`, and a first chunk that does not come in time; a rate limit
//      leaves a notice instead when features.ai_summary_rate_limit_notice is on; a new search
//      aborts the stream and ignores its late events; model text never becomes markup.
//
// api.sseStream is a double that records the request and hands the test the onEvent / onError
// callbacks, so the contract's events are fired by hand: no server is involved.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { modulePath, mountIndexBody } from "./helpers/themes.js";
import { resetDom, setLocation } from "./helpers/dom.js";
import { SAMPLE_DOCS, makeSearchEnv, installDispatch } from "./helpers/searchFlow.js";

const THEME = "helpdesk";
const ASSETS = dirname(modulePath(THEME, "app.js"));
const ENGLISH = JSON.parse(readFileSync(join(dirname(ASSETS), "i18n", "messages.en.json"), "utf8"));
const $ = (id) => document.getElementById(id);

const summaryMod = await import(`../themes/${THEME}/assets/summary.js`);
const { segments, paragraphs, normalizeSources, requestBody, reduce, initialModel, displayUrl } = summaryMod;

const SOURCES = [
  { rank: 1, doc_id: "d1", title: "Doc One", url: "https://ex.com/1", url_link: "https://ex.com/1", go_url: "go/?rt=1&docId=d1", snippet: "s1" },
  { rank: 2, doc_id: "d2", title: "Doc Two", url: "https://ex.com/2", url_link: "https://ex.com/2", go_url: "go/?rt=1&docId=d2", snippet: "s2" },
];

describe("helpdesk summary: pure helpers", () => {
  it("segments turns known [n] markers into citations and leaves the rest as text", () => {
    expect(segments("Do A[1], then B[2][1].", [1, 2])).toEqual([
      { type: "text", value: "Do A" }, { type: "cite", rank: 1 },
      { type: "text", value: ", then B" }, { type: "cite", rank: 2 }, { type: "cite", rank: 1 },
      { type: "text", value: "." },
    ]);
  });

  it("accepts a grouped marker only when every rank is known", () => {
    expect(segments("x[1, 2]", [1, 2]).filter((s) => s.type === "cite").map((s) => s.rank)).toEqual([1, 2]);
    expect(segments("x[1, 9]", [1, 2])).toEqual([{ type: "text", value: "x[1, 9]" }]);
  });

  it("keeps an unknown rank, a non-number and a still-open marker as literal text", () => {
    expect(segments("a[7] b[x] c[1", [1])).toEqual([{ type: "text", value: "a[7] b[x] c[1" }]);
    // The closing bracket arrives with the next chunk: the same text then resolves.
    expect(segments("c[1]", [1]).map((s) => s.type)).toEqual(["text", "cite"]);
  });

  it("paragraphs splits on blank lines, trims, and keeps single newlines inside", () => {
    expect(paragraphs("  one\ntwo \n\n\n three ")).toEqual(["one\ntwo", "three"]);
    expect(paragraphs("")).toEqual([]);
    expect(paragraphs(null)).toEqual([]);
  });

  it("normalizeSources keeps valid ranks once, in order, and only strings", () => {
    const out = normalizeSources([
      { rank: 2, doc_id: "b", title: "B", url: "u2", go_url: "g2" },
      { rank: 1, doc_id: "a", title: "", url: "u1", url_link: "l1" },
      { rank: 1, doc_id: "dup" },
      { rank: 0, doc_id: "zero" },
      { rank: "x" },
      null,
      { rank: 3, doc_id: 42, title: { a: 1 } },
    ]);
    expect(out.map((s) => s.rank)).toEqual([1, 2, 3]);
    expect(out[0]).toMatchObject({ docId: "a", title: "l1", url: "l1" });
    expect(out[2]).toMatchObject({ docId: "", title: "" });
    expect(normalizeSources("nope")).toEqual([]);
  });

  it("displayUrl drops the scheme", () => {
    expect(displayUrl("https://ex.com/a/b")).toBe("ex.com/a/b");
    expect(displayUrl("smb://srv/share")).toBe("srv/share");
    expect(displayUrl(undefined)).toBe("");
  });

  describe("requestBody", () => {
    const ctx = (extra = {}) => ({ q: "foo", hits: 2, firstPage: true, plain: true, fields: {}, extraQueries: [], ...extra });

    it("builds the contract body", () => {
      expect(requestBody(ctx())).toEqual({ q: "foo", fields: { label: [] }, extra_queries: [] });
      expect(requestBody(ctx({ fields: { label: ["a", "b", "a"] }, extraQueries: ["label:c", ""] })))
        .toEqual({ q: "foo", fields: { label: ["a", "b"] }, extra_queries: ["label:c"] });
    });

    it("asks for nothing the visible list is not made of", () => {
      expect(requestBody(ctx({ q: "  " }))).toBeNull();
      expect(requestBody(ctx({ hits: 0 }))).toBeNull();
      expect(requestBody(ctx({ firstPage: false }))).toBeNull();
      expect(requestBody(ctx({ plain: false }))).toBeNull();
      expect(requestBody(ctx({ fields: { other: ["x"] } }))).toBeNull();
      expect(requestBody(ctx({ fields: { other: [] } }))).not.toBeNull();
      expect(requestBody(null)).toBeNull();
    });
  });

  describe("reduce", () => {
    const run = (...events) => events.reduce(reduce, initialModel());

    it("goes skeleton -> streaming -> done and collects the text", () => {
      expect(run({ type: "sources", data: { sources: SOURCES } }).phase).toBe("skeleton");
      const m = run({ type: "sources", data: { sources: SOURCES } }, { type: "chunk", data: { content: "Hel" } },
        { type: "chunk", data: { content: "lo" } }, { type: "done", data: { cached: true } });
      expect(m).toMatchObject({ phase: "done", text: "Hello", cached: true });
      expect(m.sources.map((s) => s.rank)).toEqual([1, 2]);
    });

    it.each([
      ["no_answer", { type: "no_answer", data: {} }],
      ["error", { type: "error", data: { error_code: "rate_limit" } }],
      ["failure", { type: "failure" }],
      ["timeout", { type: "timeout" }],
      ["eof before done", { type: "eof", data: null }],
    ])("%s ends in gone", (_, ev) => {
      expect(run({ type: "sources", data: { sources: SOURCES } }, { type: "chunk", data: { content: "x" } }, ev).phase).toBe("gone");
    });

    it("a done without any text is gone, and events after a final phase change nothing", () => {
      expect(run({ type: "done", data: { cached: false } }).phase).toBe("gone");
      const done = run({ type: "chunk", data: { content: "x" } }, { type: "done", data: {} });
      expect(reduce(done, { type: "eof", data: null })).toBe(done);
      expect(reduce(done, { type: "error", data: {} })).toBe(done);
    });

    it.each([
      ["a rate_limit error event", { type: "error", data: { error_code: "rate_limit" } }],
      ["an HTTP 429 before the stream", { type: "failure", data: { status: 429 } }],
    ])("with the notice on, %s ends in limited, which is final", (_, ev) => {
      const limited = reduce(initialModel(true), ev);
      expect(limited.phase).toBe("limited");
      expect(reduce(limited, { type: "eof", data: null })).toBe(limited);
      expect(reduce(initialModel(false), ev).phase).toBe("gone");
    });

    it.each([
      ["another error code", { type: "error", data: { error_code: "connection_error" } }],
      ["another HTTP status", { type: "failure", data: { status: 500 } }],
      ["a network failure", { type: "failure" }],
      ["a timeout", { type: "timeout" }],
    ])("with the notice on, %s still ends in gone", (_, ev) => {
      expect(reduce(initialModel(true), ev).phase).toBe("gone");
    });
  });
});

describe("helpdesk summary: the card in the page", () => {
  /** The theme's search.js with api.sseStream recorded, over the real index.html. */
  async function boot(features = { ai_summary_enabled: true, rag_chat_enabled: true }) {
    vi.resetModules();
    const apiPath = `../themes/${THEME}/assets/api.js`;
    const routerPath = `../themes/${THEME}/assets/router.js`;
    const get = vi.fn(async () => ({}));
    const controllers = [];
    const streams = [];
    const sseStream = vi.fn((path, body, onEvent, onError) => {
      const controller = { abort: vi.fn() };
      controllers.push(controller);
      streams.push({ path, body, emit: (type, data) => onEvent({ type, data }), fail: (e) => onError(e), resultsAtRequest: $("results").children.length });
      return controller;
    });
    vi.doMock(apiPath, async (importOriginal) => {
      const actual = await importOriginal();
      return { ...actual, getConfig: () => ({ features }), get, post: vi.fn(async () => ({})), isAuthenticated: () => false, sseStream };
    });
    vi.doMock(routerPath, () => ({ navigate: vi.fn(), historyState: (s) => ({ ...s }) }));
    const mod = await import(`../themes/${THEME}/assets/search.js`);
    vi.doUnmock(apiPath);
    vi.doUnmock(routerPath);
    const i18n = await import(`../themes/${THEME}/assets/i18n.js`);
    vi.stubGlobal("fetch", async () => ({ ok: true, json: async () => ENGLISH }));
    try { await i18n.init("en"); } finally { vi.unstubAllGlobals(); }
    installDispatch(get, { search: makeSearchEnv(SAMPLE_DOCS) });
    mountIndexBody(THEME);
    mod._state.q = "foo";
    return { mod, get, sseStream, streams, controllers };
  }

  const search = async (b) => { await b.mod.runSearch(); await vi.advanceTimersByTimeAsync(0); };
  const cardOf = () => $("ai-summary").querySelector(".hd-ai-card");
  const badges = () => [...document.querySelectorAll("#results .hd-ai-badge")];
  const answer = (stream, text = "Do A[1] and B[2].") => {
    stream.emit("sources", { sources: SOURCES });
    stream.emit("chunk", { content: text });
    stream.emit("done", { cached: false });
  };

  beforeEach(() => {
    resetDom();
    sessionStorage.clear();
    window.scrollTo = () => {};
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });
  afterEach(() => {
    vi.useRealTimers();
    setLocation("/");
  });

  it("the slot sits above the results and is no live region: only a status element speaks", () => {
    mountIndexBody(THEME);
    // A streamed answer in aria-live would be read out token by token; the status announces
    // "writing" and "ready" instead.
    expect($("ai-summary").hasAttribute("aria-live")).toBe(false);
    expect($("ai-summary").closest("[aria-live]")).toBeNull();
    expect($("ai-summary-status").getAttribute("role")).toBe("status");
    expect($("ai-summary-status").contains($("ai-summary"))).toBe(false);
    expect($("ai-summary").compareDocumentPosition($("result")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("sends no request while features.ai_summary_enabled is off", async () => {
    const b = await boot({ rag_chat_enabled: true });
    await search(b);
    expect($("results").children.length).toBe(SAMPLE_DOCS.length);
    expect(b.sseStream).not.toHaveBeenCalled();
    expect($("ai-summary").children.length).toBe(0);
  });

  it("posts the contract body to /search/summary after the results are on the page", async () => {
    const b = await boot();
    b.mod._state.fields = { label: ["lblA"] };
    b.mod._state.facets = { label: ["lblB"] };
    await search(b);
    expect(b.sseStream).toHaveBeenCalledTimes(1);
    const [stream] = b.streams;
    expect(stream.path).toBe("/search/summary");
    expect(stream.body).toEqual({ q: "foo", fields: { label: ["lblA"] }, extra_queries: ["label:lblB"] });
    expect(stream.resultsAtRequest).toBe(SAMPLE_DOCS.length);
    // Nothing is drawn before the first event.
    expect(cardOf()).toBeNull();
  });

  it.each([
    ["a later page", (s) => { s.start = 10; }],
    ["a blank query", (s) => { s.q = ""; }],
    ["a sort", (s) => { s.sort = "last_modified.desc"; }],
    ["a language filter", (s) => { s.lang = ["ja"]; }],
    ["a collapse group", (s) => { s.collapseGroup = "g"; }],
    ["an advanced-search condition", (s) => { s.as = { site: ["ex.com"] }; }],
  ])("asks for no summary on %s", async (_, change) => {
    const b = await boot();
    change(b.mod._state);
    await search(b);
    expect(b.sseStream).not.toHaveBeenCalled();
  });

  it("shows the card on done: text, citation chips, source cards, notice, buttons, chat link", async () => {
    const b = await boot();
    await search(b);
    const [stream] = b.streams;

    stream.emit("sources", { sources: SOURCES });
    expect(cardOf()).not.toBeNull();
    expect($("ai-summary").getAttribute("aria-busy")).toBe("true");
    expect(cardOf().querySelector(".hd-ai-skeleton")).not.toBeNull();

    stream.emit("chunk", { content: "Do A[1] and B" });
    stream.emit("chunk", { content: "[2]." });
    expect(cardOf().querySelector(".hd-ai-caret")).not.toBeNull();
    stream.emit("done", { cached: false });

    const card = cardOf();
    expect(card.querySelector(".hd-ai-title").textContent).toBe("AI summary");
    expect(card.querySelector(".hd-ai-text").textContent).toBe("Do A1 and B2.");
    expect(card.querySelector(".hd-ai-caret")).toBeNull();
    expect(card.querySelector(".hd-ai-skeleton")).toBeNull();
    expect($("ai-summary").getAttribute("aria-busy")).toBe("false");

    const cites = [...card.querySelectorAll(".hd-ai-text a.hd-ai-cite")];
    expect(cites.map((a) => a.getAttribute("href"))).toEqual(["#ai-summary-src-1", "#ai-summary-src-2"]);
    expect(cites[0].getAttribute("aria-label")).toBe("1: Doc One");

    const src = [...card.querySelectorAll("a.hd-ai-src")];
    expect(src.map((a) => a.id)).toEqual(["ai-summary-src-1", "ai-summary-src-2"]);
    expect(src[0].getAttribute("href")).toBe("go/?rt=1&docId=d1");
    expect(src[0].textContent).toContain("Doc One");
    expect(src[0].textContent).toContain("ex.com/1");

    expect(card.querySelector(".hd-ai-notice").textContent).toBe(ENGLISH["summary.notice"]);
    // The quality of the summary depends on the model the site operator chose, so the notice says so.
    expect(ENGLISH["summary.notice"]).toContain("AI model");
    const labels = [...card.querySelectorAll("button.hd-ai-iconbtn")].map((x) => x.getAttribute("aria-label"));
    expect(labels).not.toContain("Helpful");
    expect(labels).not.toContain("Not helpful");
    const chat = card.querySelector("a.hd-ai-chatlink");
    expect(chat.getAttribute("href")).toBe("chat");
    expect(chat.hasAttribute("data-spa")).toBe(true);
  });

  it("offers the chat link only when chat is enabled", async () => {
    const b = await boot({ ai_summary_enabled: true });
    await search(b);
    answer(b.streams[0]);
    expect(cardOf()).not.toBeNull();
    expect(cardOf().querySelector(".hd-ai-chatlink")).toBeNull();
  });

  it("tags the result cards whose document is a source, with its rank", async () => {
    const b = await boot();
    await search(b);
    b.streams[0].emit("sources", { sources: [SOURCES[1]] });
    const tagged = badges();
    expect(tagged.length).toBe(1);
    expect(tagged[0].closest("li").dataset.docId).toBe("d2");
    expect(tagged[0].querySelector(".hd-ai-chip-n").textContent).toBe("2");
    expect(tagged[0].textContent).toContain("Summary source");
  });

  it("never turns model text into markup", async () => {
    const b = await boot();
    await search(b);
    answer(b.streams[0], 'Hi <img src=x onerror="window.__xss=1"><b>bold</b> [1]');
    const text = cardOf().querySelector(".hd-ai-text");
    expect(text.querySelector("img, b, script")).toBeNull();
    expect(text.textContent).toContain('<img src=x onerror="window.__xss=1"><b>bold</b>');
    expect(window.__xss).toBeUndefined();
  });

  it("does not link a source whose URLs are unsafe", async () => {
    const b = await boot();
    await search(b);
    b.streams[0].emit("sources", { sources: [{ rank: 1, doc_id: "d1", title: "T", url: "javascript:alert(1)", url_link: "javascript:alert(1)", go_url: "javascript:alert(2)" }] });
    b.streams[0].emit("chunk", { content: "x[1]" });
    b.streams[0].emit("done", { cached: false });
    const src = cardOf().querySelector("#ai-summary-src-1");
    expect(src.tagName).toBe("DIV");
    expect(src.hasAttribute("href")).toBe(false);
  });

  const failures = [
    ["no_answer", (s) => s.emit("no_answer", {})],
    ["error", (s) => s.emit("error", { error_code: "rate_limit" })],
    ["a transport failure", (s) => s.fail(new Error("net"))],
    ["an end of stream without done", (s) => s.emit("eof", null)],
  ];

  it.each(failures)("removes the card and the badges on %s", async (_, fail) => {
    const b = await boot();
    await search(b);
    const [stream] = b.streams;
    stream.emit("sources", { sources: SOURCES });
    stream.emit("chunk", { content: "Partial [1]" });
    expect(cardOf()).not.toBeNull();
    expect(badges().length).toBe(2);
    fail(stream);
    expect($("ai-summary").children.length).toBe(0);
    expect($("ai-summary").hasAttribute("aria-busy")).toBe(false);
    expect(badges().length).toBe(0);
    // The results themselves stay.
    expect($("results").children.length).toBe(SAMPLE_DOCS.length);
    expect(b.controllers[0].abort).toHaveBeenCalled();
  });

  describe("when the summary is rate limited", () => {
    const WITH_NOTICE = { ai_summary_enabled: true, ai_summary_rate_limit_notice: true };
    const rateLimited = [
      ["a rate_limit error event", (s) => s.emit("error", { error_code: "rate_limit" })],
      ["an HTTP 429 before the stream", (s) => s.fail(Object.assign(new Error("too many"), { httpStatus: 429 }))],
    ];
    const notice = () => $("ai-summary").querySelector(".hd-ai-notice");

    it.each(rateLimited)("says so in place of the card on %s", async (_, fail) => {
      const b = await boot(WITH_NOTICE);
      await search(b);
      const [stream] = b.streams;
      stream.emit("sources", { sources: SOURCES });
      fail(stream);
      expect($("ai-summary").children.length).toBe(1);
      expect(notice().textContent).toBe(ENGLISH["summary.rate_limited"]);
      expect($("ai-summary").querySelector(".hd-ai-skeleton, .hd-ai-text, .hd-ai-sources")).toBeNull();
      expect($("ai-summary").hasAttribute("aria-busy")).toBe(false);
      expect($("ai-summary-status").textContent).toBe(ENGLISH["summary.rate_limited"]);
      expect(badges().length).toBe(0);
      expect($("results").children.length).toBe(SAMPLE_DOCS.length);
      expect(b.controllers[0].abort).toHaveBeenCalled();
      // No timer takes it away.
      await vi.advanceTimersByTimeAsync(60000);
      expect(notice()).not.toBeNull();
    });

    it.each(rateLimited)("removes the card silently on %s when the server turns the notice off", async (_, fail) => {
      const b = await boot({ ai_summary_enabled: true, ai_summary_rate_limit_notice: false });
      await search(b);
      b.streams[0].emit("sources", { sources: SOURCES });
      fail(b.streams[0]);
      expect($("ai-summary").children.length).toBe(0);
      expect($("ai-summary-status").textContent).toBe("");
    });

    it("takes the notice away on a new search and on a route change", async () => {
      const b = await boot(WITH_NOTICE);
      await search(b);
      b.streams[0].emit("error", { error_code: "rate_limit" });
      expect(notice()).not.toBeNull();

      b.mod._state.q = "bar";
      await b.mod.runSearch();
      expect($("ai-summary").children.length).toBe(0);
      expect($("ai-summary-status").textContent).toBe("");

      b.streams[1].emit("error", { error_code: "rate_limit" });
      expect(notice()).not.toBeNull();
      document.dispatchEvent(new CustomEvent("fess:route:change", { detail: { path: "/chat" } }));
      expect($("ai-summary").children.length).toBe(0);
    });
  });

  it("removes the card when no first chunk comes within FIRST_CHUNK_MS", async () => {
    const b = await boot();
    await search(b);
    const [stream] = b.streams;
    stream.emit("sources", { sources: SOURCES });
    expect(cardOf()).not.toBeNull();
    await vi.advanceTimersByTimeAsync(summaryMod.FIRST_CHUNK_MS - 1);
    expect(cardOf()).not.toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect($("ai-summary").children.length).toBe(0);
    expect(badges().length).toBe(0);
    expect(b.controllers[0].abort).toHaveBeenCalled();
  });

  it("removes the card when no source and no chunk ever arrive", async () => {
    const b = await boot();
    await search(b);
    await vi.advanceTimersByTimeAsync(summaryMod.FIRST_CHUNK_MS);
    expect(b.controllers[0].abort).toHaveBeenCalled();
    b.streams[0].emit("sources", { sources: SOURCES });
    expect(cardOf()).toBeNull();
  });

  it("keeps the card once the first chunk is in, and drops it if the answer then stalls", async () => {
    const b = await boot();
    await search(b);
    const [stream] = b.streams;
    stream.emit("sources", { sources: SOURCES });
    await vi.advanceTimersByTimeAsync(summaryMod.FIRST_CHUNK_MS - 1000);
    stream.emit("chunk", { content: "Start" });
    await vi.advanceTimersByTimeAsync(summaryMod.STALL_MS - 1);
    expect(cardOf()).not.toBeNull();
    await vi.advanceTimersByTimeAsync(2);
    expect($("ai-summary").children.length).toBe(0);
  });

  it("keeps a finished card past the timers", async () => {
    const b = await boot();
    await search(b);
    answer(b.streams[0]);
    stream_eof(b.streams[0]);
    await vi.advanceTimersByTimeAsync(60000);
    expect(cardOf()).not.toBeNull();
    expect(badges().length).toBe(2);
  });

  function stream_eof(s) { s.emit("eof", null); }

  it("aborts the stream on a new search and ignores its late events", async () => {
    const b = await boot();
    await search(b);
    const [first] = b.streams;
    first.emit("sources", { sources: SOURCES });
    expect(cardOf()).not.toBeNull();

    b.mod._state.q = "bar";
    await b.mod.runSearch();
    // The old summary is gone the moment the new search starts, before any new event.
    expect(b.controllers[0].abort).toHaveBeenCalled();
    first.emit("chunk", { content: "late [1]" });
    first.emit("done", { cached: false });
    expect(cardOf()).toBeNull();

    expect(b.streams.length).toBe(2);
    expect(b.streams[1].body.q).toBe("bar");
    answer(b.streams[1], "new [1]");
    expect(cardOf().querySelector(".hd-ai-text").textContent).toBe("new 1");
  });

  it("removes the previous card when the next search fails before it can start a summary", async () => {
    const b = await boot();
    await search(b);
    answer(b.streams[0]);
    expect(cardOf()).not.toBeNull();
    b.get.mockImplementation(async () => { throw Object.assign(new Error("boom"), { httpStatus: 500 }); });
    b.mod._state.q = "bar";
    await b.mod.runSearch();
    expect(b.controllers[0].abort).toHaveBeenCalled();
    expect($("ai-summary").children.length).toBe(0);
    expect(badges().length).toBe(0);
    expect(b.streams.length).toBe(1);
  });

  it("aborts the stream and removes the card on a route change", async () => {
    const b = await boot();
    await search(b);
    answer(b.streams[0]);
    expect(cardOf()).not.toBeNull();
    document.dispatchEvent(new CustomEvent("fess:route:change", { detail: { path: "/chat" } }));
    expect(b.controllers[0].abort).toHaveBeenCalled();
    expect($("ai-summary").children.length).toBe(0);
    expect(badges().length).toBe(0);
  });
});
