// SPDX-License-Identifier: Apache-2.0
// wikisearch: app.js against the theme's real index.html - the home view fills its shelves from the one
// request search.js makes, a phone panel is left when the navigation navigates, and the shelves of one
// visitor are gone before the next one's are drawn.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { resetDom, setLocation } from "./helpers/dom.js";
import { bootApp, settle } from "./helpers/loadShell.js";

const THEME = "wikisearch";
const CFG = {
  features: {}, notifications: {},
  label_options: [{ value: "eng", name: "Engineering" }, { value: "hr", name: "People" }],
  facet_views: [], sort_options: [], num_options: [10],
};
const ENV = {
  query_id: "q1", record_count: 2, requested_time: 1,
  data: [{ doc_id: "d1", title: "Rollback runbook", url: "https://w.example/eng/ops/rollback.html", last_modified: new Date(Date.now() - 86400000).toISOString() }],
  facet_field: [{ name: "label", result: [{ value: "eng", count: 5 }, { value: "hr", count: 1 }] }],
};
const answer = (env) => async (path) => (path === "/search" ? env : { authenticated: false });

// A booted app.js leaves listeners on the document that outlive the case: take them off again.
const booted = [];
const boot = async (...args) => { const b = await bootApp(...args); booted.push(b.detach); return b; };

beforeEach(() => { resetDom(); setLocation("/"); });
afterEach(() => { while (booted.length) booted.pop()(); vi.resetModules(); delete window.bootstrap; });

describe("the home view", () => {
  it("draws the spaces and the recently updated pages from the real markup", async () => {
    const { get } = await boot(THEME, CFG, { get: answer(ENV) });
    await settle();
    expect(document.getElementById("home-view").hasAttribute("hidden")).toBe(false);
    const search = get.mock.calls.filter((c) => c[0] === "/search");
    expect(search.length).toBe(1);
    expect(search[0][1]).toMatchObject({ q: "", sort: "last_modified.desc", num: 6 });
    expect([...document.querySelectorAll("#home-spaces .wk-tile-name")].map((n) => n.textContent)).toEqual(["Engineering", "People"]);
    expect(document.querySelector("#home-recent a.wk-recent-title").textContent).toBe("Rollback runbook");
    expect(document.getElementById("home-spaces-section").classList.contains("d-none")).toBe(false);
    expect(document.getElementById("home-recent-section").classList.contains("d-none")).toBe(false);
    expect(document.getElementById("home-recent-section").querySelector("h2").id).toBe("home-recent-title");
  });

  it("shows the search box alone when the server has nothing for the shelves", async () => {
    await boot(THEME, { ...CFG, label_options: [] }, { get: answer({ ...ENV, data: [], facet_field: [] }) });
    await settle();
    expect(document.getElementById("home-spaces-section").classList.contains("d-none")).toBe(true);
    expect(document.getElementById("home-recent-section").classList.contains("d-none")).toBe(true);
    expect(document.getElementById("contentQuery")).not.toBeNull();
  });

  it("empties both shelves before it asks again, so the next visitor does not see the last one's pages", async () => {
    let release;
    const gate = new Promise((r) => { release = r; });
    const { mod } = await boot(THEME, CFG, { get: answer(ENV) });
    await settle();
    expect(document.querySelectorAll("#home-recent li").length).toBe(1);
    const search = await import("../themes/wikisearch/assets/search.js");
    const api = await import("../themes/wikisearch/assets/api.js");
    vi.spyOn(api, "get").mockImplementation(async () => { await gate; return { ...ENV, data: [] }; });
    const pending = search.renderHomeShelves();
    expect(document.querySelectorAll("#home-recent li").length).toBe(0);
    expect(document.getElementById("home-spaces-section").classList.contains("d-none")).toBe(true);
    release();
    await pending;
    expect(mod).toBeDefined();
  });
});

describe("the phone panel of the navigation", () => {
  it("is left when the route changes, and only then", async () => {
    await boot(THEME, CFG, { get: answer(ENV) });
    await settle();
    const hide = vi.fn();
    window.bootstrap = { Offcanvas: { getOrCreateInstance: vi.fn(() => ({ hide })) } };
    const panel = document.getElementById("facetOffcanvas");
    document.dispatchEvent(new CustomEvent("fess:route:change", { detail: { path: "/search" } }));
    expect(hide).not.toHaveBeenCalled(); // not open: nothing to close
    panel.classList.add("show");
    document.dispatchEvent(new CustomEvent("fess:route:change", { detail: { path: "/search" } }));
    expect(window.bootstrap.Offcanvas.getOrCreateInstance).toHaveBeenCalledWith(panel);
    expect(hide).toHaveBeenCalledTimes(1);
  });
});
