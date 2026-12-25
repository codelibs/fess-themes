// SPDX-License-Identifier: Apache-2.0
// filesearch: treeview.js in browse mode (the home view's folder picker): the source is told
// to find folders without counting, and no count is drawn.

import { describe, it, expect, vi } from "vitest";
import { createTreeView } from "../themes/filesearch/assets/treeview.js";

function makeSource() {
  return {
    loadRoots: vi.fn(async () => ({ available: true, buckets: [{ value: "srv", count: 12 }], facetQuery: undefined, permissionState: "OK" })),
    loadChildren: vi.fn(async () => ({
      available: true, permissionState: "OK",
      fold: { children: [{ prefix: "smb://srv/a/", label: "a", count: null, scheme: "smb", showScheme: false }, { prefix: "smb://srv/b/", label: "b", count: null, scheme: "smb", showScheme: false }], direct: 0, total: 0, exact: true },
    })),
  };
}

async function mount(opts) {
  document.body.innerHTML = '<div id="t"></div><div id="s"></div>';
  const source = makeSource();
  const view = createTreeView({ root: document.getElementById("t"), status: document.getElementById("s"), source, getBase: () => ({ q: "" }), onSelect: () => {}, ...opts });
  await view.loadHome();
  document.querySelector(".fs-twisty").click();
  await vi.waitFor(() => expect(document.querySelectorAll("[role=treeitem]").length).toBe(3));
  return { source };
}

describe("tree view in browse mode", () => {
  it("asks the source to browse and draws no counts", async () => {
    const { source } = await mount({ browse: true });
    expect(source.loadChildren).toHaveBeenCalledWith({ q: "" }, { type: "host", host: "srv" }, expect.objectContaining({ browse: true }));
    expect(document.querySelectorAll(".fs-node-count").length).toBe(0);
  });

  it("by default counts the documents and draws the counts", async () => {
    const { source } = await mount({});
    expect(source.loadChildren.mock.calls[0][2].browse).toBe(false);
    expect(document.querySelectorAll(".fs-node-count").length).toBe(1);
  });
});

describe("tree counts when a search starts", () => {
  const counts = () => [...document.querySelectorAll(".fs-node-count")].map(n => n.textContent);

  async function synced() {
    document.body.innerHTML = '<div id="t"></div><div id="s"></div>';
    const source = makeSource();
    const view = createTreeView({ root: document.getElementById("t"), status: document.getElementById("s"), source, getBase: () => ({ q: "" }), onSelect: () => {} });
    await view.sync({ key: "alpha", scope: null, docs: [] });
    return { source, view };
  }

  it("keeps them for the same keyword and filters (a page, a sort or a folder)", async () => {
    const { view } = await synced();
    view.forgetCounts("alpha");
    expect(counts()).toEqual(["12"]);
  });

  it("closes a folder it cuts off while listing it, so that opening it lists it", async () => {
    const { source, view } = await synced();
    // This listing ends only when its signal aborts, as a fetch does.
    source.loadChildren.mockImplementationOnce((base, scope, { signal }) => new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
    }));
    const folder = () => document.querySelector("[role=treeitem]");
    document.querySelector(".fs-twisty").click();
    expect(folder().getAttribute("aria-busy")).toBe("true");

    view.forgetCounts("beta");
    await new Promise(r => setTimeout(r));
    expect(folder().hasAttribute("aria-busy")).toBe(false);
    expect(folder().getAttribute("aria-expanded")).toBe("false");

    // No sync() has run since: the search failed, or is still under way.
    document.querySelector(".fs-twisty").click();
    await vi.waitFor(() => expect(document.querySelectorAll("[role=treeitem]").length).toBe(3));
  });

  it("cuts off a folder opened after they were taken off when the next search syncs", async () => {
    const { source, view } = await synced();
    view.forgetCounts("beta");
    let signal;
    source.loadChildren.mockImplementationOnce((base, scope, opts) => {
      signal = opts.signal;
      return new Promise(() => {});
    });
    document.querySelector(".fs-twisty").click();
    expect(signal.aborted).toBe(false);

    await view.sync({ key: "gamma", scope: null, docs: [] });
    expect(signal.aborted).toBe(true);
  });

  it("takes them off under other conditions and counts again, also on a return to the first ones", async () => {
    const { source, view } = await synced();
    view.forgetCounts("beta");
    expect(counts()).toEqual([]);
    expect(document.querySelectorAll("[role=treeitem]").length).toBe(1);
    // The search for "beta" failed or was left, and "alpha" runs again: its counts are asked for anew.
    await view.sync({ key: "alpha", scope: null, docs: [] });
    expect(source.loadRoots).toHaveBeenCalledTimes(2);
    expect(counts()).toEqual(["12"]);
  });
});
