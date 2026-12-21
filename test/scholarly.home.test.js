// SPDX-License-Identifier: Apache-2.0
// scholarly: the home page. "Browse by subject" lists the labels of /api/v2/labels, each a link to the records of that label,
// and shows nothing - no heading either - when the site has no label or the request fails.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { modulePath } from "./helpers/themes.js";
import { resetDom, setLocation } from "./helpers/dom.js";
import { bootApp, settle } from "./helpers/loadShell.js";

const THEME = "scholarly";
const ENGLISH = JSON.parse(readFileSync(join(dirname(dirname(modulePath(THEME, "app.js"))), "i18n", "messages.en.json"), "utf8"));
const $ = (id) => document.getElementById(id);
let app;

async function home(labels) {
  resetDom();
  document.head.innerHTML = "";
  window.scrollTo = () => {};
  sessionStorage.clear();
  vi.stubGlobal("fetch", async (url) => String(url).includes("/i18n/")
    ? { ok: true, json: async () => ENGLISH }
    : { ok: true, json: async () => ({ sections: [] }) });
  setLocation("/");
  app = await bootApp(THEME, { features: {}, notifications: {}, label_options: [] }, {
    get: async (path) => {
      if (path === "/auth/me") return { authenticated: false };
      if (path === "/labels") return labels();
      return {};
    },
    realI18n: true,
  });
  await settle();
}

afterEach(() => {
  if (app) app.detach();
  app = undefined;
  vi.unstubAllGlobals();
  vi.resetModules();
  setLocation("/");
});

describe("scholarly: the home page", () => {
  it("lists the labels as subjects to browse, each a link to its records", async () => {
    await home(() => ({ labels: [{ label: "Computing", value: "computing" }, { label: "Life sciences", value: "life_sciences" }, { label: "No value", value: "" }] }));
    expect($("home-subjects").classList.contains("d-none")).toBe(false);
    expect($("home-subjects-title").textContent).toBe("Browse by subject");
    const links = [...$("home-subjects-list").querySelectorAll("a.sc-subject-chip")];
    expect(links.map((a) => a.textContent)).toEqual(["Computing", "Life sciences"]);
    expect(links.map((a) => a.getAttribute("href"))).toEqual(["search?q=&fields.label=computing", "search?q=&fields.label=life_sciences"]);
    expect(links.every((a) => a.hasAttribute("data-spa"))).toBe(true);
    expect($("home-subjects").getAttribute("aria-labelledby")).toBe("home-subjects-title");
  });

  it("writes a label name as text and encodes its value", async () => {
    await home(() => ({ labels: [{ label: "<img src=x onerror=alert(1)>", value: "a&b c" }] }));
    const a = $("home-subjects-list").querySelector("a");
    expect(a.querySelector("img")).toBeNull();
    expect(a.textContent).toBe("<img src=x onerror=alert(1)>");
    expect(a.getAttribute("href")).toBe("search?q=&fields.label=a%26b%20c");
  });

  it("shows nothing when the site has no label", async () => {
    await home(() => ({ labels: [] }));
    expect($("home-subjects").classList.contains("d-none")).toBe(true);
    expect($("home-subjects-list").children.length).toBe(0);
  });

  it("shows nothing when the request fails", async () => {
    await home(() => { throw new Error("down"); });
    expect($("home-subjects").classList.contains("d-none")).toBe(true);
  });

  it("has a tagline under the logo", async () => {
    await home(() => ({ labels: [] }));
    expect(document.querySelector("#home-view .sc-tagline").textContent).toBe("Search papers, books and reports");
  });
});
