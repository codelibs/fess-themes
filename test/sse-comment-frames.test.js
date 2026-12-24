// SPDX-License-Identifier: Apache-2.0
// A frame of SSE comments only (the server's ": keepalive") is not an event, in every theme.
//
// Dispatched as a "message" event with no data, it reached consumers that treat an unknown event as
// the end of the stream: the helpdesk AI summary removed its card whenever an answer took longer
// than the keepalive interval.

import { describe, it, expect, afterEach, vi } from "vitest";
import { themes } from "./helpers/themes.js";

/** A 200 event-stream response delivering `chunks` one read at a time. */
function sseResponse(chunks) {
  const encoder = new TextEncoder();
  return new Response(new ReadableStream({
    start(controller) {
      chunks.forEach(chunk => controller.enqueue(encoder.encode(chunk)));
      controller.close();
    }
  }), { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe.each(themes)("%s: sseStream comment frames", (theme) => {
  async function events(chunks) {
    vi.stubGlobal("fetch", vi.fn(async () => sseResponse(chunks)));
    const api = await import(`../themes/${theme}/assets/api.js`);
    const seen = [];
    await new Promise((resolve, reject) => {
      api.sseStream("/chat/stream", {}, (ev) => {
        seen.push(ev);
        if (ev.type === "eof") resolve();
      }, reject);
    });
    return seen.map(ev => ev.type);
  }

  it("dispatches nothing for a comment, between events or in several lines", async () => {
    expect(await events([
      ": keepalive\n\n",
      "event: chunk\ndata: {\"content\":\"a\"}\n\n",
      ": keepalive\r\n: keepalive\r\n\r\n",
      "event: done\ndata: {}\n\n"
    ])).toEqual(["chunk", "done", "eof"]);
  });

  it("dispatches nothing for a comment left unterminated at the end", async () => {
    expect(await events(["event: done\ndata: {}\n\n", ": keepalive"])).toEqual(["done", "eof"]);
  });

  it("keeps the event of a frame that also holds a comment", async () => {
    expect(await events([": keepalive\nevent: done\ndata: {}\n\n"])).toEqual(["done", "eof"]);
  });
});
