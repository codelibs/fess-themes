// SPDX-License-Identifier: Apache-2.0
// History entries written before a logout from the user menu: their address holds what the
// user who left had searched for, so Back must not run or show them again.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { dirname } from "node:path";
import { themes, modulePath, loadModule } from "./helpers/themes.js";
import { resetDom } from "./helpers/dom.js";

/** Let the history traversal jsdom queued fire popstate. */
async function back() {
  const done = new Promise((r) => window.addEventListener("popstate", r, { once: true }));
  history.back();
  await done;
}

// Each case attaches a router of its own: its window listeners go with the case.
let listeners = [];
beforeEach(() => {
  const add = window.addEventListener.bind(window);
  vi.spyOn(window, "addEventListener").mockImplementation((type, fn, opts) => {
    listeners.push([type, fn, opts]);
    add(type, fn, opts);
  });
  resetDom();
  localStorage.clear();
  history.replaceState(null, "", "/");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  listeners.forEach(([type, fn, opts]) => window.removeEventListener(type, fn, opts));
  listeners = [];
});

describe.each(themes)("%s: history and logout", (theme) => {
  it("replaces an entry from before a logout with the top page when Back reaches it", async () => {
    vi.resetModules();
    const router = await loadModule(theme, "router.js");
    const seen = [];
    router.register(() => true, (p) => seen.push(p));
    router.attach();
    router.navigate("search?q=secret");
    router.navigate("search?q=other");
    router.markLogout();
    seen.length = 0;
    const real = window.location;
    const reload = vi.fn();
    vi.stubGlobal("location", {
      get pathname() { return real.pathname; },
      get search() { return real.search; },
      get origin() { return real.origin; },
      reload,
    });
    await back();

    expect(window.history.state).toEqual({ logoutCount: 1 });
    expect(real.pathname + real.search).toBe("/");
    expect(reload).toHaveBeenCalled();
    expect(seen).toEqual([]);
  });

  it("stamps every history entry it writes", () => {
    const assets = dirname(modulePath(theme, "router.js"));
    const unstamped = readdirSync(assets)
      .filter((f) => f.endsWith(".js"))
      .flatMap((f) => readFileSync(modulePath(theme, f), "utf-8").split("\n")
        .filter((line) => !/^\s*(\/\/|\*)/.test(line))
        .flatMap((line) => line.match(/history\.(push|replace)State\(\s*[^,)]+/g) || [])
        .filter((call) => !/State\(\s*historyState\(|State\(\s*state$|State\(\s*history\.state/.test(call))
        .map((call) => f + ": " + call));
    expect(unstamped).toEqual([]);
  });
});
