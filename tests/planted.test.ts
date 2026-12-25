import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { checkSite } from "../src/run.ts";
import { brokenShop } from "./shop/breakages.ts";
import { shop, type Pages } from "./shop/pages.ts";
import { serveShop } from "./shop/server.ts";

// Problems we put in the shop on purpose, so we know the right answer. Run this after every fix for a
// false complaint: such a fix can easily make Trace miss real problems too.
const planted = [
  { problem: "a page deep in the site is gone", startAt: "/about", expected: /^The link “Caring for your mug” .*HTTP 404/ },
  { problem: "a page comes up empty", startAt: "/", expected: /^The page \/about comes up empty$/ },
  { problem: "a page throws a script error", startAt: "/about", expected: /^A script fails on \/about$/ },
  { problem: "a picture does not load", startAt: "/products/red", expected: /^A picture does not load on \/red$/ },
  { problem: "a page says it could not load something", startAt: "/help", expected: /^Something does not load on \/help$/ },
  { problem: "a link is covered by something", startAt: "/", expected: /something on the page is covering it$/ },
  { problem: "a link does not open anything", startAt: "/", expected: /^The link “How they are made” seems to do nothing$/ },
  { problem: "a jump link points nowhere", startAt: "/help", expected: /^The link “Returns” jumps to a part/ },
  { problem: "a button does nothing", startAt: "/products/blue", expected: /^The button “Add to cart” seems to do nothing$/ },
  { problem: "a button throws an error", startAt: "/products/blue", expected: /^The button “Add to cart” .*script error/ },
  { problem: "the phone menu does not open", startAt: "/", expected: /^The button “Menu” .*nothing appeared$/ },
  { problem: "the form does not send", startAt: "/contact", expected: /^The form “Send message” seems to do nothing$/ },
];

async function problemsIn(pages: Pages, startAt: string): Promise<string[]> {
  const site = await serveShop(pages);
  try {
    const { findings } = await checkSite(new URL(startAt, site.url).href, {
      limits: { pages: 1, attempts: 60 },
      signal: AbortSignal.timeout(180_000),
    });
    assert.deepEqual(site.writes, [], "Trace must never send anything");
    // The shop has no share picture or descriptions. Those tips are not what this test is about.
    return findings.filter(({ kind }) => kind !== "missing").map(({ title }) => title);
  } finally {
    await site.close();
  }
}

describe("planted problems", { concurrency: 3 }, () => {
  test("the working shop gets no complaints", async () => {
    assert.deepEqual(await problemsIn(shop, "/products/blue"), []);
  });

  test("a link that leads back to the same page gets no complaints", async () => {
    const start = shop["/"]!.replace("</main>", '<a href="/home">Home</a></main>');
    assert.deepEqual(await problemsIn({ ...shop, "/": start, "/home": "redirect:/" }, "/"), []);
  });

  test("a menu link that opens a submenu first gets no complaints", async () => {
    const submenu = `<a href="/about" aria-haspopup="true" aria-expanded="false" id="more">More</a>
      <ul id="submenu" hidden><li>Opening hours</li></ul>
      <script>document.getElementById("more").addEventListener("click", (event) => {
        event.preventDefault();
        event.target.setAttribute("aria-expanded", "true");
        document.getElementById("submenu").hidden = false;
      });</script></main>`;
    assert.deepEqual(await problemsIn({ ...shop, "/": shop["/"]!.replace("</main>", submenu) }, "/"), []);
  });

  test("an article about loading errors gets no complaints", async () => {
    const start = shop["/help"]!.replace("<h1>", `<p>If a page couldn't be loaded, try again.</p><h1>`);
    assert.deepEqual(await problemsIn({ ...shop, "/help": start }, "/help"), []);
  });

  for (const { problem, startAt, expected } of planted) {
    test(`${problem}: found, and nothing else is blamed`, async () => {
      const problems = await problemsIn(brokenShop(problem), startAt);
      assert.ok(problems.length > 0, "Trace missed it");
      for (const title of problems) assert.match(title, expected);
    });
  }
});
