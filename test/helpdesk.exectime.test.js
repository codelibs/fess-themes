// SPDX-License-Identifier: Apache-2.0
// helpdesk: the status line holds the counts only. The time the server took ("0.06 seconds") is
// not shown: it is a number for the operator, not for the person looking for an answer.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadSearchFlow } from "./helpers/loadSearch.js";
import { modulePath } from "./helpers/themes.js";
import { resetDom, mountBody, setLocation } from "./helpers/dom.js";
import { SEARCH_FIXTURE, FULL_CFG, SAMPLE_DOCS, makeSearchEnv, installDispatch, settle } from "./helpers/searchFlow.js";

const THEME = "helpdesk";
const ENGLISH = JSON.parse(readFileSync(
  join(dirname(dirname(modulePath(THEME, "app.js"))), "i18n", "messages.en.json"), "utf8"));

beforeEach(() => { resetDom(); sessionStorage.clear(); window.scrollTo = () => {}; });
afterEach(() => setLocation("/"));

describe("helpdesk: the status line", () => {
  for (const extra of [{ exec_time: "0.06" }, { exec_time: 0.06 }, { exec_time: "x", query_time: 60 }]) {
    it(`shows no time for ${JSON.stringify(extra)}`, async () => {
      setLocation("/search?q=foo");
      const flow = await loadSearchFlow(THEME, FULL_CFG);
      const i18n = await import(`../themes/${THEME}/assets/i18n.js`);
      vi.stubGlobal("fetch", async () => ({ ok: true, json: async () => ENGLISH }));
      try { await i18n.init("en"); } finally { vi.unstubAllGlobals(); }
      installDispatch(flow.get, { search: makeSearchEnv(SAMPLE_DOCS, extra) });
      mountBody(SEARCH_FIXTURE);
      flow.mod.runFromUrl();
      await settle();
      const text = document.getElementById("results-status").textContent;
      expect(text).toContain("1 - 2 of 42 results");
      expect(text).not.toMatch(/sec|0\.06|\(/);
    });
  }
});
