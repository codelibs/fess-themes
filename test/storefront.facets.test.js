// SPDX-License-Identifier: Apache-2.0
// storefront: the field facets (brand, category, availability, ...) the server lists in facet_fields
// of /api/v2/ui/config. Their selections travel as ex_q clauses, quoted when the value needs it.

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { loadSearchFlow } from "./helpers/loadSearch.js";
import { resetDom, mountBody, setLocation } from "./helpers/dom.js";
import { SEARCH_FIXTURE, FULL_CFG, SAMPLE_DOCS, makeSearchEnv, installDispatch, settle } from "./helpers/searchFlow.js";

const CFG = { ...FULL_CFG, facet_fields: ["label", "brand", "category", "availability"] };

const FACET_FIELD = [
  { name: "label", result: [{ value: "lblA", count: 5 }] },
  { name: "brand", result: [{ value: "Acme Corp", count: 4 }, { value: "Sony", count: 2 }] },
  { name: "category", result: [{ value: 'TV 40" (wall\\desk)', count: 1 }] },
];

let flow;

beforeEach(() => {
  resetDom();
  sessionStorage.clear();
  window.scrollTo = () => {};
});
afterEach(() => setLocation("/"));

/** Open `url` on the search page of a server that answers with `facetField`. */
async function open(url, cfg = CFG, facetField = FACET_FIELD) {
  setLocation(url);
  flow = await loadSearchFlow("storefront", cfg);
  installDispatch(flow.get, { search: makeSearchEnv(SAMPLE_DOCS, { facet_field: facetField }) });
  mountBody(SEARCH_FIXTURE);
  flow.mod.runFromUrl();
  await settle();
}

const lastSearch = () => flow.get.mock.calls.filter((c) => c[0] === "/search").at(-1)[1];
const urlExQ = () => new URLSearchParams(location.search).getAll("ex_q");
const entry = (text) =>
  [...document.querySelectorAll("#facet-body ul.list-group li.list-group-item")]
    .find((li) => li.textContent.startsWith(text));
const click = async (text) => {
  entry(text).querySelector("a").click();
  await settle();
};

describe("storefront: requested facet fields", () => {
  it("requests label and each field the server lists, once", async () => {
    await open("/search?q=tv");
    expect(lastSearch()["facet.field"]).toEqual(["label", "brand", "category", "availability"]);
  });

  it("requests label too when the server's list leaves it out", async () => {
    await open("/search?q=tv", { ...FULL_CFG, facet_fields: ["brand"] });
    expect(lastSearch()["facet.field"]).toEqual(["label", "brand"]);
  });

  it("requests label alone from a server that sends no facet_fields", async () => {
    await open("/search?q=tv&ex_q=brand%3ASony", FULL_CFG, [FACET_FIELD[0]]);
    expect(lastSearch()["facet.field"]).toEqual(["label"]);
    // A clause on a field the theme does not know as a facet is passed on as it came.
    expect(lastSearch().ex_q).toEqual(["brand:Sony"]);
    expect(flow.mod._state.exQ).toEqual(["brand:Sony"]);
  });
});

describe("storefront: field facet selections", () => {
  it("quotes a value with spaces and removes it on a second click", async () => {
    await open("/search?q=tv");

    await click("Acme Corp");
    expect(lastSearch().ex_q).toEqual(['brand:"Acme Corp"']);
    expect(urlExQ()).toEqual(['brand:"Acme Corp"']);
    expect(entry("Acme Corp").classList.contains("active")).toBe(true);

    await click("Acme Corp");
    expect(lastSearch()).not.toHaveProperty("ex_q");
    expect(urlExQ()).toEqual([]);
  });

  it("leaves a plain value unquoted", async () => {
    await open("/search?q=tv");
    await click("Sony");
    expect(lastSearch().ex_q).toEqual(["brand:Sony"]);
  });

  it("escapes quotes and backslashes", async () => {
    await open("/search?q=tv");
    await click("TV 40");
    expect(lastSearch().ex_q).toEqual(['category:"TV 40\\" (wall\\\\desk)"']);
  });

  it.each(["OR", "NOT", "-40", "a:b", "a/b", "x*", "(new)", "&&", "AV&&PC"])(
    "quotes %s, which the query syntax would read otherwise", async (value) => {
      await open("/search?q=tv", CFG, [{ name: "brand", result: [{ value, count: 1 }] }]);
      await click(value);
      expect(lastSearch().ex_q).toEqual([`brand:"${value}"`]);
    });
});

describe("storefront: facet selections in the URL", () => {
  it("restores quoted and plain clauses of every facet field", async () => {
    const clauses = ['brand:"Acme Corp"', 'category:"TV 40\\" (wall\\\\desk)"', "label:lblA"];
    await open("/search?q=tv&" + clauses.map((c) => "ex_q=" + encodeURIComponent(c)).join("&"));

    expect(flow.mod._state.facets).toEqual({
      brand: ["Acme Corp"], category: ['TV 40" (wall\\desk)'], label: ["lblA"],
    });
    expect(flow.mod._state.exQ).toEqual([]);
    expect(lastSearch().ex_q).toEqual(clauses);
    expect(entry("Acme Corp").classList.contains("active")).toBe(true);
    expect(document.getElementById("active-chips").textContent).toContain("brand: Acme Corp");

    await click("Acme Corp");
    expect(urlExQ()).toEqual(clauses.slice(1));
  });

  it("counts a value once however its clause is written", async () => {
    await open("/search?q=tv&ex_q=brand%3ASony&ex_q=brand%3A%22Sony%22");
    expect(flow.mod._state.facets).toEqual({ brand: ["Sony"] });
    expect(lastSearch().ex_q).toEqual(["brand:Sony"]);
  });

  it("keeps a clause that is not one value of a facet field as it came", async () => {
    const clauses = ["brand:(Sony OR Acme)", "brand:[a TO b]", 'brand:"Acme" OR brand:"Sony"', "price:100"];
    await open("/search?q=tv&" + clauses.map((c) => "ex_q=" + encodeURIComponent(c)).join("&"));
    expect(flow.mod._state.facets).toEqual({});
    expect(flow.mod._state.exQ).toEqual(clauses);
    expect(lastSearch().ex_q).toEqual(clauses);
  });

  it("leaves a configured facet query with its filter group", async () => {
    const cfg = {
      ...CFG,
      facet_views: [{ group_name: "Maker", queries: [{ value: "brand:Sony", label_key: "Sony only" }] }],
    };
    await open("/search?q=tv&ex_q=brand%3ASony", cfg);
    expect(flow.mod._state.facetQueries).toEqual(["brand:Sony"]);
    expect(flow.mod._state.facets).toEqual({});
  });
});

describe("storefront: tag facet", () => {
  it("shows the tag's name, not its value", async () => {
    await open("/search?q=tv", { ...FULL_CFG, facet_fields: ["tag"] }, [
      { name: "tag", result: [{ value: "t-01", count: 2, label: "Favourites" }] },
    ]);
    expect(entry("Favourites")).toBeTruthy();
    await click("Favourites");
    expect(lastSearch().ex_q).toEqual(["tag:t-01"]);
  });
});
