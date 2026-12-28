// SPDX-License-Identifier: Apache-2.0
// filesearch: what jsdom has no layout to show in the stylesheet - the small controls of the
// result list are at least 24px to hit.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { modulePath } from "./helpers/themes.js";

const CSS = readFileSync(modulePath("filesearch", "styles.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** The declarations of every rule that has `selector` as one of its comma-separated selectors, later rules over earlier ones. */
function rule(selector) {
  const out = {};
  for (const m of CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!m[1].split(",").some(sel => sel.trim() === selector)) continue;
    for (const d of m[2].split(";")) { const i = d.indexOf(":"); if (i > 0) out[d.slice(0, i).trim()] = d.slice(i + 1).trim(); }
  }
  return out;
}

describe("filesearch: hit targets", () => {
  it("gives the filter chip's remove button 24px both ways", () => {
    expect(rule(".active-chip-remove").width).toBe("24px");
    expect(rule(".active-chip-remove").height).toBe("24px");
  });

  it("gives the link to a collapsed group 24px of height, in the layout's old room", () => {
    const link = rule(".fs-similar");
    expect(link["line-height"]).toBe("24px");
    expect(link.margin).toBe("calc(.1rem - 3px) 0 -3px");
    // the compact view must not take back the top margin the taller box needs
    expect(rule('.fs-rows[data-view="compact"] .fs-similar')["margin-top"]).toBeUndefined();
  });
});
