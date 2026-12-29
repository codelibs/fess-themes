// The site field of the advanced search in every theme's own advance.js. A folder path can hold
// spaces and a Windows path backslashes, which the query syntax would split or read as escapes, so
// such a value is quoted (fess#4398) and unquoted again when the form is filled from the query.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { themes } from "./helpers/themes.js";
import { resetDom, mountBody, setLocation } from "./helpers/dom.js";

const B = String.fromCharCode(92);

/** The theme's advance.js with no server config and a recorded navigate(). */
async function load(theme) {
  vi.resetModules();
  const apiPath = `../themes/${theme}/assets/api.js`;
  const routerPath = `../themes/${theme}/assets/router.js`;
  const navigate = vi.fn();
  vi.doMock(apiPath, async (importOriginal) => ({ ...(await importOriginal()), getConfig: () => ({}) }));
  vi.doMock(routerPath, async (importOriginal) => ({ ...(await importOriginal()), navigate }));
  const mod = await import(`../themes/${theme}/assets/advance.js`);
  vi.doUnmock(apiPath);
  vi.doUnmock(routerPath);
  return { mod, navigate };
}

beforeEach(() => resetDom());
afterEach(() => setLocation("/"));

describe.each(themes)("advanced search site value [%s]", (theme) => {
  /** Build the form for `?q=`, as app.js does on the route. */
  async function open(q = "") {
    setLocation("/search/advance" + (q ? "?q=" + encodeURIComponent(q) : ""));
    const flow = await load(theme);
    mountBody('<div id="advance-view"></div>');
    flow.mod.attach();
    return flow;
  }
  const value = (id) => document.getElementById(id).value;
  /** Submit the form and return the q it navigates to. */
  function submit(navigate) {
    document.querySelector("#advance-view form").dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));
    return new URLSearchParams(navigate.mock.calls.at(-1)[0].split("?")[1]).get("q");
  }

  it.each([
    ["a folder with a space", "smb://srv/share/My Documents/", '"smb://srv/share/My Documents/"'],
    ["a Windows path", `C:${B}share${B}docs`, `"C:${B}${B}share${B}${B}docs"`],
    ["brackets", "http://example.com/a(1)", '"http://example.com/a(1)"'],
    ["a quote", 'example.com/say"hi', `"example.com/say${B}"hi"`],
    ["a plain value, as typed", "example.com/docs", "example.com/docs"],
    ["wildcards, which work only outside quotes", "*example.com/?ocs*", "*example.com/?ocs*"],
  ])("writes %s into the query and reads it back", async (_name, site, written) => {
    const first = await open();
    document.getElementById("adv-all").value = "fess";
    document.getElementById("adv-site").value = site;
    const q = submit(first.navigate);
    expect(q).toBe("fess site:" + written);

    const again = await open(q);
    expect(value("adv-site")).toBe(site);
    expect(value("adv-all")).toBe("fess");
    expect(value("adv-exact")).toBe("");
    expect(submit(again.navigate)).toBe(q);
  });

  it.each([
    "NOT (site:a OR site:b) fess",
    "x NOT (a OR b)",
    "! site:a fess",
    "! (site:a OR site:b) fess",
    "site:(/a OR /b) fess",
    'x (owner:"a (b" OR title:c) y',
    "site:a OR site:b",
    'fess OR filetype:"word"',
    "owner:alice OR report",
    'filetype:"zip" report',
    "site:a AND fess",
    "fess && owner:alice",
    "fess || site:a",
    "NOT fess OR baz",
    "baz OR NOT fess",
    "NOT fess AND baz",
    'c OR "a b"~3',
    '"a b"~3 report',
    '"a b"^2 report',
    "BELIEVE IT OR NOT",
    "fess OR NOT",
    "fess AND !",
  ])("leaves a query the form cannot take apart as it is: %s", async (q) => {
    const { navigate } = await open(q);
    expect(value("adv-all")).toBe(q);
    expect(value("adv-site")).toBe("");
    expect(value("adv-none")).toBe("");
    expect(submit(navigate)).toBe(q);
  });

  it("keeps a second site in all-words instead of dropping the first", async () => {
    await open("site:a site:b");
    expect(value("adv-site")).toBe("a");
    expect(value("adv-all")).toBe("site:b");
  });

  it("keeps a quoted site in one piece among the other conditions", async () => {
    await open('fess "exact words" NOT old site:"smb://srv/My Documents/"');
    expect(value("adv-site")).toBe("smb://srv/My Documents/");
    expect(value("adv-all")).toBe("fess");
    expect(value("adv-exact")).toBe("exact words");
    expect(value("adv-none")).toBe("old");
  });

  it.each(['NOT site:"a b" fess', "fess NOT site:example.com", 'NOT filetype:"word" fess', 'NOT "old draft" fess', 'NOT title:"old draft" fess', 'NOT label:"x y" fess'])(
    "keeps a negated condition with its NOT: %s",
    async (q) => {
      const { navigate } = await open(q);
      expect(value("adv-all")).toBe(q);
      expect(value("adv-site")).toBe("");
      expect(submit(navigate)).toBe(q);
    },
  );
});
