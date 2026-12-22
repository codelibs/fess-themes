// SPDX-License-Identifier: Apache-2.0
// IntraPortal's result row, rendered through runSearch() over the theme's real search.js: a dense row whose tag
// row names the labels of the hit (department, area, ...) and its file type, and the star that also puts the
// document on the home view's favorites list.

import { describe, it, expect, beforeEach } from "vitest";
import { loadSearchFlow } from "./helpers/loadSearch.js";
import { resetDom, mountBody } from "./helpers/dom.js";
import { SEARCH_FIXTURE, FULL_CFG, SAMPLE_DOCS, installDispatch, makeSearchEnv, settle } from "./helpers/searchFlow.js";

const THEME = "intraportal";
const CFG = {
  ...FULL_CFG,
  features: { ...FULL_CFG.features, user_favorite: true },
  label_options: [{ value: "hr", name: "人事・総務" }, { value: "it", name: "情報システム" }]
};

beforeEach(() => { resetDom(); localStorage.clear(); });

async function render(docs, { config = CFG, authenticated = false, post } = {}) {
  const flow = await loadSearchFlow(THEME, config);
  installDispatch(flow.get, { search: makeSearchEnv(docs) });
  if (post) flow.post.mockImplementation(post);
  flow.isAuthenticated.mockImplementation(() => authenticated);
  mountBody(SEARCH_FIXTURE);
  flow.mod._state.q = "foo";
  await flow.mod.runSearch();
  await settle();
  return { flow, rows: [...document.getElementById("results").children] };
}

describe("the tag row of a result", () => {
  const doc = (extra) => ({ ...SAMPLE_DOCS[0], ...extra });

  it("names the labels of the hit by their display names, in the server's order, in a list that has a name", async () => {
    const { rows } = await render([doc({ label: ["it", "hr"] })]);
    const list = rows[0].querySelector(".ip-tags ul.ip-taglist");
    expect(list.getAttribute("aria-label")).toBeTruthy();
    expect([...list.querySelectorAll("li.ip-tag")].map(li => li.textContent)).toEqual(["情報システム", "人事・総務"]);
  });
  it("shows the label's value when label_options has no name for it", async () => {
    const { rows } = await render([doc({ label: ["legal"] })]);
    expect([...rows[0].querySelectorAll(".ip-tag")].map(li => li.textContent)).toEqual(["legal"]);
  });
  it("adds the file type as a badge, except for a plain web page", async () => {
    const { rows } = await render([doc({ label: ["hr"] }), doc({ doc_id: "d2", filetype: "pdf", label: ["hr"] }), doc({ doc_id: "d3", filetype: "msword" })]);
    expect(rows[0].querySelector(".ip-type")).toBeNull();
    expect(rows[1].querySelector(".ip-type").textContent).toBe("PDF");
    expect(rows[2].querySelector(".ip-type").textContent).toBe("MSWORD");
  });
  it("has no tag row for a hit the server sent no label for (the setting is off) and that is a web page", async () => {
    const { rows } = await render([doc({})]);
    expect(rows[0].querySelector(".ip-tags")).toBeNull();
    // the address line is what stays: where the page is
    expect(rows[0].querySelector(".site cite").textContent).toBe("ex.com/1");
  });
  it("writes a label name as text, never as markup", async () => {
    const config = { ...CFG, label_options: [{ value: "x", name: '<img src=x onerror="window.__xss=1">' }] };
    const { rows } = await render([doc({ label: ["x"] })], { config });
    expect(rows[0].querySelector(".ip-tags img")).toBeNull();
    expect(rows[0].querySelector(".ip-tag").textContent).toBe('<img src=x onerror="window.__xss=1">');
    expect(window.__xss).toBeUndefined();
  });
  it("keeps the row's own parts: title link to /go/, excerpt, address, info line", async () => {
    const { rows } = await render([doc({ label: ["hr"] })]);
    const kids = [...rows[0].children].map(c => c.className.split(" ")[0]);
    expect(kids).toEqual(["title", "ip-tags", "body", "site", "more", "info"]);
    expect(rows[0].querySelector("h3.title a.link").getAttribute("href")).toContain("go/");
  });
});

describe("the chip of a chosen label", () => {
  it("names the label (the department), not its value", async () => {
    const flow = await loadSearchFlow(THEME, CFG);
    installDispatch(flow.get, { search: makeSearchEnv([{ ...SAMPLE_DOCS[0], label: ["hr"] }]) });
    mountBody(SEARCH_FIXTURE);
    flow.mod._state.q = "foo";
    flow.mod._state.facets = { label: ["hr", "unknown"] };
    await flow.mod.runSearch();
    await settle();
    const chips = [...document.querySelectorAll("#active-chips .active-chip")].map(c => c.textContent.trim());
    expect(chips.some(t => t.includes("人事・総務"))).toBe(true);
    expect(chips.some(t => t.includes("unknown"))).toBe(true);
    expect(chips.some(t => /label: hr/.test(t))).toBe(false);
  });
});

describe("a search that fails", () => {
  it.each([["a server error", Object.assign(new Error("boom"), { code: "internal_error", httpStatus: 500 })], ["a dropped connection", Object.assign(new Error("net"), { name: "NetworkError" })]])(
    "takes the previous results off the page under the message: %s", async (_name, failure) => {
      const { flow } = await render(SAMPLE_DOCS);
      expect(document.querySelectorAll("#results > li")).toHaveLength(2);
      flow.get.mockImplementation(async (path) => { if (path === "/search") throw failure; return {}; });
      await flow.mod.runSearch();
      await settle();
      expect(document.querySelectorAll("#results > li")).toHaveLength(0);
      expect(document.getElementById("search-error").classList.contains("d-none")).toBe(false);
      expect(document.getElementById("search-error").textContent).toBeTruthy();
    });
});

describe("the star", () => {
  const starred = () => JSON.parse(localStorage.getItem("ip.favorites") || "[]");
  const clickStar = async (rows, i = 0) => { rows[i].querySelector(".favorite-btn").click(); await settle(); await settle(); };

  it("puts the document on the home view's list once the server has taken the favorite", async () => {
    const { flow, rows } = await render(SAMPLE_DOCS, { authenticated: true, post: async () => ({ favorite: true, count: 1 }) });
    await clickStar(rows, 1);
    expect(flow.post).toHaveBeenCalledTimes(1);
    expect(starred()).toEqual([{ id: "d2", title: "Doc Two", url: "https://ex.com/2" }]);
    expect(rows[1].querySelector(".favorite-btn").getAttribute("aria-pressed")).toBe("true");
  });
  it("keeps the address of a file server's document (smb:, file:), which is what the result itself links to", async () => {
    const smb = { ...SAMPLE_DOCS[0], doc_id: "f1", content_title: "Rules", title: "Rules", url: "smb://fileserver/share/rules.pdf", url_link: "smb://fileserver/share/rules.pdf" };
    const { rows } = await render([smb], { authenticated: true, post: async () => ({ favorite: true, count: 1 }) });
    await clickStar(rows, 0);
    expect(starred()).toEqual([{ id: "f1", title: "Rules", url: "smb://fileserver/share/rules.pdf" }]);
  });
  it("keeps nothing of a document whose address the page may not link to (the star is still the server's)", async () => {
    const odd = { ...SAMPLE_DOCS[0], doc_id: "f2", url: "javascript:alert(1)", url_link: "javascript:alert(1)" };
    const { flow, rows } = await render([odd], { authenticated: true, post: async () => ({ favorite: true, count: 1 }) });
    await clickStar(rows, 0);
    expect(flow.post).toHaveBeenCalledTimes(1);
    expect(starred()).toEqual([]);
  });
  it("puts nothing there when the server refuses (a guest is sent to the login dialog instead)", async () => {
    const refusal = Object.assign(new Error("auth"), { code: "auth_required", httpStatus: 401 });
    const { rows } = await render(SAMPLE_DOCS, { post: async () => { throw refusal; } });
    await clickStar(rows, 0);
    expect(starred()).toEqual([]);
    expect(rows[0].querySelector(".favorite-btn").getAttribute("aria-pressed")).toBe("false");
  });
  it("is not asked twice for a document that is already a favorite", async () => {
    const { flow, rows } = await render(SAMPLE_DOCS, { authenticated: true, post: async () => ({ favorite: true, count: 1 }) });
    await clickStar(rows, 0);
    await clickStar(rows, 0);
    expect(flow.post).toHaveBeenCalledTimes(1);
    expect(starred()).toHaveLength(1);
  });
  it("is not shown while the server has favorites off", async () => {
    const { rows } = await render(SAMPLE_DOCS, { config: { ...CFG, features: { ...CFG.features, user_favorite: false } } });
    expect(rows[0].querySelector(".favorite-btn")).toBeNull();
  });
});
