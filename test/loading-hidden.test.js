// SPDX-License-Identifier: Apache-2.0
// The page stays hidden until the theme has set it up (fess#4103, ported from the bundled theme).
//
// index.html holds the layout of the results view in English. Without this, a visitor whose language
// is not English sees that template for a moment on every page, until the config, the messages and the
// first route have been applied. theme-init.js (a classic <head> script) marks <html> with
// data-fess-loading, styles.css hides the contents of the header, main and footer while it is there,
// and app.js's main() removes it when the boot is over, also when it fails. A timer in theme-init.js
// removes it after 5 seconds when app.js never gets that far (it failed to load, a request hangs).
//
// Every theme is checked against its own shipped index.html, theme-init.js, styles.css and app.js.
// jsdom has no layout, so what is hidden is read back from the computed `visibility`.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { themes, modulePath, parseIndexHtml, mountIndexBody } from "./helpers/themes.js";

const root = document.documentElement;
const loading = () => root.hasAttribute("data-fess-loading");

// The bar of the header keeps its colour and height; the contents of the header and everything else in <body> (the
// main area, the footer, the skip link, the page heading, whatever a theme puts between them) are hidden - except the
// login dialog: with login required it is the first thing app.js opens, and a control that is hidden cannot take the focus.
const BAR = { codesearch: ".app-header", helpdesk: ".hd-header" };
const barOf = (theme) => BAR[theme] || "header .navbar";
const HIDDEN_AFTER_LOADING_GONE = ["#brand-link", 'a[href="#page-root"]', "#page-root", "footer"];

/** Run a classic script the way the browser does: once, in the global scope. */
function runClassicScript(theme, file) {
  new Function(readFileSync(modulePath(theme, file), "utf8"))();
}

describe.each(themes)("%s: the page stays hidden until it is set up", (theme) => {
  describe("index.html", () => {
    const doc = parseIndexHtml(theme);

    it("loads theme-init.js as a classic script in <head>, before the first stylesheet", () => {
      const script = doc.head.querySelector('script[src$="/assets/theme-init.js"]');
      expect(script, "theme-init.js in <head>").not.toBeNull();
      expect(script.hasAttribute("type") && script.getAttribute("type") !== "text/javascript").toBe(false);
      expect(script.hasAttribute("defer")).toBe(false);
      expect(script.hasAttribute("async")).toBe(false);
      const firstSheet = doc.head.querySelector('link[rel="stylesheet"]');
      // The theme-init.js of docsearch also sets the colour scheme and stands after the icon fonts, ahead of styles.css.
      const beforeStyles = doc.head.querySelector('link[href$="/assets/styles.css"]');
      const bound = theme === "docsearch" ? beforeStyles : firstSheet;
      expect(script.compareDocumentPosition(bound) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it("has no inline script (the CSP of the server forbids it)", () => {
      expect([...doc.querySelectorAll("script:not([src])")]).toEqual([]);
    });
  });

  describe("theme-init.js", () => {
    beforeEach(() => {
      vi.useFakeTimers();
      root.removeAttribute("data-fess-loading");
    });
    afterEach(() => {
      vi.clearAllTimers();
      vi.useRealTimers();
      root.removeAttribute("data-fess-loading");
      root.removeAttribute("data-theme");
    });

    it("marks the page as loading", () => {
      runClassicScript(theme, "theme-init.js");
      expect(loading()).toBe(true);
    });

    it("shows the page after 5000 ms when app.js has not done so", () => {
      runClassicScript(theme, "theme-init.js");
      vi.advanceTimersByTime(4999);
      expect(loading()).toBe(true);
      vi.advanceTimersByTime(1);
      expect(loading()).toBe(false);
    });
  });

  describe("styles.css", () => {
    const css = readFileSync(modulePath(theme, "styles.css"), "utf8");
    const visibility = (selector) => {
      const el = document.querySelector(selector);
      expect(el, selector).not.toBeNull();
      return getComputedStyle(el).visibility;
    };
    let style;

    beforeEach(() => {
      mountIndexBody(theme);
      style = document.createElement("style");
      style.textContent = css;
      document.head.appendChild(style);
    });
    afterEach(() => {
      root.removeAttribute("data-fess-loading");
      style.remove();
      document.body.innerHTML = "";
    });

    it("hides the contents of the header and everything else in <body> but not the bar of the header or the login dialog, and shows them once the mark is gone", () => {
      root.setAttribute("data-fess-loading", "");
      expect(visibility(barOf(theme))).toBe("visible");
      expect(visibility("#login-modal")).toBe("visible");
      expect(visibility("#login-username")).toBe("visible");
      expect(visibility("#brand-link")).toBe("hidden");
      const others = [...document.body.children].filter((el) => el.tagName !== "HEADER" && el.id !== "login-modal");
      expect(others.length).toBeGreaterThan(3);
      for (const el of others) expect(getComputedStyle(el).visibility, `${el.tagName}#${el.id}.${el.className}`).toBe("hidden");
      root.removeAttribute("data-fess-loading");
      for (const selector of HIDDEN_AFTER_LOADING_GONE) expect(visibility(selector), selector).toBe("visible");
    });
  });

  describe("transitions", () => {
    const css = readFileSync(modulePath(theme, "styles.css"), "utf8");

    // The page is shown by taking visibility: hidden off. Where a transition runs on `visibility`, Firefox and Safari go on
    // reporting the element as hidden for a moment, and the focus() a view makes right after the boot (the search box of the
    // home page) does not take. A rule for every element that only shortens the transitions (.001ms) leaves one running.
    it("has no rule for every element that leaves a transition running (use `transition: none`, not a tiny duration)", () => {
      const universal = [...css.matchAll(/(?:^|[},;{\s])\*(?:\s*,\s*\*::?(?:before|after))*\s*\{([^}]*)\}/g)].map((m) => m[1]);
      const running = universal.filter((body) => /transition(?:-duration)?\s*:\s*(?!none\b|0s\b|0ms\b|0\b)[^;]*\d/.test(body));
      expect(running).toEqual([]);
    });
  });

  describe("app.js main()", () => {
    let added;
    let realAdd;
    let boot;
    let style;

    /**
     * Import the theme's app.js against its own index.html with the network stubbed. main() is not exported and
     * runs at import time; readyState "loading" makes app.js hand it to DOMContentLoaded instead, which is
     * where it is caught, so that a test can wait for it and see it reject.
     */
    async function load({ i18nInit = async () => {}, dispatch = () => {}, config = { features: {}, notifications: {} }, withStyles = false, withCompat = false } = {}) {
      vi.resetModules();
      const at = (name) => `../themes/${theme}/assets/${name}`;
      vi.doMock(at("api.js"), async (importOriginal) => ({
        ...(await importOriginal()),
        init: async () => {},
        getConfig: () => config,
        get: async () => ({ authenticated: false }),
        post: async () => ({}),
        isAuthenticated: () => false,
        setCsrfToken: () => {},
      }));
      vi.doMock(at("i18n.js"), async (importOriginal) => ({ ...(await importOriginal()), init: i18nInit }));
      vi.doMock(at("router.js"), async (importOriginal) => ({ ...(await importOriginal()), dispatch, redirect: () => {} }));
      mountIndexBody(theme);
      Object.defineProperty(document, "readyState", { configurable: true, get: () => "loading" });
      if (withStyles) {
        style = document.createElement("style");
        style.textContent = readFileSync(modulePath(theme, "styles.css"), "utf8");
        document.head.appendChild(style);
      }
      // The Bootstrap shim of the theme (a classic script that is loaded before app.js): its Modal moves the focus.
      if (withCompat) runClassicScript(theme, "compat.js");
      boot = undefined;
      await import(`../themes/${theme}/assets/app.js`);
      expect(boot, "main() handed to DOMContentLoaded").toBeTypeOf("function");
      return boot;
    }

    beforeEach(() => {
      added = [];
      boot = undefined;
      realAdd = document.addEventListener;
      document.addEventListener = function (type, listener, options) {
        added.push([type, listener, options]);
        if (type === "DOMContentLoaded") boot = listener;
        return realAdd.call(this, type, listener, options);
      };
      root.setAttribute("data-fess-loading", "");
    });
    afterEach(() => {
      document.addEventListener = realAdd;
      for (const [type, listener, options] of added) document.removeEventListener(type, listener, options);
      delete document.readyState;
      delete window.bootstrap;
      style?.remove();
      style = undefined;
      for (const name of ["api.js", "i18n.js", "router.js"]) vi.doUnmock(`../themes/${theme}/assets/${name}`);
      vi.resetModules();
      root.removeAttribute("data-fess-loading");
      document.body.innerHTML = "";
    });

    it("is still hidden while a boot request is pending, and shown when the boot ends", async () => {
      let answer;
      const main = await load({ i18nInit: () => new Promise((resolve) => { answer = resolve; }) });
      const booted = main();
      await Promise.resolve();
      expect(loading()).toBe(true);
      answer();
      await booted;
      expect(loading()).toBe(false);
    });

    it("is shown before the microtasks the route queues, so a focus() a view defers takes effect", async () => {
      let atRoute;
      let atMicrotask;
      const main = await load({
        dispatch: () => {
          atRoute = loading();
          Promise.resolve().then(() => { atMicrotask = loading(); });
        },
      });
      await main();
      expect(atRoute).toBe(true);
      expect(atMicrotask).toBe(false);
    });

    it("is shown when the boot fails", async () => {
      const main = await load({ i18nInit: async () => { throw new Error("boot failed"); } });
      await expect(main()).rejects.toThrow("boot failed");
      expect(loading()).toBe(false);
    });

    it("finishes the boot when the timer of theme-init.js has already shown the page", async () => {
      const dispatch = vi.fn();
      const main = await load({ dispatch });
      root.removeAttribute("data-fess-loading");
      await expect(main()).resolves.toBeUndefined();
      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(loading()).toBe(false);
    });

    it("opens the login dialog with the focus in it while the page is still marked, when login is required", async () => {
      const dialog = () => document.getElementById("login-modal");
      const main = await load({ config: { login_required: true, features: {}, notifications: {} }, withStyles: true, withCompat: true });
      let at;
      document.addEventListener("shown.bs.modal", () => {
        at = { loading: loading(), visibility: getComputedStyle(dialog()).visibility, active: document.activeElement && document.activeElement.id };
      });
      await main();
      // The dialog opened before main() ended, so while the page was marked ...
      expect(at).toEqual({ loading: true, visibility: "visible", active: "login-username" });
      // ... and it keeps the focus when the page is shown.
      expect(loading()).toBe(false);
      expect(document.activeElement.id).toBe("login-username");
      expect(dialog().classList.contains("show")).toBe(true);
    });
  });
});
