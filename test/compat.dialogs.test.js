// SPDX-License-Identifier: Apache-2.0
// compat.js of every theme: the focus of the dialogs and of the filter panel of a narrow screen.

import { describe, it, expect, afterEach } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { modulePath, parseIndexHtml } from "./helpers/themes.js";

const root = join(modulePath("docsearch", "compat.js"), "..", "..", "..");
const themes = readdirSync(root).filter((t) => existsSync(join(root, t, "assets", "compat.js"))).sort();
const withPanel = themes.filter((t) => parseIndexHtml(t).getElementById("facetOffcanvas"));

/** A window of its own for each theme: compat.js listens on its document. */
function load(theme) {
  const dom = new JSDOM(readFileSync(join(root, theme, "index.html"), "utf8"), { runScripts: "outside-only" });
  dom.window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
  dom.window.eval(readFileSync(modulePath(theme, "compat.js"), "utf8"));
  return dom.window;
}

describe.each(themes)("%s: the login dialog", (theme) => {
  it("opens with the focus on the user name", () => {
    const { document, bootstrap } = load(theme);
    bootstrap.Modal.getOrCreateInstance(document.getElementById("login-modal")).show();
    expect(document.activeElement.id).toBe("login-username");
  });
});

describe.each(withPanel)("%s: the filter panel is a modal dialog", (theme) => {
  let window, document, panel, button;

  const key = (name, target, init = {}) =>
    target.dispatchEvent(new window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init }));

  function openPanel() {
    window = load(theme);
    document = window.document;
    document.getElementById("facet-body-mobile").innerHTML = '<a href="#a">one</a><a href="#b" id="last">two</a>';
    panel = document.getElementById("facetOffcanvas");
    button = document.querySelector('[data-bs-target="#facetOffcanvas"]');
    button.focus();
    button.click();
  }
  afterEach(() => window.close());

  it("has the dialog role and takes the focus", () => {
    openPanel();
    expect(panel.getAttribute("role")).toBe("dialog");
    expect(panel.getAttribute("aria-modal")).toBe("true");
    expect(document.activeElement).toBe(panel);
  });

  it("keeps Tab inside", () => {
    openPanel();
    const close = panel.querySelector(".btn-close");
    document.getElementById("last").focus();
    key("Tab", document.activeElement);
    expect(document.activeElement).toBe(close);
    key("Tab", close, { shiftKey: true });
    expect(document.activeElement.id).toBe("last");
  });

  it("leaves Tab to another modal layer on top of it", () => {
    openPanel();
    const layer = document.createElement("div");
    layer.setAttribute("aria-modal", "true");
    layer.innerHTML = '<input id="on-top">';
    document.body.appendChild(layer);
    const input = document.getElementById("on-top");
    input.focus();
    key("Tab", input);
    expect(document.activeElement).toBe(input);
  });

  it("gives Tab to a dialog opened over it", () => {
    openPanel();
    const modal = document.getElementById("login-modal");
    window.bootstrap.Modal.getOrCreateInstance(modal).show();
    panel.focus();
    key("Tab", panel);
    expect(modal.contains(document.activeElement)).toBe(true);
  });

  it.each(["Escape", "its close button", "a click on the backdrop"])("gives the focus back when closed with %s", (how) => {
    openPanel();
    if (how === "Escape") key("Escape", document.activeElement);
    else document.querySelector(how === "its close button" ? "#facetOffcanvas .btn-close" : ".offcanvas-backdrop").click();
    expect(panel.classList.contains("show")).toBe(false);
    expect(panel.hasAttribute("aria-modal")).toBe(false);
    expect(document.activeElement).toBe(button);
  });
});
