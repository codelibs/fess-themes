// SPDX-License-Identifier: Apache-2.0
// SemanticLens: the search options drawer is a panel over the right side of the page, where it can
// cover the gear that opened it, so it has a close button of its own.
//
// The theme's real index.html, styles.css, compat.js (the Collapse behind the toggles) and app.js
// run together; api and i18n are doubles.

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { modulePath } from "./helpers/themes.js";
import { resetDom, setLocation } from "./helpers/dom.js";
import { bootApp } from "./helpers/loadShell.js";

const THEME = "semanticlens";

let app;
let drawer;
let close;

beforeAll(() => {
  // compat.js is a classic script that defines window.bootstrap; run it once in this window.
  window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
  (0, eval)(readFileSync(modulePath(THEME, "compat.js"), "utf8"));
});

beforeEach(async () => {
  resetDom();
  document.head.innerHTML = "";
  const style = document.createElement("style");
  style.textContent = readFileSync(modulePath(THEME, "styles.css"), "utf8");
  document.head.appendChild(style);
  window.scrollTo = () => {};
  localStorage.clear();
  setLocation("/help");
  app = await bootApp(THEME, { features: {}, notifications: {} });
  drawer = document.getElementById("searchOptions");
  close = document.getElementById("searchOptionsCloseButton");
});
afterEach(() => {
  app.detach();
  vi.resetModules();
  setLocation("/");
});

const visibility = (el) => window.getComputedStyle(el).visibility;

describe("semanticlens: closing the search options drawer", () => {
  it("has a named close button that is hidden with the closed drawer", () => {
    expect(close).not.toBeNull();
    expect(close.getAttribute("type")).toBe("button");
    expect(close.dataset.i18nAriaLabel).toBe("aria.close");
    expect(visibility(close)).toBe("hidden");
  });

  it.each(["home-options-toggle", "searchOptionsButton"])(
    "closes from the button and gives the focus back to %s", (id) => {
      const toggle = document.getElementById(id);
      toggle.focus();
      toggle.click();
      expect(drawer.classList.contains("show")).toBe(true);
      expect(visibility(close)).toBe("visible");
      close.focus();
      close.click();
      expect(drawer.classList.contains("show")).toBe(false);
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      expect(document.activeElement).toBe(toggle);
    });
});
