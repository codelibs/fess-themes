// SPDX-License-Identifier: Apache-2.0
// The two refusals of Fess 15.11 every theme has to act on: a session that must change its password
// first (password_change_required) and the bot challenge (challenge_required). api.js is byte-identical
// in the 11 themes (parity.test.js), so it is tested once, on docuforge's copy.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as api from "../themes/docuforge/assets/api.js";
import { installFetch, jsonResponse } from "./helpers/net.js";

const refusal = (code) => jsonResponse({ response: { status: 1, error: { code, message: "m" } } }, { status: 403 });
const challenge = () => jsonResponse({ error: "challenge_required", message: "m", challenge_url: "/search" }, { status: 403 });
const streamError = () => new Promise((resolve) => api.sseStream("/chat/stream", { q: "hi" }, () => {}, (err) => resolve(err)));

let seen;
let reload;
beforeEach(() => {
  seen = vi.fn();
  reload = vi.fn();
  vi.stubGlobal("location", { reload });
  sessionStorage.removeItem("fess.challengeReload");
  document.addEventListener("fess:auth:password-change-required", seen);
});
afterEach(() => {
  document.removeEventListener("fess:auth:password-change-required", seen);
  vi.unstubAllGlobals();
});

describe("password_change_required", () => {
  it("tells the page when a call or a stream is refused with it, and only then", async () => {
    installFetch(async () => refusal("password_change_required"));
    await expect(api.get("/search")).rejects.toMatchObject({ code: "password_change_required", httpStatus: 403 });
    expect(seen).toHaveBeenCalledTimes(1);
    expect(await streamError()).toMatchObject({ code: "password_change_required" });
    expect(seen).toHaveBeenCalledTimes(2);
    installFetch(async () => refusal("forbidden"));
    await expect(api.post("/favorites", {})).rejects.toMatchObject({ code: "forbidden" });
    expect(seen).toHaveBeenCalledTimes(2);
  });
});

describe("an answer that is not JSON", () => {
  it("carries no technical message, so each caller shows its own words for the status", async () => {
    installFetch(async () => new Response("<html>Bad Request</html>", { status: 400, headers: { "Content-Type": "text/html" } }));
    await expect(api.get("/search")).rejects.toMatchObject({ code: "HTTP_ERROR", httpStatus: 400, message: "" });
  });
});

describe("challenge_required", () => {
  it("reloads the page once when the bot challenge asks for a pass", async () => {
    installFetch(async () => challenge());
    await expect(api.get("/search")).rejects.toMatchObject({ code: "challenge_required", httpStatus: 403 });
    expect(reload).toHaveBeenCalledTimes(1);
    // a browser that keeps being refused is not reloaded again straight away
    await expect(api.get("/search")).rejects.toMatchObject({ code: "challenge_required" });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("reloads the page when the challenge refuses a stream", async () => {
    installFetch(async () => challenge());
    expect(await streamError()).toMatchObject({ code: "challenge_required", httpStatus: 403 });
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
